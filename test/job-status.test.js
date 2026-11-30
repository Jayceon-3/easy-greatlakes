import test from 'node:test';
import assert from 'node:assert/strict';
import { createRequire, Module } from 'node:module';
const require = createRequire(import.meta.url);
const { createJobStatus } = require('../vscode-extension/job-status.cjs');
const resources = { account: 'example', partition: 'spgpu', gpus: 2, cpus: 8, memory: '48G', time: '01:00:00' };
const running = { host: 'gl-login', jobId: '12345', state: 'RUNNING', node: 'gl1504', found: true, elapsed: '0:05', timeLimit: '1:00:00', timeLeft: '0:59:55', reason: 'None', requestedConfig: resources };
function fixture(bridge = async () => running) {
  const item = { show() { this.visible = true; }, dispose() { this.disposed = true; } };
  const calls = { info: [], errors: [], queries: [], logs: [] };
  let changed;
  const values = {};
  const settings = { get: (key, fallback) => values[key] ?? fallback };
  const vscode = {
    StatusBarAlignment: { Left: 1 },
    workspace: {
      getConfiguration: () => settings,
      onDidChangeConfiguration: callback => { changed = callback; return { dispose() {} }; },
    },
    window: {
      createStatusBarItem: () => item,
      showInformationMessage: (...args) => { calls.info.push(args); return Promise.resolve(); },
      showErrorMessage: text => { calls.errors.push(text); return Promise.resolve(); },
    },
  };
  const status = createJobStatus(vscode, { appendLine: text => calls.logs.push(text) }, {
    bridge: async (...args) => { calls.queries.push(args[3]); return bridge(...args); },
    now: () => new Date('2026-11-20T12:00:00Z'),
  });
  return { status, item, calls, vscode, settings, change: (field = 'wslUser') => { values[field] = 'different'; changed({ affectsConfiguration: key => key === `greatLakes.${field}` }); } };
}

test('startup shows a clickable unqueried status bar without contacting WSL', () => {
  const f = fixture();
  assert.equal(f.calls.queries.length, 0);
  assert.equal(f.item.command, 'greatLakes.showJobStatus');
  assert.match(f.item.text, /Not checked/);
  assert.equal(f.item.visible, true);
  f.status.dispose();
  assert.equal(f.item.disposed, true);
});

test('manual status query renders job, node, time and requested resources', async () => {
  const f = fixture(); await f.status.show();
  assert.equal(f.calls.queries[0].action, 'status');
  assert.match(f.item.text, /12345.*RUNNING.*gl1504.*0:59:55/);
  assert.match(f.item.tooltip, /Snapshot:/);
  assert.match(f.item.tooltip, /Manual refresh/);
  const detail = f.calls.info[0][1].detail;
  assert.equal(f.calls.info[0][1].modal, true);
  for (const value of ['GPU count: 2', 'CPU memory: 48G', 'Time limit: 01:00:00']) assert.ok(detail.includes(value));
  assert.match(detail, /saved at submission/);
  assert.deepEqual(f.calls.errors, []);
});

test('queue states, absent records, rejection and unresolved submissions are distinct', async () => {
  for (const [result, expected] of [
    [{ ...running, state: 'PENDING', node: null, timeLeft: '1:00:00' }, /PENDING/],
    [{ found: false, jobId: null, state: 'NO_MANAGED_JOB' }, /No managed job/],
    [{ found: false, jobId: '12345', state: 'NOT_IN_QUEUE' }, /Not in queue/],
    [{ found: false, jobId: null, state: 'SUBMISSION_REJECTED', note: 'QOS policy rejection' }, /Request rejected/],
    [{ found: false, jobId: null, state: 'SUBMISSION_UNKNOWN' }, /Submission unknown/],
  ]) {
    const f = fixture(async () => result); await f.status.show();
    assert.match(f.item.text, expected);
    assert.equal(f.calls.errors.length, 0);
  }
});

test('failed queries preserve the previous snapshot and mark status unknown, then recover', async () => {
  let fail = false;
  const f = fixture(async () => { if (fail) throw new Error('SSH timed out'); return running; });
  await f.status.show(); fail = true; await f.status.show();
  assert.match(f.item.text, /Unknown.*12345/);
  assert.match(f.item.tooltip, /may be stale/);
  assert.match(f.item.tooltip, /Time left: 0:59:55/);
  assert.match(f.calls.errors[0], /Last successful snapshot/);
  fail = false; await f.status.show();
  assert.match(f.item.text, /RUNNING/);
  assert.doesNotMatch(f.item.tooltip, /may be stale/);
});

test('repeated clicks share a single read-only query', async () => {
  let resolve;
  const f = fixture(() => new Promise(done => { resolve = done; }));
  const first = f.status.show();
  assert.match(f.item.text, /Refreshing/);
  assert.equal(f.status.show(), first);
  assert.equal(f.calls.queries.length, 1);
  resolve(running); await first;
  assert.equal(f.calls.info.length, 1);
});

test('settings changes and disposal prevent stale results from updating UI', async () => {
  for (const dispose of [false, true]) {
    let resolve;
    const f = fixture(() => new Promise(done => { resolve = done; }));
    const task = f.status.show();
    if (dispose) f.status.dispose(); else f.change();
    const text = f.item.text;
    assert.equal(f.calls.queries[0].signal.aborted, true);
    resolve(running); await task;
    assert.equal(f.item.text, text);
    assert.equal(f.calls.info.length, 0);
  }
});

test('connect and release observations update status without extra queries or invented timing', () => {
  const f = fixture();
  f.status.observe('connect', { jobId: '12345', state: 'RUNNING', node: 'gl1504' }, f.settings, { resources });
  assert.match(f.item.text, /RUNNING/);
  assert.match(f.item.tooltip, /GPU count: 2/);
  assert.match(f.item.tooltip, /Time left: —/);
  f.status.observe('stop', { jobId: '12345', state: 'COMPLETING', released: false }, f.settings);
  assert.match(f.item.tooltip, /not yet confirmed/);
  f.status.observe('stop', { jobId: '12345', state: 'NOT_IN_QUEUE', released: true }, f.settings);
  assert.match(f.item.text, /Not in queue/);
  assert.match(f.item.tooltip, /Release confirmed/);
  assert.equal(f.calls.queries.length, 0);
  f.change();
  assert.match(f.item.text, /Not checked/);
});

test('activation registers Show Job Status and disposes the status item', () => {
  const f = fixture(); f.status.dispose();
  const registered = new Map();
  f.vscode.window.createOutputChannel = () => ({ appendLine() {}, dispose() {} });
  f.vscode.commands = { registerCommand: (name, command) => { registered.set(name, command); return { dispose() {} }; } };
  const original = Module._load;
  Module._load = function(name, ...args) { return name === 'vscode' ? f.vscode : original.call(this, name, ...args); };
  const context = { globalStorageUri: { fsPath: '/tmp/test-extension-storage' }, subscriptions: [] };
  try { require('../vscode-extension/extension.cjs').activate(context); }
  finally { Module._load = original; }
  assert.ok(registered.has('greatLakes.showJobStatus'));
  assert.ok(registered.has('greatLakes.configure'));
  assert.equal(registered.size, 6);
  assert.equal(f.item.visible, true);
  for (const entry of context.subscriptions) entry.dispose?.();
});

test('switching configuration/state directory invalidates the previous status snapshot', async () => {
  const f = fixture();
  await f.status.show();
  assert.match(f.item.text, /12345/);
  f.change('dataDirectory');
  assert.match(f.item.text, /Not checked/);
  f.status.dispose();
});
