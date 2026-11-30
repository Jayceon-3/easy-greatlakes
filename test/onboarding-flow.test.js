import test from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
const require = createRequire(import.meta.url);
const { createConfigure, ensureConnectionConfiguration } = require('../vscode-extension/configure.cjs');
const config = { account: 'test_class', partition: 'spgpu', gpus: 1, cpus: 4, memory: '24G', time: '03:00:00' };

test('Configure requires confirmed connection setup before saving resource defaults', async () => {
  for (const ready of [true, false]) {
    const events = [];
    const settings = { get: (_key, fallback) => fallback, update: () => assert.fail('no environment edits') };
    const vscode = { workspace: { getConfiguration: () => settings }, window: {
      showQuickPick: async items => items.find(item => item.action === 'continue') ?? items.find(item => item.action === 'save'),
      showWarningMessage: async () => 'Save Defaults', showInformationMessage() {}, showErrorMessage: text => assert.fail(text),
    } };
    const run = createConfigure(vscode, { appendLine() {} }, {
      resolve: async settings => settings,
      connectionSetup: {
        inspect: async () => ({ ready: false }),
        configure: async () => { events.push('connection'); return { ready }; },
      },
      bridge: async (_v, _s, _o, options) => {
        events.push(options.action);
        if (options.action === 'configure-read') return { config, source: { kind: 'defaults' }, savePath: '/test/config.json', revision: 'revision' };
        if (options.action === 'configure-check') return { config, savePath: '/test/config.json' };
        return { saved: true, path: '/test/config.json' };
      },
    });
    const result = await run();
    assert.equal(Boolean(result.saved), ready);
    assert.deepEqual(events, ['configure-read', 'configure-check', 'connection', ...(ready ? ['configure-save'] : [])]);
  }
});

test('existing resource defaults still require onboarding when connection setup is missing', async () => {
  const events = [];
  const configure = async options => { assert.equal(options.firstRun, true); events.push('wizard'); return { saved: true }; };
  configure.needsSetup = async () => true;
  const snapshot = { config, source: { kind: 'user' } };
  assert.equal(await ensureConnectionConfiguration({}, {}, { appendLine() {} }, {
    configure, bridge: async () => { events.push('read'); return snapshot; },
  }), snapshot);
  assert.deepEqual(events, ['read', 'wizard', 'read']);
  configure.needsSetup = async () => false;
  events.length = 0;
  await ensureConnectionConfiguration({}, {}, { appendLine() {} }, { configure, bridge: async () => { events.push('read'); return snapshot; } });
  assert.deepEqual(events, ['read']);
});
