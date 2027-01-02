import test from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');
const BIN = path.join(ROOT, 'bin', 'loco.js');

function runCli(args, env = {}) {
  return spawnSync(process.execPath, [BIN, ...args], {
    cwd: ROOT,
    encoding: 'utf8',
    timeout: 60000,
    env: { ...process.env, NO_PROXY: '*', ...env },
  });
}

test('loco login reaches the network login flow instead of crashing on "login is not a function"', () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'loco-cli-test-'));
  try {
    // Unroutable base URL: login must fail at the HTTP request, not in the CLI wiring.
    const res = runCli(
      ['login', '--email', 'someone@example.com', '--password', 'not-a-real-password', '--data', tmp],
      { KAKAO_LOGIN_BASE_URL: 'http://127.0.0.1:9' },
    );
    const output = (res.stdout || '') + (res.stderr || '');
    assert.doesNotMatch(output, /login is not a function/);
    assert.doesNotMatch(output, /creds is not a function/);
    // The failure must come from the unreachable login endpoint, not from CLI wiring.
    assert.match(output, /login\.json|network error|로그인/);
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

test('loco whoami / version / help run cleanly with an isolated data dir', () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'loco-cli-test-'));
  try {
    const version = runCli(['version']);
    assert.match(version.stdout, /^loco-pc \d+\.\d+\.\d+/);
    const whoami = runCli(['whoami', '--data', tmp]);
    assert.match(whoami.stdout, /데이터 폴더:/);
    assert.match(whoami.stdout, /저장된 세션: 없음/);
    const help = runCli(['help']);
    assert.match(help.stdout, /loco check \[--deep\]/);
    assert.match(help.stdout, /--no-builtin/);
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});
