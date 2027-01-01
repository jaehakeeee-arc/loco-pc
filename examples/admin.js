// 오픈채팅 관리 예제: !내보내기 @멘션, !멤버, 입퇴장 인사, 도배방지, 카운터(DataBase)
// 방장/부방장만 관리 명령 사용 가능. 봇 계정이 부방장 이상이어야 내보내기/가리기가 돼요.
const recent = {}; // userId -> [시간들]

async function onMessage(msg) {
  const text = msg.content.trim();

  // 도배방지: 10초에 6번 넘게 치면 메시지 가리기
  const now = Date.now();
  const key = msg.chatId + ":" + msg.sender.userId;
  recent[key] = (recent[key] || []).filter((t) => now - t < 10000).concat(now);
  if (recent[key].length > 6) {
    await msg.hide();
    return;
  }

  // 채팅 수 세기 (스크립트 전용 저장소)
  DataBase.set(key, DataBase.get(key, 0) + 1);
  if (text === "!내채팅") {
    return msg.reply(`${msg.sender.name}님 채팅 ${DataBase.get(key)}회`);
  }
  if (text === "!멤버") {
    const list = await bot.getMembers(msg.chatId);
    return msg.reply(`멤버 ${list.length}명\n${list.slice(0, 30).map((m) => m.name).join(", ")}`);
  }
  if (text.startsWith("!내보내기")) {
    if (!(await bot.isAdmin(msg.chatId, msg.sender.userId))) {
      return msg.reply("방장·부방장만 쓸 수 있어요.");
    }
    if (!msg.mentions.length) {
      return msg.reply("사용법: !내보내기 @닉네임");
    }
    for (const uid of msg.mentions) {
      const r = await bot.kick(msg.chatId, uid);
      msg.reply(r.ok ? "내보냈어요." : `실패: ${r.error}`);
    }
  }
}

// 입장 자동 인사를 쓰려면 아래 주석을 해제하세요 (기본값: 보내지 않음)
// function onJoin(ev) { bot.send(ev.chatId, `${ev.room}에 오신 걸 환영해요!`); }
function onLeave(ev) {
  console.log(`퇴장: ${ev.name || ev.userId} (${ev.room})`);
}
function onStart() {
  console.log("admin.js 시작");
}
