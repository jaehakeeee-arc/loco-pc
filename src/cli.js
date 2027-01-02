import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import readline from 'node:readline';
import { fileURLToPath } from 'node:url';
import {
  LocoAuthError,
  LocoSession,
} from './session.js';
import {
  generateDeviceUuid,
  loadSession,
  loginWithPassword,
  refreshAccessToken,
  saveSession,
} from './auth.js';
import { LocoAdmin } from './admin.js';
import { ScriptEngine } from './engine.js';
import { RATE_LIMIT_STATUSES } from './safety.js';
import { attachLocoBot, listCommands } from './bot.js';
import { checkKakao } from './doctor.js';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const PKG = JSON.parse(fs.readFileSync(path.join(HERE, '..', 'package.json'), 'utf8'));
const EXAMPLES_DIR = path.join(HERE, '..', 'examples');

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
const VERSION = PKG.version;

function log(line) {
  console.log('[' + new Date().toTimeString().slice(0, 8) + '] ' + line);
}

function parseArgs(argv) {
  const flags = {};
  const positional = [];
  const bools = new Set(['safety-off', 'reply-to-self', 'no-reply-to-self', 'force', 'help', 'version', 'quiet', 'no-builtin', 'deep']);
  const values = new Set(['email', 'device', 'data', 'password', 'name', 'file']);
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    if (arg === '-h') flags.help = true;
    else if (arg === '-v') flags.version = true;
    else if (arg.startsWith('--')) {
      const eq = arg.indexOf('=');
      const key = eq === -1 ? arg.slice(2) : arg.slice(2, eq);
      const inline = eq === -1 ? undefined : arg.slice(eq + 1);
      if (bools.has(key)) flags[key] = true;
      else if (values.has(key)) flags[key] = inline ?? argv[++i];
      else throw new Error('알 수 없는 옵션: --' + key);
    } else positional.push(arg);
  }
  return { flags, positional };
}

function dataDir(flags) {
  if (flags.data) return path.resolve(flags.data);
  if (process.env.LOCO_HOME) return path.resolve(process.env.LOCO_HOME);
  return path.join(os.homedir(), '.loco');
}

function ensureDataDir(dir) {
  fs.mkdirSync(dir, { recursive: true });
  const scriptsDir = path.join(dir, 'scripts');
  fs.mkdirSync(scriptsDir, { recursive: true });
  fs.mkdirSync(path.join(dir, 'script-data'), { recursive: true });
  if (!fs.existsSync(path.join(dir, '.examples-copied'))) {
    try {
      for (const name of fs.readdirSync(EXAMPLES_DIR)) {
        const target = path.join(scriptsDir, name);
        if (!fs.existsSync(target)) fs.copyFileSync(path.join(EXAMPLES_DIR, name), target);
      }
      fs.writeFileSync(path.join(dir, '.examples-copied'), '1');
    } catch (err) {
      log('ERROR 예제 복사 실패: ' + err.message);
    }
  }
}

function accountFile(dir) {
  return path.join(dir, 'account.json');
}

function loadAccount(dir) {
  try {
    const acc = JSON.parse(fs.readFileSync(accountFile(dir), 'utf8'));
    return { email: acc.email || '', device: acc.device || 'SM-T875N', replyToSelf: acc.replyToSelf !== false };
  } catch {
    return { email: '', device: 'SM-T875N', replyToSelf: true };
  }
}

function saveAccount(dir, acc) {
  fs.writeFileSync(accountFile(dir), JSON.stringify(acc, null, 2), { mode: 0o600 });
  try {
    fs.chmodSync(accountFile(dir), 0o600);
  } catch {}
}

function ask(query) {
  return new Promise((resolve) => {
    const rl = readline.createInterface({ input: process.stdin, output: process.stdout });
    rl.question(query, (answer) => {
      rl.close();
      resolve(answer);
    });
  });
}

// Password prompt that does not echo typed characters.
function askHidden(query) {
  return new Promise((resolve) => {
    const rl = readline.createInterface({ input: process.stdin, output: process.stdout, terminal: true });
    let muted = false;
    const original = typeof rl._writeToOutput === 'function'
      ? rl._writeToOutput.bind(rl)
      : (s) => process.stdout.write(s);
    rl._writeToOutput = (s) => {
      if (!muted) original(s);
    };
    rl.question(query, (answer) => {
      muted = false;
      process.stdout.write('\n');
      rl.close();
      resolve(answer);
    });
    muted = true;
  });
}

async function getPassword(flags, runtime) {
  if (flags.password) return flags.password;
  if (process.env.KAKAO_PASSWORD) return process.env.KAKAO_PASSWORD;
  if (runtime.password) return runtime.password;
  if (runtime.noPrompt) {
    throw new Error('비밀번호가 필요해요. 세션이 만료됐으면 loco login을 다시 실행해 주세요');
  }
  runtime.password = await askHidden('카카오 비밀번호: ');
  return runtime.password;
}

async function loginAccount(acc, dir) {
  const sessionFile = path.join(dir, '.kakao-session.json');
  const runtime = { password: null, noPrompt: false };

  return async function login(deviceUuid) {
    const password = await getPassword(flagsRef.current || {}, runtime);
    const result = await loginWithPassword(
      {
        email: acc.email,
        password,
        deviceUuid,
        deviceName: acc.device,
        deviceModel: acc.device,
        forced: !!flagsRef.current?.force,
      },
      {
        log,
        onPasscode: ({ passcode, remainingSeconds }) => {
          log('기기 인증번호 발급: ' + passcode + ' (' + remainingSeconds + '초)');
          log('카카오톡 앱 > 설정 > 기기 연결(또는 알림)에서 위 인증번호를 확인/승인하세요.');
        },
      },
    );
    const creds = {
      email: acc.email,
      userId: result.userId,
      accessToken: result.accessToken,
      refreshToken: result.refreshToken,
      deviceUuid,
    };
    saveSession(sessionFile, creds);
    log('로그인 성공 userId ' + result.userId);
    return creds;
  };

  async function creds() {
    const saved = loadSession(sessionFile);
    if (saved?.accessToken && saved.email === acc.email) return saved;
    return login(saved?.deviceUuid ?? generateDeviceUuid());
  }

  return { creds, login, runtime };
}

let flagsRef = { current: {} };

function printHelp() {
  console.log(`loco-pc ${VERSION} — 카카오톡 LOCO 스크립트 봇 (PC/Node.js)

사용법:
  loco login [--email <이메일>] [--device <모델>] [--force]
      카카오 계정으로 로그인하고 세션을 저장합니다.
      처음 보는 기기면 카카오톡 앱에서 확인할 기기 인증번호가 표시됩니다.

  loco run [--email <이메일>] [--device <모델>] [--safety-off] [--no-builtin]
           [--reply-to-self | --no-reply-to-self] [--password <비번>]
      봇을 실행합니다. 저장된 세션이 없으면 비밀번호를 물어봅니다.
      기본 로코 봇(내장 명령어: !ping !help !채팅순위 !일일채팅순위 !도배방지 !내풀
      !들낙 !레이드 !보룸켜기/유지/끄기 !홍보방지켜기 !홍보링크설정/목록/삭제)이
      함께 켜지며, --no-builtin 으로 끌 수 있습니다.
      실행 중에는 아래 REPL 명령을 쓸 수 있습니다:
        /help  /rooms  /send <chatId> <텍스트>  /status  /scripts  /commands  /reload  /quit

  loco check [--deep]
      카카오톡 서버에 현재 클라이언트 버전/핸드셰이크가 통하는지 확인합니다.
      --deep: GETCONF → CHECKIN → LOGINLIST 까지 실제로 연결해 봅니다.
      계정/비밀번호 없이 동작합니다.

  loco scripts [list]
  loco scripts enable|disable <이름.js>
  loco scripts add <이름.js> <파일경로>
  loco scripts show <이름.js>
  loco scripts rm <이름.js>

  loco whoami        저장된 계정/세션 상태
  loco logout        저장된 세션 삭제
  loco version

공통 옵션:
  --data <폴더>      데이터 폴더 (기본: ~/.loco 또는 LOCO_HOME)

환경변수:
  KAKAO_APP_VERSION  카카오톡 버전 덮어쓰기 (기본 26.11.1)
  LOCO_SAFETY=off    안전 모드 끄기
  LOCO_SAFETY_RPM, LOCO_SAFETY_HOURLY, LOCO_SAFETY_DAILY ... 안전 모드 수치 조정
  KAKAO_PASSWORD     비밀번호를 프롬프트 없이 전달`);
}

async function cmdLogin(flags) {
  const dir = dataDir(flags);
  ensureDataDir(dir);
  const acc = loadAccount(dir);
  if (flags.email) acc.email = flags.email;
  if (flags.device) acc.device = flags.device;
  if (!acc.email) acc.email = (await ask('카카오 이메일: ')).trim();
  if (!acc.email) throw new Error('이메일을 입력해 주세요');
  saveAccount(dir, acc);

  const sessionFile = path.join(dir, '.kakao-session.json');
  const saved = loadSession(sessionFile);
  const deviceUuid = saved?.email === acc.email && saved.deviceUuid ? saved.deviceUuid : generateDeviceUuid();
  const { login } = await loginAccount(acc, dir);
  await login(deviceUuid);
  log('세션 저장 완료: ' + sessionFile);
}

async function cmdRun(flags, positional) {
  flagsRef.current = flags;
  const dir = dataDir(flags);
  ensureDataDir(dir);
  const engine = new ScriptEngine(dir, log);
  try {
    engine.reloadAll();
  } catch (err) {
    log('ERROR 스크립트 로드 실패: ' + err.message);
  }

  const acc = loadAccount(dir);
  if (flags.email) acc.email = flags.email;
  if (flags.device) acc.device = flags.device;
  if (!acc.email) acc.email = (await ask('카카오 이메일: ')).trim();
  if (!acc.device) acc.device = 'SM-T875N';
  if (flags['reply-to-self']) acc.replyToSelf = true;
  if (flags['no-reply-to-self']) acc.replyToSelf = false;
  if (!acc.email) throw new Error('이메일을 입력해 주세요');
  saveAccount(dir, acc);

  const sessionFile = path.join(dir, '.kakao-session.json');
  const { creds, login, runtime } = await loginAccount(acc, dir);
  log('로그인 시도: ' + acc.email + ' / ' + acc.device);

  let tokens;
  try {
    tokens = await creds();
  } catch (err) {
    log('로그인 실패: ' + err.message);
    process.exitCode = 1;
    return;
  }

  let stopping = false;
  let current = null;
  let builtin = null;
  let backoff = 8000;
  let rateBackoff = 0;
  let rl;

  const stopBuiltin = () => {
    try {
      builtin?.stop();
    } catch {}
    builtin = null;
  };

  const stop = () => {
    if (stopping) return;
    stopping = true;
    engine.detach();
    stopBuiltin();
    try {
      current?.session?.close();
    } catch {}
    try {
      rl?.close();
    } catch {}
  };

  const sleepStop = async (ms) => {
    const end = Date.now() + ms;
    while (!stopping && Date.now() < end) await sleep(Math.min(250, end - Date.now()));
  };

  const nextBackoff = (ms) => Math.min(Math.round(ms * (1.15 + Math.random() * 0.5)), 300000);

  // From this point on stdin belongs to the REPL, so re-login cannot prompt for a password.
  runtime.noPrompt = true;
  process.on('SIGINT', stop);
  rl = readline.createInterface({ input: process.stdin, output: process.stdout, terminal: false });
  rl.on('line', async (line) => {
    const text = String(line).trim();
    if (!text) return;
    if (!text.startsWith('/')) {
      console.log('REPL: /help 를 입력하면 명령 목록을 볼 수 있어요');
      return;
    }
    const [cmd, ...rest] = text.slice(1).split(/\s+/);
    const argText = text.slice(1 + cmd.length).trim();
    switch (cmd) {
      case 'help':
        console.log('/rooms  /send <chatId> <텍스트>  /status  /scripts  /commands  /reload  /quit');
        break;
      case 'commands': {
        const list = listCommands();
        console.log('내장 명령어 (' + list.length + '개, 관리자 명령은 방장/부방장만):');
        for (const cmd of list) {
          console.log('!' + cmd.name + (cmd.aliases.length ? ' (별칭: ' + cmd.aliases.map((a) => '!' + a).join(', ') + ')' : '') + (cmd.admin ? '  [관리자]' : ''));
        }
        break;
      }
      case 'rooms': {
        const rooms = current?.session?.listRooms?.() ?? [];
        if (!rooms.length) console.log('채팅방 정보가 없어요 (연결 전이거나 방 목록을 못 받음)');
        for (const room of rooms.slice(0, 100)) {
          console.log(`${room.chatId}  ${room.name}${room.isOpenChat ? '  [오픈채팅]' : ''}`);
        }
        break;
      }
      case 'send': {
        const m = /^(\S+)\s+([\s\S]+)$/.exec(argText);
        if (!m) {
          console.log('사용법: /send <chatId> <텍스트>');
          break;
        }
        if (!current?.session) {
          console.log('아직 연결되지 않았어요');
          break;
        }
        current.session.sendText(m[1], m[2])
          .then((r) => console.log('전송됨: ' + JSON.stringify(r)))
          .catch((err) => console.log('전송 실패: ' + err.message));
        break;
      }
      case 'status': {
        const st = current?.session?.safetyStats?.();
        console.log('상태: ' + (current ? '연결됨' : '연결 안 됨') + ' / 안전모드: ' + (flags['safety-off'] ? '꺼짐' : '켜짐'));
        if (st) console.log('전송 통계: ' + JSON.stringify(st));
        break;
      }
      case 'scripts': {
        for (const s of engine.list()) {
          console.log(`${s.name}  ${s.enabled ? '켜짐' : '꺼짐'}  ${s.loaded ? (s.error ? '오류' : '로드됨') : '꺼짐'}`);
        }
        break;
      }
      case 'reload':
        engine.reloadAll();
        console.log('스크립트를 다시 불러왔어요');
        break;
      case 'quit':
      case 'exit':
      case 'stop':
        log('종료합니다');
        stop();
        break;
      default:
        console.log('알 수 없는 REPL 명령: /' + cmd + ' (/help)');
    }
  });
  rl.on('SIGINT', () => {
    log('종료합니다');
    stop();
  });

  while (!stopping) {
    const session = new LocoSession(tokens, {
      log: (line) => log(line),
      safety: { enabled: !flags['safety-off'] && process.env.LOCO_SAFETY !== 'off' },
    });
    const admin = new LocoAdmin(session, { log, selfId: String(tokens.userId) });
    current = { session, admin };
    const ended = new Promise((resolve) => {
      session.once('close', () => resolve('close'));
      session.once('kicked', () => resolve('kicked'));
    });
    session.on('message', (m) => {
      if (flags.quiet) return;
      log('[msg] ' + (m.nickname || String(m.authorId)) + ': ' + (m.text || '').slice(0, 200));
    });

    try {
      const info = await session.connect();
      log('카톡 연결됨 (채팅방 ' + info.chats + '개, 내 userId ' + tokens.userId + ')');
      backoff = 8000;
      rateBackoff = 0;
      engine.attach(session, admin, String(tokens.userId), { replyToSelf: acc.replyToSelf !== false });
      if (!flags['no-builtin']) {
        builtin = attachLocoBot(session, {
          admin,
          userId: String(tokens.userId),
          replyToSelf: acc.replyToSelf !== false,
          storeFile: path.join(dir, 'chats.json'),
          log,
        });
      }
      log(
        '메시지 대기 중 (자기 메시지 응답 ' + (acc.replyToSelf !== false ? '켜짐' : '꺼짐') +
          ', 기본 봇 ' + (builtin ? '켜짐 · 명령어 ' + listCommands().length + '개' : '꺼짐') +
          ', 스크립트 ' + (engine.list().filter((s) => s.enabled).map((s) => s.name).join(', ') || '없음') + ')',
      );

      const why = await ended;
      engine.detach();
      stopBuiltin();
      session.close();
      if (stopping) break;
      if (why === 'kicked') {
        log('다른 기기에서 로그인해서 끊겼어요');
        process.exitCode = 1;
        break;
      }
      log('연결이 끊어졌어요');
    } catch (err) {
      engine.detach();
      stopBuiltin();
      session.close();
      if (stopping) break;

      if (err instanceof LocoAuthError) {
        if (RATE_LIMIT_STATUSES.has(Number(err.status))) {
          rateBackoff = rateBackoff ? Math.min(rateBackoff * 2, 15 * 60000) : 60000;
          log('카카오 요청 제한 (status ' + err.status + ') → ' + Math.round(rateBackoff / 1000) + '초 대기 후 재시도');
          await sleepStop(rateBackoff);
          if (stopping) break;
          continue;
        }
        if (err.status === -950) {
          const saved = loadSession(sessionFile);
          if (saved?.refreshToken) {
            const refreshed = await refreshAccessToken({
              accessToken: tokens.accessToken,
              refreshToken: saved.refreshToken,
              deviceUuid: tokens.deviceUuid,
            });
            if (refreshed.ok) {
              tokens = { ...saved, accessToken: refreshed.accessToken, refreshToken: refreshed.refreshToken };
              saveSession(sessionFile, tokens);
              continue;
            }
          }
          try {
            tokens = await login(tokens.deviceUuid);
            continue;
          } catch (loginErr) {
            log('재로그인 실패: ' + loginErr.message);
            process.exitCode = 1;
            break;
          }
        }
        log('연결 중단: ' + err.message);
        process.exitCode = 1;
        break;
      }
      log('연결 실패: ' + err.message);
    }

    if (stopping) break;
    const wait = nextBackoff(backoff);
    log(Math.round(wait / 1000) + '초 후 재연결');
    await sleepStop(wait);
    backoff = Math.min(backoff * 2, 300000);
  }

  process.removeListener('SIGINT', stop);
  engine.detach();
  stopBuiltin();
  try {
    current?.session?.close();
  } catch {}
  try {
    rl.close();
  } catch {}
}

function cmdScripts(flags, positional) {
  const dir = dataDir(flags);
  ensureDataDir(dir);
  const engine = new ScriptEngine(dir, log);
  try {
    engine.reloadAll();
  } catch {}
  const [sub = 'list', name, third] = positional;

  if (sub === 'list') {
    const list = engine.list();
    if (!list.length) {
      console.log('스크립트가 없어요. 예제: loco scripts add hello.js hello.js');
      return;
    }
    for (const s of list) {
      console.log(`${s.name}\tenabled=${s.enabled}\tloaded=${s.loaded}${s.error ? '\terror=' + s.error : ''}`);
    }
    return;
  }
  if (!name) throw new Error('스크립트 이름이 필요해요');

  if (sub === 'enable') {
    engine.setMeta(name, { enabled: true });
    console.log(name + ' 켜짐');
  } else if (sub === 'disable') {
    engine.setMeta(name, { enabled: false });
    console.log(name + ' 꺼짐');
  } else if (sub === 'add') {
    if (!third) throw new Error('사용법: loco scripts add <이름.js> <파일경로>');
    engine.write(name, fs.readFileSync(path.resolve(third), 'utf8'));
    console.log(name + ' 추가됨');
  } else if (sub === 'show') {
    console.log(engine.read(name));
  } else if (sub === 'rm' || sub === 'remove') {
    engine.remove(name);
    console.log(name + ' 삭제됨');
  } else {
    throw new Error('알 수 없는 scripts 명령: ' + sub);
  }
}

function cmdWhoami(flags) {
  const dir = dataDir(flags);
  const acc = loadAccount(dir);
  const saved = loadSession(path.join(dir, '.kakao-session.json'));
  console.log('데이터 폴더: ' + dir);
  console.log('이메일: ' + (acc.email || '(없음)'));
  console.log('기기 모델: ' + acc.device);
  console.log('자기 메시지 응답: ' + (acc.replyToSelf ? '켜짐' : '꺼짐'));
  console.log('저장된 세션: ' + (saved?.accessToken ? '있음 (userId ' + saved.userId + ')' : '없음'));
}

function cmdLogout(flags) {
  const dir = dataDir(flags);
  const file = path.join(dir, '.kakao-session.json');
  fs.rmSync(file, { force: true });
  console.log('로그아웃 (세션 삭제)');
}

export async function main(argv = process.argv.slice(2)) {
  let parsed;
  try {
    parsed = parseArgs(argv);
  } catch (err) {
    console.error(err.message);
    process.exitCode = 1;
    return;
  }
  const { flags, positional } = parsed;
  flagsRef.current = flags;
  const command = positional.shift() || 'help';

  try {
    if (flags.version || command === 'version' || command === '--version') {
      console.log('loco-pc ' + VERSION);
      return;
    }
    if (flags.help && command === 'help') {
      printHelp();
      return;
    }
    switch (command) {
      case 'help':
      case '--help':
        printHelp();
        break;
      case 'login':
        await cmdLogin(flags);
        break;
      case 'run':
      case 'start':
        await cmdRun(flags, positional);
        break;
      case 'scripts':
        cmdScripts(flags, positional);
        break;
      case 'whoami':
      case 'status':
        cmdWhoami(flags);
        break;
      case 'logout':
        cmdLogout(flags);
        break;
      case 'check': {
        const result = await checkKakao({ deep: !!flags.deep, log: console.log });
        if (!result.ok) process.exitCode = 1;
        break;
      }
      default:
        console.error('알 수 없는 명령: ' + command);
        printHelp();
        process.exitCode = 1;
    }
  } catch (err) {
    console.error('ERROR: ' + (err?.message || err));
    process.exitCode = 1;
  }
}
