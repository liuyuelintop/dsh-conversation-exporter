/** Deterministic tests for the DSH production extraction boundary. */

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { parseSessionLog } from '../src/lib/sessionlog.js';
import { exportSessionSnapshot } from '../src/lib/production.js';
import { fixture, golden } from './helpers.js';
import { markdownFilename } from '../src/lib/filename.js';

function snapshot(name) {
  const { header, events } = parseSessionLog(fixture(name));
  return { session: header, events };
}

test('production snapshot preserves accepted normal, image-only, and incomplete behavior', () => {
  for (const [fixtureName, goldenName] of [
    ['a-normal-chat.jsonl', 'a-normal-chat.md'],
    ['h-image-only.jsonl', 'h-image-only.md'],
    ['f-interrupted.jsonl', 'f-interrupted.md'],
  ]) {
    const value = snapshot(fixtureName);
    const exported = exportSessionSnapshot(value.session.id, value);
    assert.equal(exported.markdown, golden(goldenName));
    assert.equal(exported.filename, markdownFilename(value.session.id));
    assert.equal(exported.sessionId, value.session.id);
    assert.equal(exported.title, null);
    assert.ok(Array.isArray(exported.entries));
  }
});

test('production snapshot uses the final provider title for document and filename', () => {
  const value = snapshot('i-readable-title.jsonl');
  const exported = exportSessionSnapshot(value.session.id, value);
  assert.equal(exported.title, 'Project Architecture Guide');
  assert.equal(exported.filename, 'Project-Architecture-Guide--2002da4d.md');
  assert.equal(exported.markdown, golden('i-readable-title.md'));
});

test('production snapshot refuses a mismatched or malformed agent Session', () => {
  const value = snapshot('a-normal-chat.jsonl');
  assert.throws(() => exportSessionSnapshot('another-session', value), /different session/);
  assert.throws(() => exportSessionSnapshot(value.session.id, { session: value.session }), /no event array/);
  assert.throws(() => exportSessionSnapshot(value.session.id, null), /no snapshot object/);
});
