import test from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { validateSavedConfiguration } from '../src/config.js';
const require = createRequire(import.meta.url);
const { createConnectProject } = require('../vscode-extension/wsl-connect.cjs');
const defaults = { account: 'class_default', partition: 'spgpu', gpus: 1, cpus: 4, memory: '24G', time: '03:00:00', projectPath: '/home/remote/project' };
const revision = 'sha256-' + 'a'.repeat(64);
const savePath = '/home/local/.config/easy-greatlakes/config.json';

function fixture({ source = 'defaults', picks = ['account', 'projectPath', 'save', 'connect'], inputs = ['class_new', defaults.projectPath], confirmations = ['Save Defaults', 'Connect'], failure, onRequest, confirm, reloadSource } = {}) {
  let saved = source === 'defaults' ? null : { ...defaults };
  const calls = { requests: [], pickers: [], confirmations: [], errors: [], logs: [], opens: [], updates: [] };
  const values = { wslDistribution: 'Ubuntu-22.04', wslUser: 'jason', cliDirectory: '/home/jason/easy-greatlakes', projectPath: '/legacy/folder' };
  const settings = { get: (key, fallback) => values[key] ?? fallback, update: async (...args) => calls.updates.push(args) };
  const vscode = {
    ConfigurationTarget: { Global: 1 },
    extensions: { getExtension: () => ({}) },
    workspace: { getConfiguration: () => settings },
    window: {
      showQuickPick: async (items, options) => {
        calls.pickers.push(options);
        assert.ok(picks.length, 'Unexpected picker');
        const next = picks.shift();
        if (next === undefined) return;
        const choice = items.find(item => item.action === next || item.field === next || item.key === next);
        assert.ok(choice, `Unknown picker choice ${next}`);
        return choice;
      },
      showInputBox: async () => { assert.ok(inputs.length); return inputs.shift(); },
      showWarningMessage: async (...args) => {
        calls.confirmations.push(args);
        if (confirm) return confirm(...args);
        assert.ok(confirmations.length, 'Unexpected confirmation'); return confirmations.shift();
      },
      showInformationMessage: async () => {},
      showErrorMessage: async message => calls.errors.push(message),
    },
    Uri: { from: parts => ({ ...parts, toString: () => parts.path }) },
    commands: { executeCommand: async (...args) => calls.opens.push(args) },
  };
  const run = createConnectProject(vscode, { appendLine: text => calls.logs.push(text) }, { resolve: async settings => settings, bridge: async (_v, selected, _o, options) => {
    calls.requests.push({ ...options, user: selected.get('wslUser'), repository: selected.get('cliDirectory') });
    onRequest?.(options, values);
    if (failure?.(options, calls)) throw new Error('Simulated configuration error');
    if (options.action === 'configure-read') return {
      config: saved ? { ...saved } : { ...defaults, account: '', projectPath: '' },
      source: { kind: saved ? (reloadSource ?? (source === 'defaults' ? 'user' : source)) : 'defaults', path: saved ? savePath : null },
      savePath, revision,
    };
    if (options.action === 'configure-check') return { config: validateSavedConfiguration(options.payload.config), savePath };
    if (options.action === 'configure-save') {
      assert.equal(options.payload.revision, revision);
      saved = validateSavedConfiguration(options.payload.config);
      return { saved: true, path: savePath, config: { ...saved } };
    }
    if (options.action === 'config') return options.resources ?? { ...saved };
    if (options.action === 'status') return { found: false, state: 'NO_MANAGED_JOB' };
    if (options.action === 'connect') return { ready: true, host: 'gl-login', jobId: '12345', state: 'RUNNING', node: 'gl1504' };
    assert.fail(`Unexpected action ${options.action}`);
  } });
  return { run, calls, saved: () => saved };
}

test('first Connect runs Configure before folder/resources, re-reads saved CLI defaults and opens after confirmation', async () => {
  const f = fixture(); await f.run();
  assert.deepEqual(f.calls.requests.map(item => item.action), [
    'configure-read', 'configure-check', 'configure-save', 'configure-read', 'config', 'config', 'status', 'connect',
  ]);
  assert.match(f.calls.pickers[0].placeHolder, /First connection/);
  assert.match(f.calls.pickers.at(-1).title, /Connection resources/);
  assert.match(f.calls.confirmations[0][1].detail, /After saving, Connect continues/);
  assert.equal(f.saved().account, 'class_new');
  assert.equal(f.calls.requests.at(-1).resources.account, 'class_new');
  assert.equal(f.calls.opens[0][1].path, defaults.projectPath);
  assert.deepEqual(f.calls.updates, [], 'must not prompt/persist the old fallback directory before Configure');
  assert.deepEqual(f.calls.errors, []);
});

test('existing repository/user configurations skip Configure and retain the normal connection flow', async () => {
  for (const source of ['repository', 'user']) {
    const f = fixture({ source, picks: ['connect'], inputs: [], confirmations: ['Connect'] }); await f.run();
    assert.deepEqual(f.calls.requests.map(item => item.action), ['configure-read', 'config', 'config', 'status', 'connect']);
    assert.match(f.calls.pickers[0].title, /Connection resources/);
    assert.equal(f.calls.opens.length, 1);
    assert.deepEqual(f.calls.errors, []);
  }
});

test('closing the first-use editor or save confirmation ends Connect before project prompts and job queries', async () => {
  for (const options of [{ picks: [undefined] }, { confirmations: [undefined] }]) {
    const f = fixture(options); await f.run();
    assert.equal(f.saved(), null);
    assert.ok(f.calls.requests.every(item => ['configure-read', 'configure-check'].includes(item.action)));
    assert.equal(f.calls.opens.length, 0);
    assert.equal(f.calls.updates.length, 0);
    assert.deepEqual(f.calls.errors, []);
  }
});

test('configuration read/save failures never fall through to job queries, connections or overwrites', async () => {
  for (const action of ['configure-read', 'configure-save']) {
    const f = fixture({ failure: options => options.action === action }); await f.run();
    assert.equal(f.saved(), null);
    assert.equal(f.calls.errors.length, 1);
    assert.ok(!f.calls.requests.some(item => ['status', 'connect', 'stop'].includes(item.action)));
    assert.equal(f.calls.opens.length, 0);
  }
});

test('a save that is not readable as user configuration stops the connection', async () => {
  const f = fixture({ reloadSource: 'repository' }); await f.run();
  assert.ok(f.saved());
  assert.match(f.calls.errors[0], /saved user configuration could not be loaded/);
  assert.ok(!f.calls.requests.some(item => ['status', 'connect'].includes(item.action)));
});

test('cancelling after saving keeps defaults and the next Connect skips first-use Configure', async () => {
  const f = fixture({ picks: ['account', 'projectPath', 'save', undefined, 'connect'] });
  await f.run();
  assert.ok(f.saved());
  assert.ok(!f.calls.requests.some(item => item.action === 'status'));
  await f.run();
  assert.equal(f.calls.requests.filter(item => item.action === 'configure-save').length, 1);
  assert.equal(f.calls.requests.filter(item => item.action === 'connect').length, 1);
  assert.equal(f.calls.opens.length, 1);
});

test('WSL identity remains fixed across detection, setup, re-read and connection', async () => {
  const f = fixture({ onRequest: (options, values) => { if (options.action === 'configure-read') values.wslUser = 'changed_elsewhere'; } });
  await f.run();
  assert.ok(f.calls.requests.every(item => item.user === 'jason'));
  assert.equal(f.calls.opens.length, 1);
  assert.deepEqual(f.calls.updates, []);
});

test('Stop Waiting during a save confirmation prevents a late Save Defaults response from saving or connecting', async () => {
  let resolveConfirmation;
  const f = fixture({ confirm: () => new Promise(resolve => { resolveConfirmation = resolve; }) });
  const task = f.run();
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(typeof resolveConfirmation, 'function');
  f.run.cancel(); await task;
  resolveConfirmation('Save Defaults');
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(f.saved(), null);
  assert.ok(!f.calls.requests.some(item => ['configure-save', 'status', 'connect'].includes(item.action)));
  assert.equal(f.calls.opens.length, 0);
});
