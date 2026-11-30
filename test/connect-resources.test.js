import test from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { mkdtempSync, mkdirSync, writeFileSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { spawnSync } from 'node:child_process';
const require = createRequire(import.meta.url);
const testEnvironment = require('./fixtures/environment.cjs');
const { createConnectProject, buildRequest } = require('../vscode-extension/wsl-connect.cjs');
const defaults = { account: 'example', partition: 'spgpu', gpus: 1, cpus: 4, memory: '24G', time: '03:00:00' };
const ready = { host: 'gl-login', jobId: '12345', state: 'RUNNING', ready: true, node: 'gl1504' };

function fixture({ picks = ['connect'], inputs = [], confirmations = ['Connect'], job = { found: false, state: 'NO_MANAGED_JOB' }, failure } = {}) {
  const calls = { requests: [], warnings: [], errors: [], opens: [], menus: [] };
  const vscode = {
    extensions: { getExtension: () => ({}) },
    workspace: { getConfiguration: () => ({ get: (key, fallback) => key === 'projectPath' ? '/home/example/project' : testEnvironment.get(key, fallback) }) },
    window: {
      showQuickPick: async items => {
        calls.menus.push(items);
        const pick = picks.shift();
        return items.find(item => item.action === pick || item.field === pick);
      },
      showInputBox: async () => inputs.shift(),
      showWarningMessage: async (...args) => { calls.warnings.push(args); return confirmations.shift(); },
      showErrorMessage: async message => calls.errors.push(message),
      showInformationMessage: async () => {},
    },
    Uri: { from: parts => ({ ...parts, toString: () => parts.path }) },
    commands: { executeCommand: async (...args) => calls.opens.push(args) },
  };
  const run = createConnectProject(vscode, { appendLine() {} }, { resolve: async settings => settings, bridge: async (_v, _s, _o, options) => {
    calls.requests.push(options);
    if (failure?.(options)) throw new Error('Simulated CLI failure');
    if (options.action === 'configure-read') return { config: { ...defaults }, source: { kind: 'user' } };
    if (options.action === 'config') return options.resources ?? { ...defaults };
    if (options.action === 'status') return job;
    assert.equal(options.action, 'connect');
    return ready;
  } });
  return { calls, run };
}

test('original Connect runs editor, CLI validation, status, confirmation and explicit-resource connect', async () => {
  const f = fixture(); await f.run();
  assert.deepEqual(f.calls.requests.map(item => item.action), ['configure-read', 'config', 'config', 'status', 'connect']);
  assert.deepEqual(f.calls.requests.at(-1).resources, defaults);
  assert.equal(f.calls.opens.length, 1);
  assert.equal(f.calls.warnings[0][1].modal, true);
  assert.match(f.calls.warnings[0][1].detail, /JSON defaults remain unchanged/);
});

test('edited values reach CLI dry-run and actual connect', async () => {
  const f = fixture({ picks: ['gpus', 'time', 'connect'], inputs: ['2', '01:00:00'] }); await f.run();
  const selected = { ...defaults, gpus: 2, time: '01:00:00' };
  assert.deepEqual(f.calls.requests[2].resources, selected);
  assert.deepEqual(f.calls.requests.at(-1).resources, selected);
});

test('same resources reuse the confirmed JobID; differing resources show a comparison and retain the old config', async () => {
  for (const existing of [defaults, { ...defaults, time: '01:00:00', cpus: 8 }]) {
    const f = fixture({ job: { ...ready, found: true, requestedConfig: existing }, confirmations: ['Connect Existing Job'] });
    await f.run();
    assert.equal(f.calls.requests.at(-1).expectedJobId, '12345');
    assert.deepEqual(f.calls.requests.at(-1).resources, existing);
    if (existing !== defaults) assert.match(f.calls.warnings[0][1].detail, /current 01:00:00 → selected 03:00:00/);
    assert.equal(f.calls.opens.length, 1);
  }
});

test('back to editor preserves edits and never cancels an allocation', async () => {
  const f = fixture({
    picks: ['gpus', 'connect', 'time', 'connect'], inputs: ['2', '01:00:00'],
    job: { ...ready, found: true, requestedConfig: defaults },
    confirmations: ['Back to Resources', 'Connect Existing Job'],
  });
  await f.run();
  assert.equal(f.calls.menus[2].find(item => item.field === 'gpus').description, '2');
  assert.equal(f.calls.requests.filter(item => item.action === 'connect').length, 1);
  assert.ok(!f.calls.requests.some(item => item.action === 'stop'));
});

test('cancelling editor or confirmation prevents connect', async () => {
  for (const options of [{ picks: ['cancel'] }, { confirmations: [undefined] }]) {
    const f = fixture(options); await f.run();
    assert.ok(!f.calls.requests.some(item => item.action === 'connect'));
    assert.equal(f.calls.opens.length, 0);
  }
});

test('CLI validation errors, failed status queries and unresolved submissions cannot allocate', async () => {
  for (const options of [
    { failure: item => item.action === 'config' && !!item.resources },
    { failure: item => item.action === 'status' },
    { job: { found: false, state: 'SUBMISSION_UNKNOWN' } },
    { job: { ...ready, found: true, requestedConfig: null } },
  ]) {
    const f = fixture(options); await f.run();
    assert.equal(f.calls.errors.length, 1);
    assert.equal(f.calls.warnings.length, 0);
    assert.ok(!f.calls.requests.some(item => item.action === 'connect'));
  }
});

test('cancelling during configuration load ignores a late reply', async () => {
  // Exercise selector cancellation while its initial configuration call is pending.
  let finish;
  const vscode = {
    extensions: { getExtension: () => ({}) },
    workspace: { getConfiguration: () => ({ get: (key, fallback) => key === 'projectPath' ? '/project' : fallback }) },
    window: { showErrorMessage() {}, showInformationMessage() {}, showQuickPick: () => assert.fail('late read must not show picker') },
  };
  const run = createConnectProject(vscode, { appendLine() {} }, { resolve: async settings => settings, bridge: () => new Promise(resolve => { finish = resolve; }) });
  const task = run();
  await new Promise(resolve => setImmediate(resolve));
  run.cancel(); await task;
  finish(defaults);
  await new Promise(resolve => setImmediate(resolve));
});

test('resource launcher passes exact CLI arguments without reuse-managed or shell interpolation', t => {
  const directory = mkdtempSync(join(tmpdir(), 'gl-resource-argv-'));
  t.after(() => rmSync(directory, { recursive: true, force: true }));
  mkdirSync(join(directory, 'bin'));
  writeFileSync(join(directory, 'bin/gl-dev.js'), 'process.stdout.write(JSON.stringify(process.argv.slice(2)));');
  const settings = { get: (key, fallback) => key === 'cliDirectory' ? directory : testEnvironment.get(key, fallback) };
  const request = buildRequest(settings, undefined, { resources: defaults, expectedJobId: '12345' });
  const resultDir = request.scriptPath.slice(0, -'/run.sh'.length);
  t.after(() => rmSync(resultDir, { recursive: true, force: true }));
  const result = spawnSync('/bin/bash', ['-c', request.script], { encoding: 'utf8', timeout: 5000 });
  assert.equal(result.status, 0, result.stderr);
  const args = JSON.parse(readFileSync(`${resultDir}/result.json`, 'utf8'));
  assert.ok(!args.includes('--reuse-managed'));
  assert.equal(args[args.indexOf('--time') + 1], '03:00:00');
  assert.equal(args[args.indexOf('--expected-job-id') + 1], '12345');
  assert.throws(() => buildRequest(settings, undefined, { resources: { ...defaults, account: 'a; touch injected' } }));
});
