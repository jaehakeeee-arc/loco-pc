// !도배방지 [2~50] — 같은 메시지를 10초 안에 N번 보내면 내보내기 (토글)
export function handleSpamGuard({ chat, args, store }) {
  const entry = store.get(chat);
  const first = args[0];
  if (first !== undefined) {
    const threshold = Number.parseInt(first, 10);
    if (!Number.isFinite(threshold) || threshold < 2 || threshold > 50) {
      return { reply: '사용법: !도배방지 [2~50]  (예: !도배방지 5)' };
    }
    store.update(chat, (e) => {
      e.spamGuard = { on: true, threshold };
    });
    return { reply: '도배방지 ON · 같은 메시지 ' + threshold + '회 / 10초 → 내보내기' };
  }
  const on = !entry.spamGuard.on;
  const threshold = entry.spamGuard.threshold || 5;
  store.update(chat, (e) => {
    e.spamGuard = { on, threshold };
  });
  return {
    reply: on ? '도배방지 ON · 같은 메시지 ' + threshold + '회 / 10초 → 내보내기' : '도배방지 OFF',
  };
}

export const command = { name: '도배방지', aliases: [], admin: true, handler: handleSpamGuard };
