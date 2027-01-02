# loco-pc

카카오톡 **LOCO** 프로토콜 클라이언트이자 스크립트 봇 런타임의 PC(Node.js) 버전입니다.
`node-kakao`처럼 라이브러리로 쓸 수도 있고, `loco` CLI로 바로 봇을 돌릴 수도 있습니다.

- 최신 카카오톡 Android 프로토콜 대응 (`APP_VERSION 26.11.1`, XVC 시드/로그인/체크인/LOCO 핸드셰이크)
- **기본 로코 봇 내장**: `loco run`만 하면 `!ping`, `!help`, `!채팅순위`, `!일일채팅순위`, `!도배방지`,
  `!내풀`, `!들낙`, `!레이드`, `!보룸켜기/유지/끄기`, `!홍보방지켜기`, `!홍보링크설정/목록/삭제`가 바로 동작
- `onMessage` / `onJoin` / `onLeave` / `onStart` / `onStop` / 레거시 `response` 스크립트 지원
- 오픈채팅 관리 API (`kick`, `unban`, `kickUnban`, `kickAbsent`, `hideMessage`, `getMembers`, `isAdmin`, 보이스룸)
- **안전 모드**: 타이핑 시뮬레이션, 방별 전송 간격, 토큰 버킷, 시간/일일 상한, 중복 억제,
  속도 제한 응답 시 자동 백오프, PING 랜덤화, 보조 요청 페이싱
- Node.js 20+ / Windows · macOS · Linux

> 카카오톡 공식 제품이 아니며 카카오와 무관합니다. 계정 사용에 따른 책임은 사용자에게 있습니다.

## 설치

```bash
# 이 저장소에서 바로
npm install
node bin/loco.js help

# 또는 전역 CLI로
npm install -g .
loco help
```

## CLI 사용법

### 1) 로그인

```bash
loco login --email you@example.com
```

- 비밀번호는 입력해도 화면에 표시되지 않습니다.
- 처음 보는 기기라면 카카오톡 앱에서 확인할 **기기 인증번호**가 콘솔에 출력됩니다.
- 성공하면 `~/.loco/.kakao-session.json` (권한 600)과 `~/.loco/account.json`에 저장됩니다.

### 2) 봇 실행

```bash
loco run
```

- **기본 로코 봇**이 함께 켜져서 앱의 기본 명령어/기능이 바로 동작합니다 (`--no-builtin`으로 끄기).
  방별 설정·채팅 순위·마지막 퇴장자·보이스룸 상태는 `~/.loco/chats.json`에 저장됩니다.
- `~/.loco/scripts/`의 스크립트를 모두 로드하고 메시지를 기다립니다. 첫 실행 시 `examples/`가 복사됩니다.
- 연결이 끊기면 지터가 섞인 지수 백오프로 자동 재연결합니다.
- `-950`(토큰 만료)이면 refresh token으로 갱신하고, 실패하면 재로그인합니다.
- `-997`(계정 제한), `-999`(버전 오래됨), 비밀번호 오류 등은 재시도하지 않고 멈춥니다.

실행 중 REPL 명령:

| 명령 | 설명 |
|---|---|
| `/rooms` | 채팅방 목록 (chatId, 이름) |
| `/send <chatId> <텍스트>` | 해당 방에 메시지 전송 (안전 모드 적용) |
| `/status` | 연결 상태 및 안전 모드 통계 |
| `/scripts` | 로드된 스크립트 목록 |
| `/commands` | 내장 기본 봇 명령어 목록 |
| `/reload` | 스크립트 다시 로드 |
| `/quit` | 종료 |

### 기본 로코 봇 명령어 (채팅방에서 `!`)

| 명령 | 권한 | 설명 |
|---|---|---|
| `!ping` | 모두 | `Pong! <지연>ms` |
| `!help` / `!도움말` | 모두 | 명령어 목록 |
| `!채팅순위` | 모두 | 이 방 누적 채팅 순위 TOP 10 (봇 제외) |
| `!일일채팅순위` | 모두 | 오늘(KST) 채팅 순위, 자정 초기화 |
| `!도배방지 [2~50]` | 방장·부방장 | 같은 메시지 N회/10초 → 내보내기 토글 (기본 N=5) |
| `!내풀 @멘션` | 방장·부방장 | 멘션한 사람 내보내고 바로 풀기 |
| `!들낙` | 방장·부방장 | 마지막으로 나간 사람 내보내기(밴) |
| `!레이드` | 방장·부방장 | 지금부터 입장하는 사람 전부 내풀 (토글) |
| `!보룸켜기 <제목>` | 방장·부방장 | 보이스룸 개설 (VRSTART, 48시간 유지) |
| `!보룸유지 <liveId> [제목]` | 방장·부방장 | 기존 보이스룸 유지 (VRHEARTBEAT 20초마다) |
| `!보룸끄기` | 방장·부방장 | 보이스룸 종료 (VREND/VRLEAVE → SETMETA) |
| `!홍보방지켜기` | 방장·부방장 | 허용 목록 외 링크 메시지 가리기 (토글) |
| `!홍보링크설정 <링크>` | 방장·부방장 | 허용 링크 추가 |
| `!홍보링크목록` | 방장·부방장 | 허용 링크 보기 |
| `!홍보링크삭제 <링크>` | 방장·부방장 | 허용 링크 삭제 |

내보내기·가리기·권한 확인은 오픈채팅에서만 동작하고, 봇 계정이 방장/부방장이어야 합니다.
모든 답장/안내 메시지는 안전 모드 스케줄러를 통과합니다.

### 3) 카카오톡 버전/연결 확인

```bash
loco check          # login.json 프로브 + booking 서버 도달성
loco check --deep   # GETCONF → CHECKIN → LOGINLIST 핸드셰이크까지 실제 확인
```

계정/비밀번호 없이 동작합니다. `login.json`이 `status 30`(비번 불일치)을 주면 클라이언트 버전이
서버에 받아들여진 것이고, `-999`가 나오면 `APP_VERSION`을 올려야 합니다. `--deep`에서 `-950`이
나오면 가짜 토큰이 거부된 정상 상태(프로토콜/버전 통과)입니다.

### 4) 스크립트 관리

```bash
loco scripts                       # 목록
loco scripts add hello.js ./hello.js
loco scripts enable hello.js
loco scripts disable hello.js
loco scripts show hello.js
loco scripts rm hello.js
```

### 기타

```bash
loco whoami     # 저장된 계정/세션 상태
loco logout     # 저장된 세션 삭제
loco version
```

주요 옵션: `--data <폴더>`, `--device <모델>` (기본 `SM-T875N`), `--safety-off`, `--no-builtin`,
`--reply-to-self` / `--no-reply-to-self`, `--password <비번>`, `--quiet`.

## 스크립트 API

`~/.loco/scripts/*.js`는 vm 샌드박스에서 실행되며 아래 전역을 쓸 수 있습니다.

```js
// examples/ping.js
function onMessage(msg) {
  if (msg.content === "!안녕") msg.reply("안녕하세요! " + msg.sender.name + "님");
}
```

> `!ping`, `!help` 등 기본 명령어는 내장 기본 봇이 처리하므로 예제 스크립트는 겹치지 않는 트리거를 씁니다.

### 버튼 메시지 예제 (`examples/button.js`)

```js
// !버튼 <버튼문구> <http(s) 링크>
function onMessage(msg) {
  if (!msg.content.startsWith("!버튼 ")) return;
  const m = msg.content.slice(4).trim().match(/^(.*?)\s+(https?:\/\/\S+)$/);
  if (!m) return msg.reply("사용법: !버튼 <버튼문구> <http(s) 링크>");
  msg.replyButton({ text: "아래 버튼을 눌러보세요", buttonTitle: m[1], url: m[2] });
}
```

- `loco scripts add button.js examples/button.js` 후 `/reload`
- `examples/button-page.html`은 버튼 링크로 열어줄 정적 페이지 템플릿입니다. 페이지가 열리자마자
  `kakaotalk://` 대신 Android `intent://`(ACTION_SEND, `text/x-kakaotalk`, `shortcut.ID`)를 쏴서
  누른 사람 계정으로 메시지를 보내게 합니다. `TEXT`, `SHORTCUT_ID`를 바꿔 아무 정적 호스팅에 올리면 됩니다.
- 일반 계정이 보낸 카드에서 카톡이 버튼 UI를 그려주는지는 실기기 테스트가 필요합니다.
- 첨부 전송도 `SendScheduler`(타이핑 지연·방별 간격·상한·중복 차단)를 그대로 통과합니다. 중복 차단 키는 캡션이 아니라 첨부 JSON 기준입니다.

### `onMessage(msg)`

| 필드 | 설명 |
|---|---|
| `msg.content` | 메시지 텍스트 |
| `msg.room` / `msg.chatId` | 방 이름 / 방 ID |
| `msg.sender.name` / `msg.sender.userId` | 보낸 사람 |
| `msg.isMine`, `msg.isOpenChat`, `msg.isMention`, `msg.mentions` | 메타 정보 |
| `msg.logId`, `msg.type`, `msg.attachment` | 로그 ID, 메시지 타입, 첨부 |
| `await msg.reply(text)` | 답장 (모든 발신은 안전 모드 스케줄러를 통과) |
| `await msg.replyAttachment(attachment, text?)` | `extra` 첨부(JSON)를 붙여 보내기 |
| `await msg.replyButton({ text, title?, buttonTitle?, url?, buttons? })` | 링크 버튼 카드(텍스트 카드 템플릿) 보내기 |
| `await msg.hide()` | 오픈채팅에서 메시지 가리기 |

### 전역

- `bot.send(chatId, text)` — 메시지 전송
- `bot.sendAttachment(chatId, attachment, text?)` — `extra` 첨부(JSON)를 붙여 전송 (`type 1` WRITE)
- `bot.sendButton(chatId, { text, title?, buttonTitle?, url?, buttons? })` — 링크 버튼 카드 전송
- `bot.buildCard(opts)` — 카드 템플릿(`{ template: { outputs: [{ textCard }] } }`) 객체 생성
- `bot.kick(chatId, userId)`, `bot.unban(chatId, userId)`, `bot.kickUnban(chatId, userId)`
- `bot.deleteMessage(chatId, logId, type?)`, `bot.getMembers(chatId)`, `bot.isAdmin(chatId, userId)`
- `bot.request(method, body)` — 임의의 LOCO 패킷 요청
- `DataBase` — 스크립트별 JSON 저장소 (`get/set/remove/keys/all/clear`)
- `console` / `Log`, `require('node:fs')` 등 일부 내장 모듈, `fetch`, `setTimeout` 계열
- `bot.isConnected()`, `bot.myUserId()`, `bot.log(...)`

`onJoin(ev)`, `onLeave(ev)`, `onStart()`, `onStop()`, `response(room, msg, sender, isGroupChat, replier)`도 지원합니다.

## 라이브러리로 사용

```js
import {
  LocoSession,
  LocoAdmin,
  SendScheduler,
  loginWithPassword,
  generateDeviceUuid,
} from "loco-pc";

const creds = await loginWithPassword({
  email: "you@example.com",
  password: process.env.KAKAO_PASSWORD,
  deviceUuid: generateDeviceUuid(),
  deviceName: "SM-T875N",
  deviceModel: "SM-T875N",
});

const session = new LocoSession(creds, { log: console.log });
const info = await session.connect();
console.log("connected, rooms:", info.chats);

session.on("message", (m) => {
  console.log(m.chatId.toString(), m.nickname, m.text);
});

await session.sendText("1234567890123456789", "hello from loco-pc");
```

`LocoSession`은 `EventEmitter`이며 `message`, `member_joined`, `member_left`, `push`, `close`, `kicked` 이벤트를 냅니다.

## 안전 모드

모든 발신은 `SendScheduler`(`src/safety.js`)를 통과합니다.

| 항목 | 기본값 | 환경변수 |
|---|---|---|
| 타이핑 시뮬레이션 | 0.75초 + 글자당 95ms (±25%, 최대 6.5초) | `LOCO_SAFETY_TYPING_BASE`, `LOCO_SAFETY_TYPING_PER_CHAR` |
| 같은 방 재전송 간격 | 2.6–5.2초 랜덤 | `LOCO_SAFETY_CHAT_GAP_MIN/MAX` |
| 전체 속도 | 분당 10건, 버스트 3 | `LOCO_SAFETY_RPM`, `LOCO_SAFETY_BURST` |
| 시간당 / 일일 상한 | 90건 / 600건 | `LOCO_SAFETY_HOURLY`, `LOCO_SAFETY_DAILY` |
| 중복 억제 | 같은 방·같은 문구 12초 | `LOCO_SAFETY_DUP_MS` |
| 호흡 휴식 | 15건마다 15–45초 | — |
| 야간(02–07 KST) | 지연 ×2.5 | — |
| 속도 제한 대응 | 60초 → 최대 30분 백오프 | — |
| 끄기 | — | `LOCO_SAFETY=off` 또는 `--safety-off` |

추가로 PING 간격을 30초 고정에서 21–40초 랜덤(가끔 1.7배)으로 바꿨고,
`CHATINFO`/`GETMEM`/`KICKMEM` 같은 보조 요청은 350–800ms 간격으로 페이싱합니다.
서버가 `-14/-20/-21/-30/-32/13/27` 같은 속도 제한 상태를 돌려주면 자동으로 쉬었다가 재개합니다.

## 프로토콜 메모

- 로그인: `https://katalk.kakao.com/android/account/login.json` (+ `oauth2_token.json`, `passcodeLogin/*`)
- 부킹: `booking-loco.kakao.com:443` → `GETCONF`로 체크인 서버 목록 획득
- 체크인: `ticket-loco.kakao.com:995/8080/443` → `CHECKIN`으로 LOCO 서버 주소 획득
- LOCO: RSA-OAEP(SHA-1)로 AES-128 키를 감싼 핸드셰이크 → AES-128-GCM 프레임 → BSON 패킷
- 주요 패킷: `LOGINLIST`, `LCHATLIST`, `WRITE`, `PING`, `CHATINFO`, `GETMEM`, `KICKMEM`, `KLDELITEM`, `REWRITE`, `SETMETA`

## 개발

```bash
npm test
```

```
src/
  config.js      프로토콜 상수 / 버전
  crypto.js      RSA 핸드셰이크 + AES-GCM/CFB 프레임
  packet.js      LOCO 헤더 + BSON 인코딩/디코딩
  connection.js  TLS/TCP 소켓, 요청-응답 매칭, 보조 요청 페이서
  session.js     LOGINLIST/LCHATLIST, PUSH 처리, PING, 메시지 전송
  safety.js      발신 스케줄러(안전 모드)
  auth.js        로그인/토큰 갱신/기기 인증번호
  admin.js       오픈채팅 관리 + 보이스룸
  bot.js         기본 로코 봇 (내장 명령어 디스패처, 도배/홍보 감시, 레이드, 보이스룸 하트비트)
  commands/      내장 명령어 (help, kick, leavekick, promo, rank, spam, voice)
  store.js       방별 설정/채팅 순위 저장 (~/.loco/chats.json)
  spam.js        반복 메시지 감지
  doctor.js      `loco check` (카카오톡 버전/핸드셰이크 확인)
  engine.js      스크립트 vm 엔진
  cli.js         `loco` 명령 구현
```
