// !버튼 <문구> <http(s) 링크>  → 문구 + 클릭되는 링크를 보냅니다.
// 예) !버튼 이거 눌러봐요 https://example.com/page
//
// 카톡은 일반 계정이 보낸 카드(extra/template)에는 버튼 UI를 그려주지 않아서,
// 링크를 그대로 보내서 카톡이 자동으로 클릭 가능한 링크(미리보기)로 바꿔주는 방식을 씁니다.
// 링크를 누르면 인앱브라우저로 열리고, 그 페이지가 intent 를 쏘면 "누른 사람이 메시지 전송 + 창 닫힘"이 됩니다.
// (examples/button-page.html 참고)
//
// !카드 <문구> <http(s) 링크>  → textCard 템플릿(extra)으로 보내기 (실험용, 일반 계정에선 버튼이 안 뜸)
function parseArgs(content, prefix) {
  const rest = content.slice(prefix.length).trim();
  const m = rest.match(/^(.*?)\s*(https?:\/\/\S+)$/);
  if (!m) return null;
  return { label: m[1].trim(), url: m[2].replace(/[)\].,!?;:'"]+$/, "") };
}

function onMessage(msg) {
  if (msg.content.startsWith("!버튼 ")) {
    const a = parseArgs(msg.content, "!버튼 ");
    if (!a) {
      msg.reply("사용법: !버튼 <문구> <http(s) 링크>");
      return;
    }
    msg.reply(a.label ? a.label + "\n" + a.url : a.url);
    return;
  }
  if (msg.content.startsWith("!카드 ")) {
    const a = parseArgs(msg.content, "!카드 ");
    if (!a) {
      msg.reply("사용법: !카드 <문구> <http(s) 링크>");
      return;
    }
    msg.replyButton({
      text: "아래 버튼을 눌러보세요",
      buttonTitle: a.label.slice(0, 14) || "열기",
      url: a.url,
    });
  }
}
