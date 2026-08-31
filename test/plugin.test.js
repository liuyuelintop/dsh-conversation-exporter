/** Deterministic tests for the Agent-scoped Host capability. */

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

function agentFrom(name) {
  const { header, events } = parseSessionLog(fixture(name));
  return {
    id: String(header.id),
    session: { id: String(header.id), header, events },
  };
}

function scoped(agent, registered = agent, warnings = []) {
  return {
    agent,
    agents: { get: (id) => id === registered?.id ? registered : undefined },
    logger: { warn: (error) => warnings.push(error) },
  };
}

function invoke(method, ctx, ...args) {
  return ConversationExporterService.prototype[method].call({ ctx }, ...args);
}

class TestAgentsService extends Service {
  constructor(ctx) {
    super(ctx, 'agents');
  }

  get() {
    return undefined;
  }
}

test('host plugin registers one visible Typert Remote service', async () => {
  const root = new Context();
  await root.plugin(TestAgentsService);
  await root.plugin({ name, inject, apply });
  assert.ok(root.conversationExporter instanceof ConversationExporterService);
  assert.equal(root.conversationExporter.typertRemote.namespace, 'conversationExporter');
  await root.fiber.dispose();
});

test('host capability is Agent-scoped and exposes only Context Remote descriptors', () => {
  assert.equal(name, 'conversation-exporter');
  assert.deepEqual(inject, ['agents']);
  assert.deepEqual(TYPERT.invocations.map((value) => value.method), ['export', 'turns']);
  assert.ok(TYPERT.invocations.every((value) => value.invocation.kind === 'context'));
  assert.ok(TYPERT.invocations.every((value) => value.invocation.context === 'agent'));
  assert.ok(TYPERT.invocations.every((value) =>
    value.parameters.every((parameter) => parameter.name !== 'sessionId' && parameter.wire !== 'sessionId')));
  const requestSchema = TYPERT.invocations[0].parameters[0].codec.schema;
  assert.equal(requestSchema.safeParse({ selection: { bits: 'A'.repeat(5000), count: 1 } }).success, false);
});

test('full export and turn previews use the exact live Agent Session', async () => {
  const agent = agentFrom('a-normal-chat.jsonl');
  const exported = await invoke('export', scoped(agent), {});
  assert.equal(exported.ok, true);
  assert.equal(exported.value.markdown, golden('a-normal-chat.md'));
  assert.ok(!Object.hasOwn(exported.value, 'sessionId'));

  const previews = await invoke('turns', scoped(agent));
  assert.equal(previews.ok, true);
  assert.equal(previews.value.turns.length, 2);
  assert.ok(!JSON.stringify(previews).includes(agent.id));
});

test('two scoped views export their own display without cross-session interference', async () => {
  const first = agentFrom('a-normal-chat.jsonl');
  const second = agentFrom('i-readable-title.jsonl');
  const firstResult = await invoke('export', scoped(first), { sessionId: second.id });
  const secondResult = await invoke('export', scoped(second), { sessionId: first.id });

  assert.equal(firstResult.ok, true);
  assert.equal(firstResult.value.markdown, golden('a-normal-chat.md'));
  assert.equal(secondResult.ok, true);
  assert.equal(secondResult.value.markdown, golden('i-readable-title.md'));
});

test('a stale Agent identity returns no conversation content or operational detail', async () => {
  const stale = agentFrom('a-normal-chat.jsonl');
  const replacement = { ...agentFrom('i-readable-title.jsonl'), id: stale.id };
  const warnings = [];

  for (const method of ['export', 'turns']) {
    const result = await invoke(method, scoped(stale, replacement, warnings), ...(method === 'export' ? [{}] : []));
    assert.deepEqual(result, { ok: false, error: { code: 'unavailable' } });
    assert.ok(!JSON.stringify(result).includes('Human'));
    assert.ok(!JSON.stringify(result).includes(stale.id));
  }
  assert.equal(warnings.length, 2);
});

test('selection failures disclose only stable safe codes', async () => {
  const agent = agentFrom('a-normal-chat.jsonl');
  const empty = await invoke('export', scoped(agent), { selection: { include: [], count: 2 } });
  const stale = await invoke('export', scoped(agent), { selection: { include: [0], count: 1 } });
  const invalid = await invoke('export', scoped(agent), { selection: { include: [99], count: 2 } });

  assert.deepEqual(empty, { ok: false, error: { code: 'selection-empty' } });
  assert.deepEqual(stale, { ok: false, error: { code: 'selection-stale' } });
  assert.deepEqual(invalid, { ok: false, error: { code: 'selection-invalid' } });
});
