// 보이스룸: !보룸켜기 <제목>, !보룸유지 <liveId> [제목], !보룸끄기
// 봇은 마이크에 접속하지 않고 시그널(VRHEARTBEAT)만 유지한다. 48시간 후 자동 종료.
export const VOICE_TTL_MS = 48 * 60 * 60 * 1000;
export const VR_HEARTBEAT_MS = 20000;

function saveVoice(store, chat, { title, liveId }) {
  store.update(chat, (entry) => {
    entry.voiceRoom = {
      title,
      liveId: String(liveId),
      tick: 0,
      endsAt: Date.now() + VOICE_TTL_MS,
      muted: true,
    };
  });
}

export async function handleVoiceRoom({ chat, rest, store, admin }) {
  const title = (rest || '').trim();
  if (!title) return { reply: '사용법: !보룸켜기 <제목>' };
  const current = store.get(chat).voiceRoom;
  if (current?.liveId) {
    return {
      reply: '이미 보이스룸 "' + current.title + '" (liveId ' + current.liveId + ')을 유지 중이에요. 끄려면 !보룸끄기',
    };
  }
  const result = await admin.startVoiceRoom(chat, title);
  if (!result.ok) {
    return { reply: '보이스룸을 못 켰어요: ' + (result.error || result.status) };
  }
  saveVoice(store, chat, { title: result.title || title, liveId: result.liveId });
  return {
    reply:
      '보이스룸을 성공적으로 개설했습니다. (LiveID: ' + result.liveId + ')\n제목: ' + (result.title || title) +
      '\n마이크는 접속하지 않고 시그널만 유지해요 · 48시간 후 자동 종료.',
  };
}

export async function handleVoiceKeep({ chat, rest, store, admin }) {
  const parts = (rest || '').trim().split(/\s+/).filter(Boolean);
  const liveId = parts[0];
  const title = parts.slice(1).join(' ') || '보이스룸';
  if (!liveId || !/^\d+$/.test(liveId)) {
    return { reply: '사용법: !보룸유지 <liveId> [제목]' };
  }
  const result = await admin.attachVoiceRoom(chat, liveId, { title });
  if (!result.ok) return { reply: result.error || '보이스룸 유지에 실패했어요.' };
  saveVoice(store, chat, { title, liveId });
  return { reply: '보이스룸 "' + title + '" 유지 시작했어요 (liveId ' + liveId + '). 48시간 후 자동 종료해요.' };
}

export async function handleVoiceStop({ chat, store, admin }) {
  const current = store.get(chat).voiceRoom;
  if (!current) return { reply: '이 방에서 유지 중인 보이스룸이 없어요.' };
  const result = await admin.stopVoiceRoom(chat, { liveId: current.liveId });
  store.update(chat, (entry) => {
    entry.voiceRoom = null;
  });
  if (!result.ok) {
    return { reply: '하트비트는 멈췄어요. 종료 패킷 실패: ' + (result.error || result.status) };
  }
  return { reply: '보이스룸 "' + current.title + '" 종료했어요. (' + (result.method || 'ok') + ')' };
}

export const commands = [
  { name: '보룸켜기', aliases: [], admin: true, handler: handleVoiceRoom },
  { name: '보룸유지', aliases: [], admin: true, handler: handleVoiceKeep },
  { name: '보룸끄기', aliases: [], admin: true, handler: handleVoiceStop },
];
