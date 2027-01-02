// !안녕 → 인사  (가장 간단한 예제)
// !ping / !help 같은 기본 명령어는 loco run 에 내장된 기본 봇이 처리합니다.
function onMessage(msg) {
  if (msg.content === "!안녕") {
    msg.reply("안녕하세요! " + msg.sender.name + "님");
  }
}
