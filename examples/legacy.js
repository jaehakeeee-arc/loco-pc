// 메신저봇R 레거시 형식도 돼요. 쓰려면 이 스크립트를 켜세요.
function response(room, msg, sender, isGroupChat, replier) {
  if (msg === "!안녕") {
    replier.reply(sender + "님 안녕하세요! (" + room + ")");
  }
}
