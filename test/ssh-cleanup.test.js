import test from 'node:test';
import assert from 'node:assert/strict';
import { exitSshMasters } from '../src/ssh-cleanup.js';

test('exits compute before login using the same SSH config without interactive authentication', () => {
  const calls = [];
  const result = exitSshMasters({ host: 'custom-login', sshConfig: '/tmp/custom config' }, {
    execute: (file, args, settings) => {
      calls.push({ file, args });
      assert.deepEqual(settings.stdio, ['ignore', 'pipe', 'pipe']);
      assert.equal(settings.timeout, 5000);
      assert.equal(settings.env.LC_ALL, 'C');
      return { status: 0, stderr: 'Exit request sent.\n' };
    },
  });
  assert.deepEqual(calls, ['gl-compute', 'custom-login'].map(host => ({
    file: 'ssh', args: ['-F', '/tmp/custom config', '-o', 'BatchMode=yes', '-O', 'exit', host],
  })));
  assert.equal(result.complete, true);
  assert.deepEqual(result.connections.map(connection => connection.state), ['EXIT_REQUESTED', 'EXIT_REQUESTED']);
});

test('missing, refused and unconfigured control sockets are harmless without deletion or new login', () => {
  for (const stderr of [
    'Control socket connect(/tmp/cm): No such file or directory\n',
    'Control socket connect(/tmp/cm): Connection refused\r\n',
    'No ControlPath specified for "-O" command\n',
  ]) {
    const result = exitSshMasters({ host: 'gl-login' }, {
      execute: () => ({ status: 255, stderr }),
    });
    assert.equal(result.complete, true);
    assert.ok(result.connections.every(connection => connection.state === 'NOT_RUNNING'));
  }
});

test('failed or timed-out compute exit still attempts login exit and reports partial cleanup', () => {
  for (const failure of [
    { status: 255, stderr: 'Control socket connect(/tmp/cm): Permission denied' },
    { status: null, error: Object.assign(new Error('control timeout'), { code: 'ETIMEDOUT' }) },
    { status: null, signal: 'SIGTERM' },
    new Error('ssh executable missing'),
  ]) {
    const calls = [], logs = [];
    const result = exitSshMasters({ host: 'gl-login' }, {
      execute: (_file, args) => {
        calls.push(args.at(-1));
        if (calls.length > 1) return { status: 0 };
        if (failure instanceof Error) throw failure;
        return failure;
      },
      progress: line => logs.push(line),
    });
    assert.deepEqual(calls, ['gl-compute', 'gl-login']);
    assert.equal(result.complete, false);
    assert.equal(result.connections[0].state, 'FAILED');
    assert.ok(result.connections[0].message);
    assert.equal(result.connections[1].state, 'EXIT_REQUESTED');
    assert.match(logs[0], /Resources released, but SSH gl-compute cleanup failed/);
  }
});
