import { Long } from 'bson';
import { OPEN_PERM, idStr, isAdminPerm } from './util.js';

const toLong = (value) => {
  if (typeof value === 'bigint') return Long.fromBigInt(value);
  if (value && typeof value === 'object' && typeof value.toBigInt === 'function') return value;
  return Long.fromString(String(value));
};

const statusOf = (res) => res?.body?.status ?? res?.statusCode ?? -1;

/**
 * Open-chat administration helpers built on top of LocoSession:
 * member listing, admin checks, kick/unban, hide message and voice rooms.
 */
export class LocoAdmin {
  constructor(session, { log = () => {}, selfId = null } = {}) {
    this.session = session;
    this.log = log;
    this.selfId = selfId !== undefined && selfId !== null ? String(selfId) : null;
    this.cache = new Map();
    this.CACHE_TTL_MS = 60000;
  }

  #conn() {
    if (!this.session?.conn) throw new Error('not connected');
    return this.session.conn;
  }

  async request(method, body) {
    return this.#conn().request(method, body);
  }

  rememberLinkId(chatId, linkId) {
    const li = idStr(linkId);
    if (!li || li === '0') return;
    const key = String(chatId);
    const entry = this.cache.get(key) ?? { members: new Map(), fetchedAt: 0 };
    if (entry.linkId === li) return;
    this.cache.set(key, { ...entry, linkId: li, linkHint: li });
  }

  async getLinkId(chatId) {
    const key = String(chatId);
    const cached = this.cache.get(key);
    if (cached?.linkId !== undefined && Date.now() - cached.fetchedAt < this.CACHE_TTL_MS) {
      return cached.linkId;
    }

    const res = await this.request('CHATINFO', { chatId: toLong(chatId) });
    if (statusOf(res) !== 0) {
      this.log('CHATINFO failed status=' + statusOf(res) + ' chat=' + key);
      return cached?.linkId ?? cached?.linkHint ?? null;
    }

    const info = res.body.chatInfo ?? res.body;
    const rawLink = info.li ?? info.linkId ?? null;
    let linkId = null;
    if (rawLink !== null && rawLink !== undefined && rawLink !== 0 && rawLink !== 0n) {
      linkId = idStr(rawLink);
    }
    if (!linkId && cached?.linkHint) linkId = cached.linkHint;

    const entry = this.cache.get(key) ?? { members: new Map(), fetchedAt: 0 };
    this.cache.set(key, { ...entry, linkId, fetchedAt: Date.now() });
    return linkId;
  }

  async refreshMembers(chatId) {
    const key = String(chatId);
    const res = await this.request('GETMEM', { chatId: toLong(chatId) });
    if (statusOf(res) !== 0) {
      this.log('GETMEM failed status=' + statusOf(res) + ' chat=' + key);
      return this.cache.get(key)?.members ?? new Map();
    }

    const members = new Map();
    for (const raw of res.body.members ?? []) {
      const uid = idStr(raw.userId ?? raw.user_id);
      if (!uid) continue;
      members.set(uid, {
        perm: Number(raw.mt ?? raw.perm ?? OPEN_PERM.NONE),
        nick: typeof raw.nickName === 'string' ? raw.nickName
          : typeof raw.nickname === 'string' ? raw.nickname : '',
      });
    }

    const entry = this.cache.get(key) ?? { linkId: undefined, fetchedAt: 0 };
    this.cache.set(key, { ...entry, members, fetchedAt: Date.now() });
    return members;
  }

  async getMember(chatId, userId) {
    const key = String(chatId);
    const uid = String(userId);
    const cached = this.cache.get(key);
    if (cached?.members?.has(uid) && Date.now() - cached.fetchedAt < this.CACHE_TTL_MS) {
      return cached.members.get(uid);
    }
    const members = await this.refreshMembers(chatId);
    return members.get(uid) ?? null;
  }

  async isAdmin(chatId, userId) {
    const member = await this.getMember(chatId, userId);
    return isAdminPerm(member?.perm);
  }

  /**
   * Resolves a userId as sent by a mention to the id the server knows.
   * Mentions occasionally carry a slightly rounded 64-bit id, so we allow a
   * tiny fuzzy match when the exact id is not a member.
   */
  async resolveMemberId(chatId, userId) {
    const uid = String(userId);
    const members = await this.refreshMembers(chatId);
    if (members.has(uid)) return { uid, member: members.get(uid) };

    let target;
    try {
      target = BigInt(uid);
    } catch {
      return null;
    }

    const candidates = [];
    for (const memberId of members.keys()) {
      let id;
      try {
        id = BigInt(memberId);
      } catch {
        continue;
      }
      const diff = target > id ? target - id : id - target;
      if (diff <= 0x200n) candidates.push(memberId);
    }

    if (candidates.length === 1) {
      this.log('resolveMemberId: fuzzy-matched rounded id ' + uid + ' -> ' + candidates[0]);
      return { uid: candidates[0], member: members.get(candidates[0]) };
    }
    return null;
  }

  explainKickStatus(status) {
    const map = {
      [-500]: '권한이 없어요 (봇이 부방장 이상인지 / 상대가 방장·본인인지 확인). status -500 = OPERATION_DENIED',
      [-501]: '채널 인원 제한 (CHANNEL_USER_LIMITED)',
      [-401]: '잘못된 채널 (INVALID_CHANNEL) — linkId/chatId 확인',
      [-1]: '상대를 찾을 수 없어요 (INVALID_USER)',
      [-203]: '패킷 필드가 잘못됐어요 (INVALID_PARAMETER)',
    };
    return map[status] ?? 'KICKMEM status ' + status;
  }

  async kick(chatId, userId) {
    const linkId = await this.getLinkId(chatId);
    if (!linkId) return { ok: false, error: '이 방은 오픈채팅이 아니어서 내보내기를 쓸 수 없어요.' };

    const target = await this.resolveMemberId(chatId, userId);
    if (!target) {
      return {
        ok: false,
        error: '멤버를 찾을 수 없어요 (id=' + userId + '). 멘션이 맞는지 / 이미 나간 사람인지 확인하세요.',
      };
    }

    const { uid, member } = target;
    if (this.selfId && uid === this.selfId) return { ok: false, error: '자기 자신은 내보낼 수 없어요.' };
    if (member?.perm === OPEN_PERM.OWNER || (Number(member?.perm) & OPEN_PERM.OWNER) === OPEN_PERM.OWNER) {
      return { ok: false, error: '방장은 내보낼 수 없어요.' };
    }
    if (this.selfId) {
      const me = await this.getMember(chatId, this.selfId);
      if (!isAdminPerm(me?.perm)) {
        return { ok: false, error: '봇 계정이 이 방의 방장·부방장이 아니에요. 오픈채팅에서 봇을 부방장으로 임명해 주세요.' };
      }
    }

    const res = await this.request('KICKMEM', {
      c: toLong(chatId),
      li: toLong(linkId),
      mid: toLong(uid),
    });
    const status = statusOf(res);
    if (status === 0) {
      this.invalidate(chatId);
      return { ok: true, status, uid };
    }
    this.log(
      'KICKMEM failed status=' + status + ' chat=' + chatId + ' mid=' + uid + ' li=' + linkId +
        ' body=' + JSON.stringify(res?.body, (k, v) => (typeof v === 'bigint' ? v.toString() : v)),
    );
    return { ok: false, status, uid, error: this.explainKickStatus(status) };
  }

  async unban(chatId, userId) {
    const linkId = await this.getLinkId(chatId);
    if (!linkId) return { ok: false, error: '이 방은 오픈채팅이 아니어서 풀기를 쓸 수 없어요.' };

    const uid = String(userId);
    const res = await this.request('KLDELITEM', {
      li: toLong(linkId),
      c: toLong(chatId),
      kid: toLong(uid),
    });
    const status = statusOf(res);
    if (status === 0) return { ok: true, status, uid };
    return { ok: false, status, uid, error: 'KLDELITEM status ' + status };
  }

  async kickAbsent(chatId, userId) {
    const linkId = await this.getLinkId(chatId);
    if (!linkId) return { ok: false, error: '이 방은 오픈채팅이 아니어서 내보내기를 쓸 수 없어요.' };

    const uid = String(userId);
    if (!uid) return { ok: false, error: '내보낼 사람 id가 없어요.' };
    if (this.selfId && uid === this.selfId) return { ok: false, error: '자기 자신은 내보낼 수 없어요.' };
    if (this.selfId) {
      const me = await this.getMember(chatId, this.selfId);
      if (!isAdminPerm(me?.perm)) {
        return { ok: false, error: '봇 계정이 이 방의 방장·부방장이 아니에요. 오픈채팅에서 봇을 부방장으로 임명해 주세요.' };
      }
    }

    const res = await this.request('KICKMEM', {
      c: toLong(chatId),
      li: toLong(linkId),
      mid: toLong(uid),
    });
    const status = statusOf(res);
    if (status === 0) {
      this.invalidate(chatId);
      return { ok: true, status, uid };
    }
    this.log('KICKMEM(absent) failed status=' + status + ' chat=' + chatId + ' mid=' + uid + ' li=' + linkId);
    let error = this.explainKickStatus(status);
    if (status === -1) {
      error = '서버가 상대를 찾지 못했어요(INVALID_USER). 이미 밴됐거나, 나간 뒤 시간이 지나 id가 무효일 수 있어요.';
    }
    return { ok: false, status, uid, error };
  }

  async kickUnban(chatId, userId) {
    const kicked = await this.kick(chatId, userId);
    if (!kicked.ok) return kicked;
    await new Promise((resolve) => setTimeout(resolve, 300));
    const unbanned = await this.unban(chatId, kicked.uid ?? userId);
    if (!unbanned.ok) {
      return {
        ok: false,
        error: '내보냈지만 풀기에 실패했어요: ' + unbanned.error,
        kicked: true,
        uid: kicked.uid,
      };
    }
    return { ok: true, uid: kicked.uid };
  }

  async hideMessage(chatId, logId, type = 1) {
    const linkId = await this.getLinkId(chatId);
    if (!linkId) return { ok: false, error: '이 방은 오픈채팅이 아니어서 가리기를 쓸 수 없어요.' };

    const res = await this.request('REWRITE', {
      li: toLong(linkId),
      c: toLong(chatId),
      logId: toLong(logId),
      t: Number(type) || 1,
    });
    const status = statusOf(res);
    if (status === 0) return { ok: true, status };
    return { ok: false, status, error: 'REWRITE status ' + status };
  }

  async sendVoiceHeartbeat(chatId, liveId, tick = 0) {
    const res = await this.request('VRHEARTBEAT', {
      roomId: toLong(chatId),
      liveId: toLong(liveId),
      tick: Number(tick) | 0,
    });
    const status = statusOf(res);
    if (status === 0) return { ok: true, status, body: res.body };
    return { ok: false, status, error: 'VRHEARTBEAT status ' + status, body: res.body };
  }

  async startVoiceRoom(chatId, title, { mo = '' } = {}) {
    const payload = { roomId: toLong(chatId), title: String(title || '').slice(0, 40) };
    if (mo) payload.mo = String(mo);

    let method = 'VRSTART';
    let res = await this.request(method, payload);
    let status = statusOf(res);
    if (status !== 0 && (status === -203 || status === -500 || status === -1)) {
      method = 'LIVESTART';
      res = await this.request(method, { ...payload });
      status = statusOf(res);
    }
    if (status !== 0) {
      return { ok: false, status, method, error: method + ' status ' + status, body: res.body };
    }
    const liveId = idStr(res.body?.liveId ?? res.body?.live_id);
    if (!liveId) {
      return { ok: false, status, method, error: method + ' 응답에 liveId가 없어요.', body: res.body };
    }
    return { ok: true, status, method, liveId, conts: res.body?.conts ?? null, title: payload.title, body: res.body };
  }

  async attachVoiceRoom(chatId, liveId, { title = '' } = {}) {
    const res = await this.sendVoiceHeartbeat(chatId, liveId, 0);
    if (!res.ok) {
      return {
        ok: false,
        status: res.status,
        error: '보이스룸 유지 패킷이 거부됐어요 (' + res.error + '). liveId가 맞는지 확인하세요.',
      };
    }
    return { ok: true, status: res.status, liveId: String(liveId), title };
  }

  async stopVoiceRoom(chatId, { liveId = null } = {}) {
    const attempts = [];
    if (liveId) {
      for (const method of ['VREND', 'VRLEAVE']) {
        try {
          const res = await this.request(method, { roomId: toLong(chatId), liveId: toLong(liveId) });
          const status = statusOf(res);
          if (status === 0) {
            try {
              await this.request('SETMETA', { chatId: toLong(chatId), type: 11, content: JSON.stringify({ liveon: false }) });
            } catch {}
            return { ok: true, status, method, liveId: String(liveId) };
          }
          attempts.push(method + ':' + status);
        } catch (err) {
          attempts.push(method + ':' + err.message);
        }
      }
    }
    try {
      const res = await this.request('SETMETA', {
        chatId: toLong(chatId),
        type: 11,
        content: JSON.stringify({ liveon: false }),
      });
      const status = statusOf(res);
      if (status === 0) {
        return { ok: true, status, method: 'SETMETA', liveId, note: attempts.join(',') || undefined };
      }
      return {
        ok: false,
        status,
        liveId,
        error: '종료 실패 (' + (attempts.join(', ') || 'SETMETA ' + status) + ')',
      };
    } catch (err) {
      return { ok: false, error: err.message, liveId, detail: attempts };
    }
  }

  invalidate(chatId) {
    this.cache.delete(String(chatId));
  }
}

export { OPEN_PERM, isAdminPerm };
