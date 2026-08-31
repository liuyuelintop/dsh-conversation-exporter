/** Deterministic tests for the Host-bound Web-view capability. */

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { Context, Service } from '@deepseek-ai/cordis';
import { parseSessionLog } from '../src/lib/sessionlog.js';
import {
  ConversationExporterService,
  apply,
  inject,
  name,
} from '../src/plugin.js';
import { TYPERT } from '../typert.js';
import { fixture, golden } from './helpers.js';

function sessionFrom(name) {
  const { header, events } = parseSessionLog(fixture(name));
  return { id: String(header.id), header, events };
}

function scoped(sessionId, sessions, warnings = []) {
  return {
    viewSessionId: sessionId,
    sessionQuery: {
      observeSession: async (id, options) => {
        assert.deepEqual(options, { projectionMode: 'none' });
        const session = sessions.get(id);
        if (session === undefined) throw new Error('session unavailable');
        return { header: session.header, events: session.events };
      },
    },
    logger: { warn: (error) => warnings.push(error) },
  };
}

function invoke(method, ctx, ...args) {
  return ConversationExporterService.prototype[method].call({ ctx }, ...args);
}

class TestSessionQueryService extends Service {
  constructor(ctx) {
    super(ctx, 'sessionQuery');
  }

  async observeSession() {
    throw new Error('not used');
  }
}

test('host plugin registers one visible Typert Remote service', async () => {
  const root = new Context();
  await root.plugin(TestSessionQueryService);
  await root.plugin({ name, inject, apply });
  assert.ok(root.conversationExporter instanceof ConversationExporterService);
  assert.equal(root.conversationExporter.typertRemote.namespace, 'conversationExporter');
  await root.fiber.dispose();
});

test('host capability is Web-view scoped and exposes no caller-selected identity', () => {
  assert.equal(name, 'conversation-exporter');
  assert.deepEqual(inject, ['sessionQuery']);
  assert.deepEqual(TYPERT.invocations.map((value) => value.method), ['export', 'turns']);
  assert.ok(TYPERT.invocations.every((value) => value.invocation.kind === 'view'));
  assert.ok(TYPERT.invocations.every((value) =>
    value.parameters.every((parameter) => !['sessionId', 'agentId', 'viewId'].includes(parameter.wire))));
  const requestSchema = TYPERT.invocations[0].parameters[0].codec.schema;
  assert.equal(requestSchema.safeParse({ sessionId: 'another-session' }).success, false);
  assert.equal(requestSchema.safeParse({ selection: { bits: 'A'.repeat(5000), count: 1 } }).success, false);
});

test('full export and turn previews use the exact Host-bound view Session', async () => {
  const session = sessionFrom('a-normal-chat.jsonl');
  const exported = await invoke('export', scoped(session.id, new Map([[session.id, session]])), {});
  assert.equal(exported.ok, true);
  assert.equal(exported.value.markdown, golden('a-normal-chat.md'));
  assert.ok(!Object.hasOwn(exported.value, 'sessionId'));

  const previews = await invoke('turns', scoped(session.id, new Map([[session.id, session]])));
  assert.equal(previews.ok, true);
  assert.equal(previews.value.turns.length, 2);
  assert.ok(!JSON.stringify(previews).includes(session.id));
});

test('two scoped views export their own display without cross-session interference', async () => {
  const first = sessionFrom('a-normal-chat.jsonl');
  const second = sessionFrom('i-readable-title.jsonl');
  const sessions = new Map([[first.id, first], [second.id, second]]);
  const firstResult = await invoke('export', scoped(first.id, sessions), {});
  const secondResult = await invoke('export', scoped(second.id, sessions), {});

  assert.equal(firstResult.ok, true);
  assert.equal(firstResult.value.markdown, golden('a-normal-chat.md'));
  assert.equal(secondResult.ok, true);
  assert.equal(secondResult.value.markdown, golden('i-readable-title.md'));
});

test('a stale or missing view binding returns no conversation content or operational detail', async () => {
  const stale = sessionFrom('a-normal-chat.jsonl');
  const warnings = [];

  for (const method of ['export', 'turns']) {
    const result = await invoke(
      method,
      scoped(stale.id, new Map(), warnings),
      ...(method === 'export' ? [{}] : []),
    );
    assert.deepEqual(result, { ok: false, error: { code: 'unavailable' } });
    assert.ok(!JSON.stringify(result).includes('Human'));
    assert.ok(!JSON.stringify(result).includes(stale.id));
  }
  assert.equal(warnings.length, 2);
});

test('selection failures disclose only stable safe codes', async () => {
  const session = sessionFrom('a-normal-chat.jsonl');
  const ctx = scoped(session.id, new Map([[session.id, session]]));
  const empty = await invoke('export', ctx, { selection: { include: [], count: 2 } });
  const stale = await invoke('export', ctx, { selection: { include: [0], count: 1 } });
  const invalid = await invoke('export', ctx, { selection: { include: [99], count: 2 } });

  assert.deepEqual(empty, { ok: false, error: { code: 'selection-empty' } });
  assert.deepEqual(stale, { ok: false, error: { code: 'selection-stale' } });
  assert.deepEqual(invalid, { ok: false, error: { code: 'selection-invalid' } });
});
