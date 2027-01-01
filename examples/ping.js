// !ping → pong  (가장 간단한 예제)
function onMessage(msg) {
  if (msg.content === "!ping") {
    msg.reply("pong");
  }
}
