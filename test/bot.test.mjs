import test from 'node:test';
import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { attachLocoBot, listCommands } from '../src/bot.js';
import { ChatStore, kstDayKey } from '../src/store.js';
import { SpamGuard } from '../src/spam.js';
import { parseCommand, disallowedLinks } from '../src/util.js';

class FakeSession extends EventEmitter {
  constructor() {
    super();
    this.sent = [];
  }
  async sendText(chatId, text) {
    this.sent.push({ chatId: String(chatId), text });
    return { status: 0 };
  }
  push(raw) {
    this.emit('message', {
      chatId: BigInt(raw.chatId ?? '100'),
      logId: BigInt(raw.logId ?? 1),
      authorId: BigInt(raw.authorId ?? '2'),
      text: raw.text ?? '',
      type: raw.type ?? 1,
      nickname: raw.nickname ?? 'tester',
      attachment: raw.attachment ?? null,
      linkId: raw.linkId ?? null,
      receivedAt: Date.now(),
    });
  }
}

class FakeAdmin {
  constructor() {
    this.calls = [];
    this.admins = new Set(['2']);
  }
  rememberLinkId() {}
  invalidate() {}
  async isAdmin(chatId, userId) {
    return this.admins.has(String(userId));
  }
  async kick(chatId, userId) {
    this.calls.push(['kick', String(chatId), String(userId)]);
    return { ok: true, uid: String(userId) };
  }
  async unban(chatId, userId) {
    this.calls.push(['unban', String(chatId), String(userId)]);
    return { ok: true, uid: String(userId) };
  }
  async kickUnban(chatId, userId) {
    this.calls.push(['kickUnban', String(chatId), String(userId)]);
    return { ok: true, uid: String(userId) };
  }
  async kickAbsent(chatId, userId) {
    this.calls.push(['kickAbsent', String(chatId), String(userId)]);
    return { ok: true, uid: String(userId) };
  }
  async hideMessage(chatId, logId) {
    this.calls.push(['hide', String(chatId), String(logId)]);
    return { ok: true };
  }
  async startVoiceRoom(chatId, title) {
    this.calls.push(['startVoiceRoom', String(chatId), title]);
    return { ok: true, liveId: '777', title };
  }
  async attachVoiceRoom(chatId, liveId, opts) {
    this.calls.push(['attachVoiceRoom', String(chatId), String(liveId), opts?.title]);
    return { ok: true, liveId: String(liveId) };
  }
  async stopVoiceRoom(chatId, opts) {
    this.calls.push(['stopVoiceRoom', String(chatId), String(opts?.liveId)]);
    return { ok: true, method: 'VREND' };
  }
  async sendVoiceHeartbeat() {
    return { ok: true, status: 0 };
  }
}

const tick = (ms = 10) => new Promise((resolve) => setTimeout(resolve, ms));

function setup(overrides = {}) {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'loco-bot-test-'));
  const session = new FakeSession();
  const admin = new FakeAdmin();
  const bot = attachLocoBot(session, {
    admin,
    userId: '1',
    storeFile: path.join(tmp, 'chats.json'),
    log: () => {},
    cooldownMs: 0,
    ...overrides,
  });
  return { tmp, session, admin, bot, cleanup: () => { bot.stop(); fs.rmSync(tmp, { recursive: true, force: true }); } };
}

test('parseCommand splits name, args and rest', () => {
  assert.deepEqual(parseCommand('  !내풀 @홍길동 '), { name: '내풀', args: ['@홍길동'], rest: '@홍길동' });
  assert.deepEqual(parseCommand('!도배방지 7'), { name: '도배방지', args: ['7'], rest: '7' });
  assert.equal(parseCommand('hello'), null);
  assert.equal(parseCommand('!'), null);
  assert.equal(parseCommand(null), null);
});

test('built-in registry contains the base LOCO commands', () => {
  const names = listCommands().map((c) => c.name);
  for (const expected of ['ping', 'room', 'help', '채팅순위', '일일채팅순위', '도배방지', '내풀', '들낙', '레이드', '보룸켜기', '보룸유지', '보룸끄기', '홍보방지켜기', '홍보링크설정', '홍보링크목록', '홍보링크삭제']) {
    assert.ok(names.includes(expected), 'missing command ' + expected);
  }
});

test('!ping and !help reply through session.sendText', async () => {
  const { session, cleanup } = setup();
  session.push({ text: '!ping' });
  await tick();
  session.push({ text: '!도움말' });
  await tick(30);
  assert.match(session.sent[0].text, /^Pong! \d+ms$/);
  assert.match(session.sent[1].text, /LOCO 봇 명령어 목록/);
  cleanup();
});

test('!room replies with the current chat ID (and room name when known)', async () => {
  const { session, cleanup } = setup();
  session.rooms = new Map([['100', { chatId: '100', name: '테스트 방', isOpenChat: true }]]);
  session.push({ chatId: '100', authorId: '99', text: '!room' });
  await tick();
  assert.equal(session.sent.at(-1).text, '채팅방 ID: 100\n방 이름: 테스트 방');
  session.push({ chatId: '100', authorId: '99', text: '!방아이디' });
  await tick();
  assert.equal(session.sent.at(-1).text, '채팅방 ID: 100\n방 이름: 테스트 방');
  cleanup();
});

test('admin-only commands are rejected for non-admins and allowed for admins', async () => {
  const { session, admin, cleanup } = setup();
  session.push({ authorId: '99', text: '!도배방지 3' });
  await tick();
  assert.equal(session.sent.at(-1).text, '방장·부방장만 쓸 수 있는 명령어예요.');
  assert.equal(admin.calls.length, 0);

  await tick(1600); // command cooldown per room
  session.push({ authorId: '2', text: '!도배방지 3' });
  await tick();
  assert.match(session.sent.at(-1).text, /도배방지 ON · 같은 메시지 3회/);
  cleanup();
});

test('spam guard kicks a user who repeats the same message N times in 10s', async () => {
  const { session, admin, cleanup } = setup();
  await tick(1600);
  session.push({ authorId: '2', text: '!도배방지 3' });
  await tick();
  for (let i = 0; i < 3; i++) {
    session.push({ authorId: '50', text: '같은말' });
    await tick(5);
  }
  await tick(20);
  assert.deepEqual(admin.calls.find((c) => c[0] === 'kick'), ['kick', '100', '50']);
  assert.match(session.sent.at(-1).text, /도배 감지 \(3회\/10초\)/);
  cleanup();
});

test('promo guard hides messages with links outside the allow list', async () => {
  const { session, admin, cleanup } = setup();
  await tick(1600);
  session.push({ authorId: '2', text: '!홍보링크설정 naver.com' });
  await tick();
  session.push({ authorId: '2', text: '!홍보방지켜기' });
  await tick();
  assert.equal(admin.calls.filter((c) => c[0] === 'hide').length, 0);
  assert.ok(disallowedLinks('check https://naver.com/x', ['naver.com']).length === 0);
  assert.ok(disallowedLinks('check https://spam.example.net', ['naver.com']).length === 1);

  session.push({ authorId: '50', logId: 42, text: '광고 https://spam.example.net' });
  await tick(20);
  const hide = admin.calls.find((c) => c[0] === 'hide');
  assert.deepEqual(hide, ['hide', '100', '42']);

  session.push({ authorId: '50', logId: 43, text: '허용 https://naver.com/notice' });
  await tick(20);
  assert.equal(admin.calls.filter((c) => c[0] === 'hide').length, 1);
  cleanup();
});

test('chat ranking counts others, excludes bot itself and separates daily counts', async () => {
  const { session, cleanup } = setup();
  session.push({ authorId: '1', nickname: '봇', text: '봇 자신' });
  session.push({ authorId: '10', nickname: '철수', text: '안녕' });
  session.push({ authorId: '10', nickname: '철수', text: '또' });
  session.push({ authorId: '20', nickname: '영희', text: '하이' });
  await tick(20);
  session.push({ authorId: '2', nickname: '명령자', text: '!채팅순위' });
  await tick();
  const rank = session.sent.at(-1).text;
  assert.match(rank, /1\. 철수 — 2회/);
  assert.match(rank, /영희 — 1회/);
  assert.doesNotMatch(rank, /봇 — /);
  assert.equal(kstDayKey(Date.UTC(2026, 0, 1, 15, 0, 0)), '2026-01-02'); // 00:00 KST
  cleanup();
});

test('raid kicks/unbans joining members and !들낙 bans the last leaver', async () => {
  const { session, admin, cleanup } = setup();
  await tick(1600);
  session.push({ authorId: '2', text: '!레이드' });
  await tick();
  session.emit('member_joined', { chatId: 100n, userId: 77n });
  await tick();
  assert.deepEqual(admin.calls.find((c) => c[0] === 'kickUnban'), ['kickUnban', '100', '77']);

  session.emit('member_left', { chatId: 100n, userId: 88n, nick: '나간사람' });
  session.push({ authorId: '2', text: '!들낙' });
  await tick();
  assert.deepEqual(admin.calls.find((c) => c[0] === 'kickAbsent'), ['kickAbsent', '100', '88']);
  assert.match(session.sent.at(-1).text, /나간사람 님을 내보냈어요/);
  cleanup();
});

test('voice room commands create, attach and stop a room', async () => {
  const { session, admin, cleanup } = setup();
  await tick(1600);
  session.push({ authorId: '2', text: '!보룸켜기 내 방' });
  await tick();
  assert.match(session.sent.at(-1).text, /LiveID: 777/);
  await tick(1600);
  session.push({ authorId: '2', text: '!보룸끄기' });
  await tick();
  assert.deepEqual(admin.calls.find((c) => c[0] === 'stopVoiceRoom'), ['stopVoiceRoom', '100', '777']);
  await tick(1600);
  session.push({ authorId: '2', text: '!보룸유지 999 새 제목' });
  await tick();
  assert.deepEqual(admin.calls.find((c) => c[0] === 'attachVoiceRoom'), ['attachVoiceRoom', '100', '999', '새 제목']);
  cleanup();
});

test('store persists guards and rankings to disk', () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'loco-store-test-'));
  const file = path.join(tmp, 'chats.json');
  const store = new ChatStore(file, { debounceMs: 5 });
  store.update('100', (e) => { e.promoLinks.push('naver.com'); e.spamGuard = { on: true, threshold: 4 }; });
  store.recordChat('100', '10', { nick: '철수' });
  store.flush();
  const again = new ChatStore(file);
  assert.deepEqual(again.get('100').promoLinks, ['naver.com']);
  assert.deepEqual(again.get('100').spamGuard, { on: true, threshold: 4 });
  assert.equal(again.ranking('100')[0].nick, '철수');
  assert.equal(again.ranking('100')[0].count, 1);
  fs.rmSync(tmp, { recursive: true, force: true });
});

test('SpamGuard prunes hits outside the window', () => {
  let now = 1000;
  const spam = new SpamGuard({ windowMs: 10000, now: () => now });
  assert.equal(spam.record('c', 'u', 'x', 2).shouldKick, false);
  now += 11000;
  assert.equal(spam.record('c', 'u', 'x', 2).shouldKick, false);
  assert.equal(spam.record('c', 'u', 'x', 2).shouldKick, true);
});
