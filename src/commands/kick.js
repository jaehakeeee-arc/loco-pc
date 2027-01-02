// !내풀 @멘션 — 멘션한 사람을 내보내고 바로 풀기(내풀)
// !레이드 — 지금부터 입장하는 사람 전부 내풀 (토글)
import { parseAttachment, parseMentions } from '../util.js';

export async function handleKickUnban({ chat, message, admin }) {
  const mentions = parseMentions(message.attachment ?? message.raw?.chatLog?.attachment ?? parseAttachment(message.raw?.chatLog?.extra));
  if (!mentions.length) {
    return { reply: '사용법: !내풀 @닉네임  (내보낼 사람을 멘션해 주세요)' };
  }
  const lines = [];
  for (const uid of mentions) {
    const result = await admin.kickUnban(chat, uid);
    const id = result.uid ?? uid;
    lines.push(result.ok ? '✓ ' + id : '✗ ' + id + ': ' + (result.error ?? result.status));
  }
  return { reply: '내풀 결과\n' + lines.join('\n') };
}

export function handleRaid({ chat, store }) {
  const on = !store.get(chat).raid.on;
  store.update(chat, (entry) => {
    entry.raid = { on };
  });
  return {
    reply: on ? '레이드 ON · 지금부터 입장하는 사람을 전부 내풀합니다.' : '레이드 OFF',
  };
}

export const commands = [
  { name: '내풀', aliases: [], admin: true, handler: handleKickUnban },
  { name: '레이드', aliases: [], admin: true, handler: handleRaid },
];
