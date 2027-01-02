// !버튼 <버튼문구> <http(s) 링크>  → 링크 버튼이 달린 카드 메시지를 보냅니다.
// 예) !버튼 이거 눌러봐요 https://example.com/page
//
// 버튼을 누르면 카톡 인앱브라우저로 그 링크가 열립니다.
// (링크 페이지에서 kakaotalk intent 를 쏘면 "누른 사람이 메시지 보내고 창 닫힘"도 가능 — examples/button-page.html 참고)
//
// 주의: 일반 계정이 보낸 카드에 카톡이 버튼 UI를 그려줄지는 실기기 테스트가 필요합니다.
function onMessage(msg) {
  if (!msg.content.startsWith("!버튼 ")) return;
  const rest = msg.content.slice("!버튼 ".length).trim();
  const m = rest.match(/^(.*?)\s+(https?:\/\/\S+)$/);
  if (!m) {
    msg.reply("사용법: !버튼 <버튼문구> <http(s) 링크>");
    return;
  }
  const buttonTitle = m[1].trim().slice(0, 14) || "열기";
  const url = m[2].replace(/[)\].,!?;:'"]+$/, "");
  msg.replyButton({
    text: "아래 버튼을 눌러보세요",
    buttonTitle,
    url,
  });
}
