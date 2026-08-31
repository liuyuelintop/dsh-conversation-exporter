/** Deterministic tests of the shipped, view-scoped DSH client artifact. */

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
  let activeView = 'alpha';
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

  const remote = {
    export: async (request) => {
      calls.push({ view: activeView, method: 'export', args: [request] });
      return (responders[activeView]?.export ?? (() => okExport()))(request);
    },
    turns: async () => {
      calls.push({ view: activeView, method: 'turns', args: [] });
      return (responders[activeView]?.turns ?? (() => ({
        ok: true,
        value: { ok: true, value: { turns: [] } },
      })))();
    },
  };
  const ctx = {
    remote: {
      conversationExporter: remote,
      $mount: async (contribution) => {
        mounted = contribution;
        return () => {};
      },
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
    props: (sessionId) => {
      activeView = sessionId;
      return { sessionId, ...registration.options.inject(sessionId) };
    },
    render: (sessionId) => {
      hook = 0;
      activeView = sessionId;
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

test('client mounts only view Remote methods and exports without a session identity argument', async () => {
  const client = await loadClient({
    alpha: { export: () => okExport('# Alpha\n', 'Alpha--12345678.md') },
  });

  assert.deepEqual(Array.from(client.exports.inject), ['slots', 'remote']);
  assert.equal(client.registration.options.name, 'conversation.session.header.utilities');
  assert.ok(client.mounted.descriptors.every((value) => value.invocation.kind === 'view'));
  assert.ok(client.mounted.descriptors.every((value) =>
    value.parameters.every((parameter) => parameter.wire !== 'sessionId')));
  assert.ok(!clientSource.includes('/api/conversation.export'));
  assert.ok(!clientSource.includes('/api/conversation.turns'));
  assert.ok(!clientSource.includes('fetch('));
  assert.ok(!clientSource.includes('$setViewSession'));
  assert.ok(!clientSource.includes('sessions.scope'));

  const root = client.render('alpha');
  await button(root, 'Export Chat').props.onClick();
  assert.deepEqual(JSON.parse(JSON.stringify(client.calls)), [
    { view: 'alpha', method: 'export', args: [{}] },
  ]);
  assert.equal(client.anchors[0].download, 'Alpha--12345678.md');
  assert.equal(await client.objectUrlBlob().text(), '# Alpha\n');
  assert.deepEqual(client.revoked, ['blob:test-export']);
});

test('different physical views use independent Host-bound remotes', async () => {
  const first = await loadClient();
  const second = await loadClient();
  const alpha = first.props('alpha');
  const beta = second.props('beta');
  await alpha.exportConversation({});
  await beta.readConversationTurns();
  await beta.exportConversation({ selection: { include: [0], count: 1 } });

  assert.deepEqual(JSON.parse(JSON.stringify([...first.calls, ...second.calls])), [
    { view: 'alpha', method: 'export', args: [{}] },
    { view: 'beta', method: 'turns', args: [] },
    {
      view: 'beta',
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
    { view: 'alpha', method: 'turns', args: [] },
    {
      view: 'alpha',
      method: 'export',
      args: [{ selection: { include: [1], count: 2 } }],
    },
  ]);
  assert.equal(client.anchors[0].download, 'Selected--12345678.md');
});

test('client keeps all-selected requests compact for 5,000-turn conversations', async () => {
  const turns = Array.from({ length: 5000 }, (_unused, index) => ({
    index,
    human: `Question ${index}`,
    assistant: `Answer ${index}`,
  }));
  const client = await loadClient({
    alpha: {
      turns: () => ({ ok: true, value: { ok: true, value: { turns } } }),
      export: () => okExport('# Long conversation\n'),
    },
  });

  let root = client.render('alpha');
  await button(root, 'Select turns…').props.onClick();
  root = client.render('alpha');
  await button(root, 'Export selected turns').props.onClick();

  const request = client.calls[1].args[0];
  assert.deepEqual(JSON.parse(JSON.stringify(request.selection)), { exclude: [], count: 5000 });
  assert.ok(JSON.stringify(request).length < 100);
  assert.match(client.styles[0].textContent, /overflow-y:auto/u);
});

test('client bit-packs arbitrary selections for 2,000-turn conversations', async () => {
  const turns = Array.from({ length: 2000 }, (_unused, index) => ({
    index,
    human: `Question ${index}`,
    assistant: `Answer ${index}`,
  }));
  const client = await loadClient({
    alpha: {
      turns: () => ({ ok: true, value: { ok: true, value: { turns } } }),
      export: () => okExport('# Selected conversation\n'),
    },
  });

  let root = client.render('alpha');
  await button(root, 'Select turns…').props.onClick();
  root = client.render('alpha');
  button(root, 'Clear').props.onClick();
  const checkboxes = elements(root).filter((element) => element.type === 'input');
  for (let index = 1; index < checkboxes.length; index += 2) {
    checkboxes[index].props.onChange({ target: { checked: true } });
  }
  root = client.render('alpha');
  await button(root, 'Export selected turns').props.onClick();

  const request = client.calls[1].args[0];
  assert.equal(request.selection.count, 2000);
  assert.equal(typeof request.selection.bits, 'string');
  assert.ok(JSON.stringify(request).length < 4096);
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
