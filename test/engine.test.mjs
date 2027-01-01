import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { ScriptEngine } from '../src/engine.js';

const ROOT = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');

test('examples compile in the script sandbox', () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'loco-pc-test-'));
  const engine = new ScriptEngine(tmp, () => {});
  for (const name of ['ping.js', 'admin.js', 'legacy.js']) {
    fs.copyFileSync(path.join(ROOT, 'examples', name), path.join(engine.dir, name));
  }
  const result = engine.reloadAll();
  assert.equal(result.length, 3);
  for (const script of result) {
    assert.equal(script.error, null, script.name + ': ' + script.error);
    assert.equal(script.loaded, true);
  }
  fs.rmSync(tmp, { recursive: true, force: true });
});
