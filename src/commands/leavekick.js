// !들낙 — 마지막으로 나간 사람을 내보내기(밴). 방에 없어도 가능.
export async function handleLeaveKick({ chat, store, admin }) {
  const leaver = store.getLastLeaver(chat);
  if (!leaver?.userId) {
    return { reply: '마지막으로 나간 사람이 없어요. 봇이 켜진 뒤 누군가 나간 뒤에 다시 써 주세요.' };
  }
  const name = leaver.nick || leaver.userId;
  const result = await admin.kickAbsent(chat, leaver.userId);
  if (result.ok) {
    store.clearLastLeaver(chat);
    return { reply: '마지막으로 나간 ' + name + ' 님을 내보냈어요.' };
  }
  return {
    reply: '마지막으로 나간 ' + name + ' 님 내보내기 실패: ' + (result.error ?? 'status ' + result.status),
  };
}

export const command = { name: '들낙', aliases: [], admin: true, handler: handleLeaveKick };
