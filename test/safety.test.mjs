import test from 'node:test';
import assert from 'node:assert/strict';
import { SendScheduler, RATE_LIMIT_STATUSES } from '../src/safety.js';

const fastOptions = {
  enabled: true,
  chatGapMinMs: 120,
  chatGapMaxMs: 180,
  typingBaseMs: 30,
  typingPerCharMs: 1,
  typingMaxMs: 60,
  typingJitter: 0.1,
  quietMultiplier: 1,
  globalPerMin: 600,
  globalBurst: 5,
  hourlyCap: 3,
  dailyCap: 100,
  duplicateWindowMs: 500,
  breatheEvery: 100,
  cooldownBaseMs: 150,
  cooldownMaxMs: 400,
};

test('duplicate message to same room is suppressed', async () => {
  const s = new SendScheduler({ options: fastOptions });
  const send = (chatId, text) => s.enqueue(chatId, text, async () => ({ status: 9 }));
  await send('1', 'pong');
  const dup = await send('1', 'pong');
  assert.equal(dup.suppressed, true);
  const otherRoom = await send('2', 'pong');
  assert.equal(otherRoom.status, 9);
});

test('hourly cap rejects further sends', async () => {
  const s = new SendScheduler({ options: { ...fastOptions, hourlyCap: 2 } });
  const send = (text) => s.enqueue('1', text, async () => ({ status: 9 }));
  await send('a');
  await send('b');
  await assert.rejects(send('c'), /시간당 2건/);
});

test('rate-limit status triggers cooldown before next send', async () => {
  const s = new SendScheduler({ options: { ...fastOptions, hourlyCap: 100 } });
  await assert.rejects(
    s.enqueue('1', 'a', async () => {
      const err = new Error('WRITE failed with status -30');
      err.status = -30;
      throw err;
    }),
    /status -30/,
  );
  assert.ok(s.cooldownRemainingMs > 0);

  const started = Date.now();
  await s.enqueue('1', 'b', async () => ({ status: 9 }));
  assert.ok(Date.now() - started >= 100);
  assert.ok(RATE_LIMIT_STATUSES.has(-30));
  assert.ok(RATE_LIMIT_STATUSES.has(-32));
  assert.ok(!RATE_LIMIT_STATUSES.has(-950));
});

test('safety can be disabled', async () => {
  const s = new SendScheduler({ options: { ...fastOptions, enabled: false, hourlyCap: 1 } });
  const send = (text) => s.enqueue('1', text, async () => ({ status: 9 }));
  await send('a');
  await send('a');
  await send('b');
});
