import test from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { readFileSync, rmSync, mkdtempSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { spawnSync } from 'node:child_process';
import { resolveConnectConfig, readConnectConfig } from '../src/connect.js';
const require = createRequire(import.meta.url);
const testEnvironment = require('./fixtures/environment.cjs');
const { FIELDS, validateResourceInput, validateResourceConfig, loadDefaultResources, editResourceConfig } = require('../vscode-extension/resource-editor.cjs');
const { buildRequest, runWslConnect } = require('../vscode-extension/wsl-connect.cjs');
const defaults = { account: 'example_class', partition: 'spgpu', gpus: 1, cpus: 4, memory: '24G', time: '03:00:00' };
const settings = testEnvironment;
const output = { appendLine() {} };

function gui(choices, inputs = [], snapshots = [defaults]) {
  const calls = { menus: [], inputs: [], loads: 0 };
  const vscode = { window: {
    showQuickPick: async (items, options) => {
      calls.menus.push(items);
      assert.equal(items[0].action, 'connect');
      assert.match(options.placeHolder, /only to this connection/);
      const choice = choices.shift();
      if (!choice) return undefined;
      return items.find(item => item.action === choice || item.field === choice);
    },
    showInputBox: async options => { calls.inputs.push(options); return inputs.shift(); },
  } };
  const loadDefaults = async () => {
    const index = Math.min(calls.loads++, snapshots.length - 1);
    return snapshots[index];
  };
  return { calls, run: () => editResourceConfig(vscode, settings, output, { loadDefaults }) };
}

test('unchanged editor returns CLI defaults and marks selection unmodified', async () => {
  const g = gui(['connect']);
  assert.deepEqual(await g.run(), { config: defaults, defaults, modified: false });
  assert.equal(g.calls.menus[0].filter(item => item.field).length, 6);
  assert.equal(g.calls.inputs.length, 0);
});

test('all six fields are editable, prefilled, and edits do not mutate defaults', async () => {
  const original = { ...defaults };
  const g = gui(['gpus', 'cpus', 'memory', 'time', 'account', 'partition', 'connect'], ['2', '8', '48G', '01:00:00', 'other_class', 'other_gpu']);
  const result = await g.run();
  assert.deepEqual(result.config, { gpus: 2, cpus: 8, memory: '48G', time: '01:00:00', account: 'other_class', partition: 'other_gpu' });
  assert.equal(result.modified, true);
  assert.deepEqual(defaults, original);
  assert.equal(g.calls.inputs[0].value, '1');
  assert.equal(g.calls.inputs[2].value, '24G');
  assert.match(g.calls.inputs[2].prompt, /CPU memory/);
});

test('closing an input preserves selection; closing summary cancels the editor', async () => {
  const g = gui(['gpus', 'time', 'connect'], ['2', undefined]);
  const result = await g.run();
  assert.equal(result.config.gpus, 2);
  assert.equal(result.config.time, defaults.time);
  assert.equal(await gui([undefined]).run(), undefined);
  assert.equal(await gui(['gpus', undefined], ['2']).run(), undefined);
});

test('restore reloads current JSON defaults and discards edits', async () => {
  const changedFile = { ...defaults, cpus: 12, time: '02:00:00' };
  const g = gui(['gpus', 'reset', 'connect'], ['2'], [defaults, changedFile]);
  const result = await g.run();
  assert.equal(g.calls.loads, 2);
  assert.deepEqual(result.config, changedFile);
  assert.equal(result.modified, false);
});

test('invalid input cannot enter the returned config', async () => {
  const g = gui(['gpus', 'connect'], ['0', '1e2', '2']);
  const result = await g.run();
  assert.equal(result.config.gpus, 2);
  assert.equal(g.calls.inputs.length, 3);
  assert.equal(typeof g.calls.inputs[0].validateInput('0'), 'string');
});

test('input rules agree with CLI resource validation and reject malformed bridge values', () => {
  for (const field of FIELDS) {
    assert.equal(validateResourceInput(field.key, String(defaults[field.key])), undefined);
    assert.equal(typeof validateResourceInput(field.key, ''), 'string');
  }
  for (const update of [{ gpus: 0 }, { cpus: 1.5 }, { memory: '0G' }, { time: '00:00:00' }, { account: '-bad' }, { partition: 'a;b' }]) {
    assert.throws(() => resolveConnectConfig({ ...defaults, ...update }));
    assert.throws(() => validateResourceConfig({ ...defaults, ...update }));
  }
  for (const value of [null, [], {}, { ...defaults, gpus: '1' }, { ...defaults, time: ['03:00:00'] }]) assert.throws(() => validateResourceConfig(value));
});

test('configuration load uses only dry-run action and propagates read failures without fallback', async () => {
  assert.deepEqual(await loadDefaultResources({}, settings, output, {
    bridge: async (_v, _s, _o, options) => { assert.equal(options.action, 'config'); return defaults; },
  }), defaults);
  await assert.rejects(loadDefaultResources({}, settings, output, { bridge: async () => { throw new Error('Missing config file'); } }), /Missing config/);
  let shown = false;
  await assert.rejects(editResourceConfig({ window: { showQuickPick: () => { shown = true; } } }, settings, output, {
    loadDefaults: async () => { throw new Error('Cannot read defaults'); },
  }), /Cannot read defaults/);
  assert.equal(shown, false);
});

test('editor freezes the WSL environment for reset and can cancel before reading', async () => {
  let distribution = 'Ubuntu-22.04', menus = 0;
  const vscode = { window: { showQuickPick: async items => {
    distribution = 'changed';
    return items.find(item => item.action === (menus++ === 0 ? 'reset' : 'connect'));
  } } };
  const env = { get: key => key === 'wslDistribution' ? distribution : undefined };
  await editResourceConfig(vscode, env, output, { loadDefaults: async (_v, frozen) => {
    assert.equal(frozen.get('wslDistribution'), 'Ubuntu-22.04');
    return defaults;
  } });
  const controller = new AbortController(); controller.abort();
  assert.equal(await editResourceConfig({}, settings, output, { signal: controller.signal, loadDefaults: () => assert.fail('must not load') }), undefined);
});

test('generated configuration launcher runs the real CLI preview without modifying its file', t => {
  const home = mkdtempSync(join(tmpdir(), 'gl-preview-home-'));
  t.after(() => rmSync(home, { recursive: true, force: true }));
  const before = JSON.stringify(defaults);
  const { mkdirSync, writeFileSync } = require('node:fs');
  mkdirSync(join(home, 'bin'));
  writeFileSync(join(home, 'bin/gl-dev.js'), `import ${JSON.stringify(new URL('../bin/gl-dev.js', import.meta.url).href)};`);
  writeFileSync(join(home, 'package.json'), '{"type":"module"}');
  writeFileSync(join(home, 'config.json'), before);
  const request = buildRequest({ get: (key, fallback) => key === 'cliDirectory' || key === 'dataDirectory' ? home : testEnvironment.get(key, fallback) }, undefined, { action: 'config' });
  assert.match(request.script, /connect --dry-run --json/);
  assert.doesNotMatch(request.script, /read -r -p/);
  assert.doesNotMatch(request.script, /--prepare-ssh|--reuse-managed|stop --json/);
  const directory = request.scriptPath.slice(0, -'/run.sh'.length);
  t.after(() => rmSync(directory, { recursive: true, force: true }));
  const result = spawnSync('/bin/bash', ['-c', request.script], { encoding: 'utf8', timeout: 5000, env: { ...process.env, HOME: home } });
  assert.equal(result.status, 0, result.stderr);
  assert.deepEqual(JSON.parse(readFileSync(`${directory}/result.json`, 'utf8')), defaults);
  assert.equal(readFileSync(join(home, 'config.json'), 'utf8'), before);
});

test('configuration bridge accepts resource JSON without job fields and rejects invalid resources', async () => {
  for (const config of [defaults, { ...defaults, memory: 'bad' }]) {
    let shown = false;
    const vscode = { window: {
      createTerminal: () => ({ show: () => { shown = true; } }),
      onDidCloseTerminal: () => ({ dispose() {} }),
    } };
    const task = runWslConnect(vscode, settings, output, {
      action: 'config', platform: 'win32', ensureRuntime: async settings => settings, prepare: async () => {},
      files: { readFile: async path => path.endsWith('\\exit') ? '0' : JSON.stringify(config), rm: async () => {} },
    });
    if (config === defaults) assert.deepEqual(await task, defaults);
    else await assert.rejects(task, /Invalid CLI resource field/);
    assert.equal(shown, false);
  }
});

test('failed CLI configuration read reveals its diagnostic terminal', async () => {
  let shown = false;
  const vscode = { window: {
    createTerminal: () => ({ show: () => { shown = true; } }),
    onDidCloseTerminal: () => ({ dispose() {} }),
  } };
  await assert.rejects(runWslConnect(vscode, settings, output, {
    action: 'config', platform: 'win32', ensureRuntime: async settings => settings, prepare: async () => {},
    files: { readFile: async () => '2' },
  }), /configuration error/);
  assert.equal(shown, true);
});
