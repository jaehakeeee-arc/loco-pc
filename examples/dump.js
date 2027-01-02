// 받은 메시지의 타입/첨부(attachment)를 터미널 로그로 찍어보는 진단용 스크립트.
// 버튼 달린 메시지를 이 봇이 있는 방으로 전달/재전송하면 원본 구조가 로그에 나옵니다.
// (로그에는 최대 800자까지 출력)
function onMessage(msg) {
  if (msg.isMine) return;
  var hasAttach = msg.attachment && Object.keys(msg.attachment).length > 0;
  if (!hasAttach) return;
  Log.i(
    "[dump] room=" + msg.chatId +
    " sender=" + msg.sender.name + "(" + msg.sender.userId + ")" +
    " type=" + msg.type +
    " text=" + JSON.stringify(String(msg.content).slice(0, 60)) +
    " attachment=" + JSON.stringify(msg.attachment).slice(0, 800)
  );
}
