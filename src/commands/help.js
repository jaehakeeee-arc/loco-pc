// !ping / !help (별칭: !도움말)

export const HELP_TEXT = [
  'LOCO 봇 명령어 목록',
  '',
  '[유저]',
  '!ping — 지연시간(ms)과 함께 Pong!',
  '!room / !방ID / !방아이디 — 이 채팅방 ID(= 강제전송 shortcut ID) 보기',
  '!help / !도움말 — 이 목록',
  '!채팅순위 — 이 방 누적 채팅 순위 (TOP 10 · 봇 추적 이후)',
  '!일일채팅순위 — 오늘(KST) 채팅 순위 (자정 초기화)',
  '',
  '[관리자 · 방장/부방장만]',
  '!도배방지 [N] — 같은 메시지를 10초 안에 N번 보내면 내보내기 (토글, 기본 N=5)',
  '!내풀 @멘션 — 멘션한 사람을 내보내고 바로 풀기',
  '!들낙 — 마지막으로 나간 사람을 내보내기(밴). 방에 없어도 가능',
  '!레이드 — 지금부터 입장하는 사람 전부 내풀 (토글)',
  '!보룸켜기 <제목> — 보이스룸 개설 (VRSTART) · 48시간 유지',
  '!보룸유지 <liveId> [제목] — 이미 켠 보이스룸 유지 (VRHEARTBEAT)',
  '!보룸끄기 — 보이스룸 종료 (VREND/VRLEAVE)',
  '!홍보방지켜기 — 허용 목록 외 링크 메시지 가리기 (토글)',
  '!홍보링크설정 <링크> — 허용 링크 추가',
  '!홍보링크목록 — 허용 링크 보기',
  '!홍보링크삭제 <링크> — 허용 링크 삭제',
  '',
  '※ 내보내기·가리기·권한 확인은 오픈채팅에서만 동작합니다.',
  '※ 채팅순위는 봇이 방에 들어와 추적한 이후 메시지만 셉니다.',
].join('\n');

export function handlePing({ receivedAt } = {}) {
  const elapsed = Math.max(0, Date.now() - (receivedAt ?? Date.now()));
  return { reply: 'Pong! ' + elapsed + 'ms' };
}

export function handleHelp() {
  return { reply: HELP_TEXT };
}

export function handleRoom({ chat, session } = {}) {
  const id = String(chat ?? '');
  const lines = ['채팅방 ID: ' + id];
  try {
    const name = session?.rooms?.get?.(id)?.name;
    if (name && String(name) !== id) lines.push('방 이름: ' + name);
  } catch {}
  return { reply: lines.join('\n') };
}

export const commands = [
  { name: 'ping', aliases: [], admin: false, handler: handlePing },
  { name: 'room', aliases: ['방id', '방아이디', 'chatid', 'roomid'], admin: false, handler: handleRoom },
  { name: 'help', aliases: ['도움말'], admin: false, handler: handleHelp },
];
