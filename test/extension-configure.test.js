import test from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
const require = createRequire(import.meta.url);
const { createConfigure } = require('../vscode-extension/configure.cjs');
const defaults = { account: 'class_default', partition: 'custom_partition', gpus: 3, cpus: 12, memory: '72G', time: '02:15:00', projectPath: '/home/remote/project' };
const snapshot = { config: defaults, source: { kind: 'repository', path: '/repo/gl-dev.config.json' }, savePath: '/home/local/.config/easy-greatlakes/config.json', revision: 'sha256-' + 'a'.repeat(64) };

function fixture({ picks = ['continue', 'save'], inputs = [], confirmations = ['Save Defaults'], bridge, updateError } = {}) {
  const calls = { actions: [], inputs: [], confirmations: [], updates: [], errors: [], info: [], logs: [], settings: [] };
  const values = { wslDistribution: 'Ubuntu-22.04', wslUser: 'jason', cliDirectory: '/home/jason/easy-greatlakes' };
  const vscode = {
    ConfigurationTarget: { Global: 1 },
    workspace: { getConfiguration: () => ({
      get: (key, fallback) => values[key] ?? fallback,
      update: async (...args) => { if (updateError) throw updateError; calls.updates.push(args); },
    }) },
    window: {
      showQuickPick: async items => {
        assert.ok(picks.length, 'Unexpected picker');
        const next = picks.shift();
        if (next === undefined) return;
        const item = items.find(item => [item.action, item.key, item.field].includes(next));
        assert.ok(item, `Unknown picker choice: ${next}`); return item;
      },
      showInputBox: async options => { calls.inputs.push(options); assert.ok(inputs.length, 'Unexpected input'); return inputs.shift(); },
      showWarningMessage: async (...args) => { calls.confirmations.push(args); assert.ok(confirmations.length); return confirmations.shift(); },
      showErrorMessage: async message => calls.errors.push(message),
      showInformationMessage: async message => calls.info.push(message),
    },
  };
  const run = createConfigure(vscode, { appendLine: text => calls.logs.push(text) }, { resolve: async settings => settings, bridge: async (_vscode, settings, _output, options) => {
    calls.actions.push(options);
    calls.settings.push({ user: settings.get('wslUser'), repository: settings.get('dataDirectory') });
    assert.equal(calls.updates.length, 0, 'settings must be saved only after CLI config');
    if (bridge) return bridge(options, calls);
    if (options.action === 'configure-read') return structuredClone(snapshot);
    if (options.action === 'configure-check') return { config: { ...options.payload.config }, savePath: snapshot.savePath };
    if (options.action === 'configure-save') return { saved: true, config: options.payload.config, path: snapshot.savePath, backupPath: '/backup' };
    assert.fail('No SSH, allocation or status operations expected');
  } });
  return { calls, run };
}

test('Configure reads CLI values, edits them and confirms a shared CLI save without frontend defaults', async () => {
  const f = fixture({ picks: ['continue', 'gpus', 'projectPath', 'save'], inputs: ['2', '/home/new/project'] });
  await f.run();
  assert.deepEqual(f.calls.actions.map(item => item.action), ['configure-read', 'configure-check', 'configure-save']);
  assert.equal(f.calls.inputs[0].value, '3');
  assert.equal(f.calls.inputs[1].value, defaults.projectPath);
  assert.deepEqual(f.calls.actions.at(-1).payload, { config: { ...defaults, gpus: 2, projectPath: '/home/new/project' }, revision: snapshot.revision });
  assert.match(f.calls.confirmations[0][1].detail, /Save to: \/home\/local/);
  assert.match(f.calls.confirmations[0][1].detail, /repository/);
  assert.equal(f.calls.info.length, 1);
  assert.deepEqual(f.calls.updates, []);
  assert.deepEqual(f.calls.errors, []);
});

test('cancelling environment, defaults or confirmation never saves configuration or VS Code settings', async () => {
  for (const options of [{ picks: [undefined] }, { picks: ['wslUser', 'continue', undefined], inputs: ['another_user'] }, { confirmations: [undefined] }]) {
    const f = fixture(options); await f.run();
    assert.equal(f.calls.actions.some(item => item.action === 'configure-save'), false);
    assert.deepEqual(f.calls.updates, []);
    assert.deepEqual(f.calls.errors, []);
  }
});

test('Back to Editing retains changes, input cancellation retains values and project path can be cleared', async () => {
  const f = fixture({ picks: ['continue', 'cpus', 'gpus', 'save', 'projectPath', 'save'], inputs: ['8', undefined, ''], confirmations: ['Back to Editing', 'Save Defaults'] });
  await f.run();
  const saved = f.calls.actions.at(-1).payload.config;
  assert.equal(saved.cpus, 8); assert.equal(saved.gpus, 3); assert.equal(saved.projectPath, '');
  assert.equal(f.calls.confirmations.length, 2);
});

test('environment changes are frozen across CLI calls and persisted only after successful save', async () => {
  const f = fixture({ picks: ['wslUser', 'dataDirectory', 'continue', 'save'], inputs: ['another_user', '/tmp/another repo'] });
  await f.run();
  assert.ok(f.calls.settings.every(value => value.user === 'another_user' && value.repository === '/tmp/another repo'));
  assert.deepEqual(f.calls.updates, [['wslUser', 'another_user', 1], ['dataDirectory', '/tmp/another repo', 1]]);
});

test('CLI validation failure returns to editing without attempting save', async () => {
  const f = fixture({ picks: ['continue', 'save', undefined], bridge: async ({ action }) => {
    if (action === 'configure-read') return { ...snapshot, config: { ...defaults, account: '' } };
    throw new Error('account must be set');
  } });
  await f.run();
  assert.deepEqual(f.calls.actions.map(item => item.action), ['configure-read', 'configure-check']);
  assert.match(f.calls.errors[0], /validation failed.*account must be set/);
  assert.deepEqual(f.calls.updates, []);
});

test('reload uses fresh CLI values and editing revision', async () => {
  let reads = 0;
  const f = fixture({ picks: ['continue', 'gpus', 'reload', 'save'], inputs: ['8'], bridge: async ({ action, payload }) => {
    if (action === 'configure-read') { reads++; return { ...snapshot, config: { ...defaults, cpus: reads * 4 }, revision: 'sha256-' + String(reads).repeat(64) }; }
    if (action === 'configure-check') return { config: payload.config, savePath: snapshot.savePath };
    return { saved: true, path: snapshot.savePath };
  } });
  await f.run();
  assert.equal(f.calls.actions.at(-1).payload.config.gpus, 3);
  assert.equal(f.calls.actions.at(-1).payload.config.cpus, 8);
  assert.equal(f.calls.actions.at(-1).payload.revision, 'sha256-' + '2'.repeat(64));
});

test('stale-save and read errors stop without settings updates or automatic retries', async () => {
  for (const failOn of ['configure-read', 'configure-save']) {
    const f = fixture({ picks: ['wslUser', 'continue', 'save'], inputs: ['another_user'], bridge: async ({ action, payload }) => {
      if (action === failOn) throw new Error('Configuration changed during editing. Reload before saving.');
      if (action === 'configure-read') return snapshot;
      return { config: payload.config, savePath: snapshot.savePath };
    } });
    await f.run();
    assert.match(f.calls.errors[0], /Reload before saving/);
    assert.equal(f.calls.actions.filter(item => item.action === failOn).length, 1);
    assert.deepEqual(f.calls.updates, []);
    assert.deepEqual(f.calls.info, []);
  }
});

test('partial success distinguishes saved defaults from failed VS Code settings update', async () => {
  const f = fixture({ picks: ['wslUser', 'continue', 'save'], inputs: ['another_user'], updateError: new Error('Read only settings') });
  await f.run();
  assert.equal(f.calls.actions.at(-1).action, 'configure-save');
  assert.match(f.calls.errors[0], /Defaults were saved.*updating VS Code settings failed/);
});
