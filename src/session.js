import { EventEmitter } from 'node:events';
import { Binary, Long } from 'bson';
import * as cfg from './config.js';
import { LocoCipher } from './crypto.js';
import { LocoConnection } from './connection.js';
import { SendScheduler } from './safety.js';

export class LocoAuthError extends Error {
  constructor(status, method) {
    super(method + ' rejected with status ' + status);
    this.status = status;
  }
}

const toLong = (v) => typeof v === 'bigint' ? Long.fromBigInt(v) : Long.fromValue(v);
const jsonSafe = (o) => JSON.stringify(o, (k, v) => typeof v === 'bigint' ? v.toString() : v);
const rand = (min, max) => min + Math.random() * (max - min);

export class LocoSession extends EventEmitter {
  constructor(creds, net = {}) {
    super();
    this.creds = creds;
    this.net = net;
    this.log = net.log ?? (() => {});
    this.conn = null;
    this.pingTimer = null;
    this.msgId = Math.floor(Date.now() / 1000);
    this.rooms = new Map();
    this.scheduler = new SendScheduler({ log: this.log, options: net.safety ?? {} });
  }

  cipher() {
    return new LocoCipher(this.net.cipherOptions ?? {});
  }

  async #book() {
    const host = this.net.bookingHost ?? cfg.BOOKING_HOST;
    const port = this.net.bookingPort ?? cfg.BOOKING_PORT;
    let hosts = [];
    let ports = [];
    try {
      const conn = this.net.bookingTls === false
        ? await LocoConnection.connectSecure(host, port, this.cipher())
        : await LocoConnection.connectTls(host, port);
      conn.on('error', () => {});
      const res = await conn.request('GETCONF', { MCCMNC: cfg.MCCMNC, os: cfg.OS, model: '' });
      conn.close();
      if (res.body.status !== undefined && res.body.status !== 0) {
        throw new Error('GETCONF status ' + res.body.status);
      }
      hosts = res.body.ticket?.lsl ?? [];
      ports = res.body.wifi?.ports ?? [];
    } catch (e) {
      this.log('booking failed (' + e.message + '); using built-in checkin fallbacks');
    }
    hosts = [...new Set([...(this.net.checkinHosts ?? hosts), cfg.CHECKIN_HOST_FALLBACK])];
    ports = [...new Set([...(this.net.checkinPorts ?? ports), ...cfg.CHECKIN_PORTS_FALLBACK])];
    return { hosts, ports };
  }

  async #checkin({ hosts, ports }) {
    let lastErr;
    for (const host of hosts) {
      for (const port of ports.slice(0, 3)) {
        let conn;
        try {
          conn = await LocoConnection.connectSecure(host, port, this.cipher(), { timeoutMs: 5000 });
          conn.on('error', () => {});
          const res = await conn.request('CHECKIN', {
            userId: Long.fromString(String(this.creds.userId)),
            os: cfg.OS,
            ntype: 0,
            appVer: cfg.APP_VERSION,
            MCCMNC: cfg.MCCMNC,
            lang: cfg.LANG,
            countryISO: cfg.COUNTRY_ISO,
            useSub: true,
          });
          if (res.body.host && res.body.port) return { host: res.body.host, port: res.body.port };
          lastErr = new Error('CHECKIN failed: ' + jsonSafe(res.body));
          if (res.body.status === -203) break;
        } catch (e) {
          lastErr = e;
          this.log('checkin ' + host + ':' + port + ' failed: ' + e.message);
        } finally {
          conn?.close();
        }
      }
    }
    throw lastErr ?? new Error('checkin failed');
  }

  async resolveServer() {
    return this.#checkin(await this.#book());
  }

  async connect() {
    const target = await this.resolveServer();
    this.log('LOCO server: ' + target.host + ':' + target.port);
    const conn = await LocoConnection.connectSecure(target.host, target.port, this.cipher());
    this.conn = conn;
    this.scheduler.reset();
    conn.on('push', (p) => this.#onPush(p));
    conn.on('error', (e) => this.log('socket error: ' + e.message));
    conn.on('close', () => {
      this.#stopPing();
      this.scheduler.abort(new Error('연결이 끊겨 대기 중이던 메시지를 취소했습니다'));
      this.emit('close');
    });
    const res = await conn.request('LOGINLIST', {
      appVer: cfg.APP_VERSION,
      prtVer: cfg.PROTOCOL_VERSION,
      os: cfg.OS,
      lang: cfg.LANG,
      dtype: cfg.DTYPE,
      duuid: this.creds.deviceUuid,
      oauthToken: this.creds.accessToken,
      ntype: 0,
      MCCMNC: cfg.MCCMNC,
      revision: 0,
      chatIds: [],
      maxIds: [],
      lastTokenId: Long.ZERO,
      lbk: 0,
      rp: new Binary(Buffer.from([0, 0, 255, 255, 0, 0])),
      bg: false,
    });
    const status = res.body.status ?? res.statusCode;
    if (status !== 0) {
      conn.close();
      throw new LocoAuthError(status, 'LOGINLIST');
    }
    this.userId = res.body.userId;
    this.#ingestChatDatas(res.body.chatDatas);
    let page = res.body;
    try {
      while (page.eof === false) {
        const next = await conn.request('LCHATLIST', {
          lastTokenId: page.lastTokenId ?? Long.ZERO,
          lastChatId: page.lastChatId ?? Long.ZERO,
        });
        if ((next.body.status ?? 0) !== 0) break;
        this.#ingestChatDatas(next.body.chatDatas);
        page = next.body;
      }
    } catch (e) {
      this.log('LCHATLIST paging stopped: ' + e.message);
    }
    this.#startPing();
    return {
      chats: this.rooms.size || (res.body.chatDatas ?? []).length,
      userId: res.body.userId,
    };
  }

  #ingestChatDatas(list) {
    if (!Array.isArray(list)) return;
    for (const raw of list) {
      try {
        const room = chatDataToRoom(raw);
        if (room) this.rooms.set(room.chatId, room);
      } catch {}
    }
  }

  listRooms() {
    return [...this.rooms.values()].sort((a, b) => a.name.localeCompare(b.name, 'ko'));
  }

  // Jittered heartbeat: fixed 30s intervals look like a machine.
  #startPing() {
    this.#stopPing();
    const tick = () => {
      const base = cfg.PING_INTERVAL_MS;
      let delay = base * rand(0.7, 1.35);
      if (Math.random() < 0.1) delay *= 1.7; // occasional longer idle gap
      delay = Math.min(delay, 75000);
      this.pingTimer = setTimeout(() => {
        this.pingTimer = null;
        if (!this.conn) return;
        this.conn.request('PING', {}, { timeoutMs: 10000 }).catch((e) => {
          this.log('PING failed: ' + e.message);
          this.conn?.close();
        });
        tick();
      }, delay);
      this.pingTimer.unref?.();
    };
    tick();
  }

  #stopPing() {
    if (this.pingTimer) clearTimeout(this.pingTimer);
    this.pingTimer = null;
  }

  #onPush(push) {
    const { method, body } = push;
    if (method === 'MSG' && body.chatLog) {
      const chatLog = body.chatLog;
      {
        const chatId = String(body.chatId ?? chatLog.chatId);
        if (chatId && !this.rooms.has(chatId)) {
          const isOpen = body.li !== undefined && body.li !== null && String(body.li) !== '0';
          this.rooms.set(chatId, {
            chatId,
            name: isOpen ? '오픈채팅 (' + chatId.slice(-6) + ')' : '채팅방 (' + chatId.slice(-6) + ')',
            isOpenChat: isOpen,
          });
        } else if (chatId && body.li !== undefined && body.li !== null && String(body.li) !== '0') {
          const room = this.rooms.get(chatId);
          if (room && !room.isOpenChat) this.rooms.set(chatId, { ...room, isOpenChat: true });
        }
      }
      this.emit('message', {
        chatId: BigInt(body.chatId ?? chatLog.chatId),
        logId: BigInt(chatLog.logId ?? 0),
        authorId: BigInt(chatLog.authorId ?? 0),
        text: typeof chatLog.message === 'string' ? chatLog.message : '',
        type: Number(chatLog.type ?? 0),
        nickname: body.authorNickname,
        attachment: chatLog.attachment ?? chatLog.extra ?? null,
        linkId: body.li !== undefined && body.li !== null ? BigInt(body.li) : null,
        receivedAt: Date.now(),
        raw: body,
      });
      if (Number(chatLog.type ?? 0) === 0) {
        const leave = extractLeaveEvent(body);
        if (leave) this.emit('member_left', leave);
      }
    } else if (method === 'NEWMEM') {
      const chatLog = body.chatLog ?? {};
      const chatId = body.chatId ?? chatLog.chatId;
      const userId = chatLog.authorId ?? body.authorId ?? body.userId;
      if (chatId !== undefined && userId !== undefined) {
        this.emit('member_joined', {
          chatId: BigInt(chatId),
          userId: BigInt(userId),
          logId: chatLog.logId !== undefined ? BigInt(chatLog.logId) : 0n,
          raw: body,
        });
      }
      this.emit('push', push);
    } else if (method === 'DELMEM') {
      const leave = extractLeaveEvent(body);
      if (leave) this.emit('member_left', leave);
      this.emit('push', push);
    } else if (method === 'KICKOUT') {
      this.scheduler.abort(new Error('세션이 종료되었습니다'));
      this.emit('kicked', body.reason);
    } else {
      this.emit('push', push);
    }
  }

  // All outgoing text goes through the SendScheduler: typing delay, per-room gap,
  // global token bucket, hourly/daily caps, duplicate suppression, throttle cooldown.
  async sendText(chatId, text) {
    if (!this.conn) throw new Error('not connected');
    return this.scheduler.enqueue(String(chatId), String(text), async () => {
      return this.#write(chatId, String(text), undefined);
    });
  }

  // Sends a type-1 WRITE with an `extra` attachment (card/button templates, etc).
  // The attachment is also paced by the same safety scheduler as text.
  async sendAttachment(chatId, attachment, text = '') {
    if (!this.conn) throw new Error('not connected');
    const extra = typeof attachment === 'string' ? attachment : JSON.stringify(attachment);
    const caption = String(text ?? '');
    return this.scheduler.enqueue(
      String(chatId),
      caption,
      async () => this.#write(chatId, caption, extra),
      { dedupKey: 'extra:' + extra },
    );
  }

  async #write(chatId, text, extra) {
    if (!this.conn) throw new Error('not connected');
    const body = {
      chatId: toLong(chatId),
      msgId: Long.fromNumber(++this.msgId),
      type: 1,
      msg: text ?? '',
      noSeen: false,
    };
    if (extra !== undefined) body.extra = extra;
    const res = await this.conn.request('WRITE', body);
    const status = res.body.status ?? res.statusCode;
    if (status !== 0) {
      const err = new Error('WRITE failed with status ' + status);
      err.status = status;
      throw err;
    }
    return res.body;
  }

  safetyStats() {
    return this.scheduler.stats();
  }

  close() {
    this.#stopPing();
    this.scheduler.abort(new Error('세션이 종료되었습니다'));
    this.conn?.close();
  }
}

function extractLeaveEvent(raw) {
  if (!raw || typeof raw !== 'object') return null;
  const chatLog = raw.chatLog ?? {};
  const chatId = raw.chatId ?? chatLog.chatId;
  if (chatId === undefined || chatId === null) return null;
  let userId = raw.member?.userId ?? raw.member?.user_id ?? raw.userId;
  let nick = typeof raw.member?.nickName === 'string' ? raw.member.nickName
    : typeof raw.member?.nickname === 'string' ? raw.member.nickname : '';
  if (userId === undefined || userId === null) {
    const msg = chatLog.message;
    if (typeof msg === 'string' && msg.trim().startsWith('{')) {
      try {
        const fixed = msg.replace(/"(?:[^"\\]|\\.)*"|(-?\d{16,})/g, (m) => m.startsWith('"') ? m : '"' + m + '"');
        const parsed = JSON.parse(fixed);
        const feedType = Number(parsed.feedType ?? parsed.feed_type);
        if (feedType === 2 || feedType === 3 || feedType === 6 || parsed.member) {
          userId = parsed.member?.userId ?? parsed.member?.user_id;
          nick = typeof parsed.member?.nickName === 'string' ? parsed.member.nickName
            : typeof parsed.member?.nickname === 'string' ? parsed.member.nickname : nick;
        }
      } catch {}
    }
  }
  if (userId === undefined || userId === null) userId = chatLog.authorId;
  if (userId === undefined || userId === null) return null;
  return {
    chatId: BigInt(chatId),
    userId: BigInt(userId),
    nick: nick || '',
    logId: chatLog.logId !== undefined && chatLog.logId !== null ? BigInt(chatLog.logId) : 0n,
    raw,
  };
}

function chatDataToRoom(raw) {
  if (!raw || typeof raw !== 'object') return null;
  const idRaw = raw.c ?? raw.chatId ?? raw.id;
  if (idRaw === undefined || idRaw === null) return null;
  const chatId = typeof idRaw === 'object' && typeof idRaw.toString === 'function' ? idRaw.toString() : String(idRaw);
  if (!chatId || chatId === '0') return null;
  const type = String(raw.t ?? raw.type ?? '');
  const linkRaw = raw.li ?? raw.linkId;
  const hasLink = linkRaw !== undefined && linkRaw !== null && String(linkRaw) !== '0';
  const isOpenChat = hasLink || /^O/i.test(type) || /open/i.test(type);
  let name = '';
  const metas = raw.chatMetas ?? raw.meta ?? raw.metas ?? [];
  if (Array.isArray(metas)) {
    for (const meta of metas) {
      const mt = Number(meta?.type ?? meta?.t);
      const content = meta?.content ?? meta?.c;
      if (mt === 3 && typeof content === 'string' && content.trim()) {
        let text = content.trim();
        if (text.startsWith('{')) {
          try { text = JSON.parse(text).text ?? text; } catch {}
        }
        if (text) { name = text; break; }
      }
    }
  }
  if (!name && typeof raw.name === 'string' && raw.name.trim()) name = raw.name.trim();
  if (!name) {
    const members = raw.displayUserList ?? raw.displayMembers ?? raw.members;
    if (Array.isArray(members) && members.length) {
      const nicks = members.map((m) => m?.nickName || m?.nickname || m?.n).filter((s) => typeof s === 'string' && s.trim());
      if (nicks.length) name = nicks.slice(0, 3).join(', ') + (nicks.length > 3 ? ' 외' : '');
    }
  }
  if (!name) {
    const link = raw.openLink ?? raw.link ?? {};
    const ln = link.ln ?? link.name ?? link.linkName ?? raw.ln;
    if (typeof ln === 'string' && ln.trim()) name = ln.trim();
  }
  if (!name) {
    const prefix = isOpenChat ? '오픈채팅' : type.includes('Direct') ? '1:1채팅' : '채팅방';
    name = prefix + ' (' + chatId.slice(-6) + ')';
  }
  return { chatId, name, isOpenChat };
}
