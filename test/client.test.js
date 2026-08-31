/** Deterministic tests of the shipped, session-scoped DSH client artifact. */

import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import vm from 'node:vm';
import { test } from 'node:test';
import assert from 'node:assert/strict';

const here = dirname(fileURLToPath(import.meta.url));
const clientSource = readFileSync(join(here, '..', 'lib', 'client.js'), 'utf8');

function okExport(markdown = '# Exported\n', filename = 'Exported--12345678.md') {
  return { ok: true, value: { ok: true, value: { markdown, filename } } };
}

async function loadClient(responders = {}) {
  let definition;
  let registration;
  let mounted;
  const styles = [];
  const anchors = [];
  const calls = [];
  const stateWrites = [];
  const hookValues = [];
  let hook = 0;
  let objectUrlBlob;
  const revoked = [];

  class TestURL extends URL {}
  TestURL.createObjectURL = (blob) => {
    objectUrlBlob = blob;
    return 'blob:test-export';
  };
  TestURL.revokeObjectURL = (url) => revoked.push(url);

  const document = {
    querySelector: () => null,
    createElement: (name) => {
      if (name === 'style') return { dataset: {}, textContent: '' };
      const anchor = {
        name,
        clickCalled: false,
        click() { this.clickCalled = true; },
        remove() { this.removed = true; },
      };
      anchors.push(anchor);
      return anchor;
    },
    head: { appendChild: (tag) => styles.push(tag) },
    body: { appendChild: () => {} },
  };

  vm.runInNewContext(clientSource, {
    window: { __ModuleLoader__: { load: (value) => { definition = value; } } },
    document,
    URL: TestURL,
    Blob,
    btoa: (value) => Buffer.from(value, 'binary').toString('base64'),
    setTimeout: (callback) => callback(),
  }, { filename: 'lib/client.js' });

  const exports = definition.factory((specifier) => {
    if (specifier === 'react') {
      return {
        useState: (initial) => {
          const index = hook++;
          if (!(index in hookValues)) hookValues[index] = initial;
          if (!(index in stateWrites)) stateWrites[index] = [];
          return [hookValues[index], (value) => {
            const next = typeof value === 'function' ? value(hookValues[index]) : value;
            hookValues[index] = next;
            stateWrites[index].push(next);
          }];
        },
        useRef: (initial) => {
          const index = hook++;
          if (!(index in hookValues)) hookValues[index] = { current: initial };
          return hookValues[index];
        },
      };
    }
    if (specifier === 'react/jsx-runtime') {
      const element = (type, props, key) => ({ type, props, key });
      return { jsx: element, jsxs: element };
    }
    throw new Error(`unexpected client require: ${specifier}`);
  });

  const remoteFor = (sessionId) => ({
    export: async (request) => {
      calls.push({ sessionId, method: 'export', args: [request] });
      return (responders[sessionId]?.export ?? (() => okExport()))(request);
    },
    turns: async () => {
      calls.push({ sessionId, method: 'turns', args: [] });
      return (responders[sessionId]?.turns ?? (() => ({
        ok: true,
        value: { ok: true, value: { turns: [] } },
      })))();
    },
  });
  const ctx = {
    remote: {
      $mount: async (contribution) => {
        mounted = contribution;
        return () => {};
      },
    },
    sessions: {
      scope: (sessionId) => ({ remote: { conversationExporter: remoteFor(sessionId) } }),
    },
    slots: {
      inject: (_name, callback) => callback(),
      register: (options, component) => {
        registration = { options, component };
        return () => {};
      },
    },
  };
  await exports.apply(ctx);

  return {
    exports,
    mounted,
    registration,
    styles,
    anchors,
    calls,
    stateWrites,
    objectUrlBlob: () => objectUrlBlob,
    revoked,
    props: (sessionId) => ({ sessionId, ...registration.options.inject(sessionId) }),
    render: (sessionId) => {
      hook = 0;
      return registration.component({ sessionId, ...registration.options.inject(sessionId) });
    },
  };
}

function elements(root) {
  const result = [];
  const visit = (value) => {
    if (value === null || value === undefined || typeof value === 'boolean') return;
    if (Array.isArray(value)) {
      for (const item of value) visit(item);
      return;
    }
    if (typeof value !== 'object' || value.type === undefined || value.props === undefined) return;
    result.push(value);
    visit(value.props.children);
  };
  visit(root);
  return result;
}

function button(root, label) {
  return elements(root).find((element) => element.type === 'button' && element.props.children === label);
}

test('client mounts only Context Remote methods and exports without a session identity argument', async () => {
  const client = await loadClient({
    alpha: { export: () => okExport('# Alpha\n', 'Alpha--12345678.md') },
  });

  assert.deepEqual(Array.from(client.exports.inject), ['slots', 'sessions', 'remote']);
  assert.equal(client.registration.options.name, 'conversation.session.header.utilities');
  assert.ok(client.mounted.descriptors.every((value) => value.invocation.kind === 'context'));
  assert.ok(client.mounted.descriptors.every((value) =>
    value.parameters.every((parameter) => parameter.wire !== 'sessionId')));
  assert.ok(!clientSource.includes('/api/conversation.export'));
  assert.ok(!clientSource.includes('/api/conversation.turns'));
  assert.ok(!clientSource.includes('fetch('));

  const root = client.render('alpha');
  await button(root, 'Export Chat').props.onClick();
  assert.deepEqual(JSON.parse(JSON.stringify(client.calls)), [
    { sessionId: 'alpha', method: 'export', args: [{}] },
  ]);
  assert.equal(client.anchors[0].download, 'Alpha--12345678.md');
  assert.equal(await client.objectUrlBlob().text(), '# Alpha\n');
  assert.deepEqual(client.revoked, ['blob:test-export']);
});

test('different views bind to independent Agent-scoped remotes', async () => {
  const client = await loadClient();
  const alpha = client.props('alpha');
  const beta = client.props('beta');
  await alpha.exportConversation({});
  await beta.readConversationTurns();
  await beta.exportConversation({ selection: { include: [0], count: 1 } });

  assert.deepEqual(JSON.parse(JSON.stringify(client.calls)), [
    { sessionId: 'alpha', method: 'export', args: [{}] },
    { sessionId: 'beta', method: 'turns', args: [] },
    {
      sessionId: 'beta',
      method: 'export',
      args: [{ selection: { include: [0], count: 1 } }],
    },
  ]);
});

test('selector loads bounded previews and exports selected indexes through the same scope', async () => {
  const client = await loadClient({
    alpha: {
      turns: () => ({
        ok: true,
        value: {
          ok: true,
          value: { turns: [
            { index: 0, human: 'First question', assistant: 'First answer' },
            { index: 1, human: '[Image omitted]', assistant: null },
          ] },
        },
      }),
      export: () => okExport('# Selected\n', 'Selected--12345678.md'),
    },
  });

  let root = client.render('alpha');
  await button(root, 'Select turns…').props.onClick();
  root = client.render('alpha');
  const checkboxes = elements(root).filter((element) => element.type === 'input');
  assert.equal(checkboxes.length, 2);
  checkboxes[0].props.onChange({ target: { checked: false } });
  root = client.render('alpha');
  await button(root, 'Export selected turns').props.onClick();

  assert.deepEqual(JSON.parse(JSON.stringify(client.calls)), [
    { sessionId: 'alpha', method: 'turns', args: [] },
    {
      sessionId: 'alpha',
      method: 'export',
      args: [{ selection: { include: [1], count: 2 } }],
    },
  ]);
  assert.equal(client.anchors[0].download, 'Selected--12345678.md');
});

test('a response from a view that navigated away cannot start a download', async () => {
  let resolveAlpha;
  const pending = new Promise((resolve) => { resolveAlpha = resolve; });
  const client = await loadClient({ alpha: { export: () => pending } });

  const alpha = client.render('alpha');
  const click = button(alpha, 'Export Chat').props.onClick();
  let beta = client.render('beta');
  assert.equal(button(beta, 'Export Chat').props.disabled, false);
  resolveAlpha(okExport('# Stale alpha\n', 'Alpha--12345678.md'));
  await click;

  assert.equal(client.anchors.length, 0);
  beta = client.render('beta');
  assert.equal(button(beta, 'Export Chat').props.disabled, false);
});

test('turn previews from a view that navigated away are not shown in the new view', async () => {
  let resolveAlpha;
  const pending = new Promise((resolve) => { resolveAlpha = resolve; });
  const client = await loadClient({ alpha: { turns: () => pending } });

  let alpha = client.render('alpha');
  const open = button(alpha, 'Select turns…').props.onClick();
  let beta = client.render('beta');
  assert.equal(button(beta, 'Select turns…').props.disabled, false);
  resolveAlpha({
    ok: true,
    value: {
      ok: true,
      value: { turns: [{ index: 0, human: 'Alpha secret', assistant: 'Alpha answer' }] },
    },
  });
  await open;

  beta = client.render('beta');
  assert.ok(!JSON.stringify(beta).includes('Alpha secret'));
  assert.equal(button(beta, 'Select turns…').props.disabled, false);
});

test('carrier and host rejections cannot disclose operational details', async () => {
  const secret = '/Users/private/session.jsonl';
  const client = await loadClient({
    alpha: {
      export: () => { throw new Error(secret); },
      turns: () => { throw new Error(secret); },
    },
  });

  let root = client.render('alpha');
  await button(root, 'Export Chat').props.onClick();
  root = client.render('alpha');
  await button(root, 'Select turns…').props.onClick();

  assert.equal(client.anchors.length, 0);
  assert.ok(!JSON.stringify(client.stateWrites).includes(secret));
  assert.ok(JSON.stringify(client.stateWrites).includes('Conversation export is unavailable.'));
  assert.ok(JSON.stringify(client.stateWrites).includes('Conversation turns are unavailable.'));
});
