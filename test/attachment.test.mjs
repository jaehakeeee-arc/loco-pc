import test from 'node:test';
import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { LocoSession } from '../src/session.js';
import { ScriptEngine } from '../src/engine.js';
import { buildCardAttachment } from '../src/util.js';
import { SendScheduler } from '../src/safety.js';

const ROOT = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');

test('buildCardAttachment builds a textCard template with link buttons', () => {
  const attach = buildCardAttachment({ text: '아래 버튼을 눌러보세요', buttonTitle: '이거 눌러봐요', url: 'https://example.com' });
  const card = attach.template.outputs[0].textCard;
  assert.equal(card.title, '아래 버튼을 눌러보세요');
  assert.equal(card.buttons.length, 1);
  assert.equal(card.buttons[0].action, 'webLink');
  assert.equal(card.buttons[0].label, '이거 눌러봐요');
  assert.equal(card.buttons[0].webLinkUrl, 'https://example.com');

  const multi = buildCardAttachment({
    title: '제목',
    description: '설명',
    buttons: [{ label: '네이버', url: 'https://naver.com' }, { link: { web: 'https://daum.net' }, title: '다음' }],
  });
  assert.equal(multi.template.outputs[0].textCard.buttons.length, 2);
  assert.equal(multi.template.outputs[0].textCard.buttons[0].webLinkUrl, 'https://naver.com');
  assert.equal(multi.template.outputs[0].textCard.buttons[1].title, '다음');
});

test('LocoSession.sendAttachment sends WRITE with extra JSON and keeps msg caption', async () => {
  const calls = [];
  const session = new LocoSession({ userId: 1n }, { safety: { enabled: false } });
  session.conn = {
    request: async (method, body) => {
      calls.push({ method, body });
      return { body: { status: 0 } };
    },
  };
  await session.sendText('100', 'plain');
  const attach = buildCardAttachment({ text: '캡션', buttonTitle: '눌러', url: 'https://example.com/x' });
  await session.sendAttachment('100', attach, '캡션');

  assert.equal(calls.length, 2);
  assert.equal(calls[0].method, 'WRITE');
  assert.equal(calls[0].body.extra, undefined);
  assert.equal(calls[0].body.msg, 'plain');
  assert.equal(calls[1].method, 'WRITE');
  assert.equal(calls[1].body.type, 1);
  assert.equal(calls[1].body.msg, '캡션');
  assert.equal(typeof calls[1].body.extra, 'string');
  assert.deepEqual(JSON.parse(calls[1].body.extra), attach);
});

test('SendScheduler dedupKey suppresses identical attachments but not different ones', async () => {
  let sends = 0;
  const s = new SendScheduler({ options: { enabled: true, duplicateWindowMs: 15000 } });
  const send = (key) => s.enqueue('1', 'caption', async () => ({ status: ++sends }), { dedupKey: key });
  await send('extra:A');
  const dup = await send('extra:A');
  assert.equal(dup.suppressed, true);
  const other = await send('extra:B');
  assert.equal(other.suppressed, undefined);
  assert.equal(sends, 2);
});

test('examples compile in the script sandbox', () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'loco-pc-test-'));
  const engine = new ScriptEngine(tmp, () => {});
  for (const name of ['ping.js', 'admin.js', 'legacy.js', 'button.js', 'dump.js']) {
    fs.copyFileSync(path.join(ROOT, 'examples', name), path.join(engine.dir, name));
  }
  const result = engine.reloadAll();
  assert.equal(result.length, 5);
  for (const script of result) {
    assert.equal(script.error, null, script.name + ': ' + script.error);
    assert.equal(script.loaded, true);
  }
  fs.rmSync(tmp, { recursive: true, force: true });
});

test('button.js sends a clickable link for !버튼 and a card attachment for !카드', async () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'loco-pc-test-'));
  const engine = new ScriptEngine(tmp, () => {});
  engine.write('button.js', fs.readFileSync(path.join(ROOT, 'examples', 'button.js'), 'utf8'));
  const session = new EventEmitter();
  session.sent = [];
  session.sendText = async (chatId, text) => { session.sent.push({ kind: 'text', chatId: String(chatId), text }); return { status: 0 }; };
  session.sendAttachment = async (chatId, attachment, text) => {
    session.sent.push({ kind: 'attachment', chatId: String(chatId), attachment, text });
    return { status: 0 };
  };
  const admin = {
    rememberLinkId() {}, invalidate() {},
    async isAdmin() { return true; },
    async hideMessage() { return { ok: true }; },
  };
  engine.attach(session, admin, '1');
  const emit = (text) => session.emit('message', {
    chatId: 100n, logId: 1n, authorId: 2n, text,
    type: 1, nickname: 'tester', attachment: null, linkId: null, receivedAt: Date.now(),
  });
  emit('!버튼 이거 눌러봐요 https://example.com/page');
  emit('!카드 이거 눌러봐요 https://example.com/page');
  await new Promise((r) => setTimeout(r, 30));

  const textSent = session.sent.find((s) => s.kind === 'text');
  assert.ok(textSent, 'expected a text message with the link');
  assert.equal(textSent.chatId, '100');
  assert.equal(textSent.text, '이거 눌러봐요\nhttps://example.com/page');

  const attachSent = session.sent.find((s) => s.kind === 'attachment');
  assert.ok(attachSent, 'expected an attachment message');
  assert.equal(attachSent.chatId, '100');
  assert.equal(attachSent.text, '아래 버튼을 눌러보세요');
  const card = attachSent.attachment.template.outputs[0].textCard;
  assert.equal(card.buttons[0].label, '이거 눌러봐요');
  assert.equal(card.buttons[0].webLinkUrl, 'https://example.com/page');
  engine.detach();
  fs.rmSync(tmp, { recursive: true, force: true });
});
