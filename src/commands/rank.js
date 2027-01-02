// !채팅순위 (누적) / !일일채팅순위 (오늘 KST, 자정 초기화)
import { kstDayKey } from '../store.js';

function formatRanking(title, rows, footer) {
  if (!rows.length) return title + '\n아직 집계된 채팅이 없어요.\n' + footer;
  const lines = rows.map((row) => row.rank + '. ' + row.nick + ' — ' + row.count + '회');
  return title + '\n' + lines.join('\n') + '\n' + footer;
}

function excludeSelf(selfId) {
  return selfId !== undefined && selfId !== null && selfId !== '' ? [String(selfId)] : [];
}

export function handleChatRank({ chat, store, selfId }) {
  const rows = store.ranking(chat, 'lifetime', { excludeIds: excludeSelf(selfId), limit: 10 });
  return {
    reply: formatRanking(
      '📊 채팅순위 (누적)',
      rows,
      '※ 봇이 추적하기 시작한 이후 메시지만 집계됩니다. (봇 본인 제외)',
    ),
  };
}

export function handleDailyChatRank({ chat, store, selfId }) {
  const day = kstDayKey();
  const rows = store.ranking(chat, 'daily', { excludeIds: excludeSelf(selfId), limit: 10 });
  return {
    reply: formatRanking(
      '📊 일일채팅순위 (오늘 KST ' + day + ')',
      rows,
      '※ 매일 00:00 (Asia/Seoul)에 초기화됩니다. 봇 본인 제외 · 추적 시작 이후만.',
    ),
  };
}

export const commands = [
  { name: '채팅순위', aliases: [], admin: false, handler: handleChatRank },
  { name: '일일채팅순위', aliases: [], admin: false, handler: handleDailyChatRank },
];
