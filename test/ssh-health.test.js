import test from 'node:test';
import assert from 'node:assert/strict';
import { recoverSshConnection } from '../src/ssh-health.js';
import { runRemote } from '../src/ssh.js';
import { prepareComputeSsh } from '../src/compute-ssh.js';

const options = { host: 'gl-login', timeout: 120, sshConfig: '/tmp/config with spaces' };

test('no master does not probe the network or request authentication', () => {
  let calls = 0;
  recoverSshConnection(options, (_file, args) => {
    calls++;
    assert.deepEqual(args, ['-F', options.sshConfig, '-O', 'check', 'gl-login']);
    return { status: 255 };
  });
  assert.equal(calls, 1);
});

test('healthy master is reused after a bounded noninteractive round trip', () => {
  const calls = [];
  recoverSshConnection(options, (_file, args, settings) => {
    calls.push(args);
    assert.equal(args[1], options.sshConfig);
    assert.ok(settings.timeout <= 10000);
    assert.deepEqual(settings.stdio, ['ignore', 'pipe', 'pipe']);
    return { status: 0 };
  });
  assert.equal(calls.length, 2);
  assert.equal(calls[1].at(-1), 'true');
  assert.ok(calls[1].includes('BatchMode=yes'));
  assert.ok(calls[1].includes('ControlMaster=no'));
  assert.ok(!calls.some(args => args.includes('exit')));
});

test('dead transport is reset before the remote operation, which runs exactly once', () => {
  for (const failure of [{ error: { code: 'ETIMEDOUT' } }, { status: 255 }]) {
    const calls = [];
    const result = runRemote(options, 'sbatch example.sh', (_file, args, settings) => {
      calls.push(args);
      if (args.includes('-O')) return { status: 0 };
      if (args.at(-1) === 'true') return failure;
      assert.deepEqual(calls.slice(0, 3).map(args => args.at(-1)), ['gl-login', 'true', 'gl-login']);
      assert.ok(calls[2].includes('exit'));
      assert.ok(args.includes('ServerAliveInterval=15'));
      assert.equal(settings.timeout, 120000);
      const marker = args.at(-1).match(/GLDEV_[a-f0-9]+/)[0];
      return { status: 0, stdout: `${marker}_BEGIN\n12345\n${marker}_END\n` };
    });
    assert.equal(result.body, '12345');
    assert.equal(calls.filter(args => args.at(-1).includes('sbatch')).length, 1);
  }
});

test('ambiguous failures preserve the master; failed reset prevents remote operations', () => {
  for (const failure of [{ status: 1 }, { signal: 'SIGINT', status: null }, { error: { code: 'ENOENT' } }]) {
    const calls = [];
    assert.throws(() => recoverSshConnection(options, (_file, args) => {
      calls.push(args);
      return calls.length === 1 ? { status: 0 } : failure;
    }), /preserved/);
    assert.equal(calls.length, 2);
  }
  let calls = 0;
  assert.throws(() => runRemote(options, 'scancel 123', () => {
    calls++;
    return calls === 1 ? { status: 0 } : calls === 2
      ? { error: { code: 'ETIMEDOUT' } } : { status: 255 };
  }), /Could not reset/);
  assert.equal(calls, 3);
});

test('timeout after sending a remote operation never replays it or closes the master', () => {
  const calls = [];
  assert.throws(() => runRemote(options, 'scancel 123', (_file, args) => {
    calls.push(args);
    return calls.length <= 2 ? { status: 0 } : { error: { code: 'ETIMEDOUT' } };
  }), { code: 'TIMEOUT' });
  assert.equal(calls.length, 3);
  assert.ok(!calls.some(args => args.includes('exit')));
});

test('master disappearing during the probe is treated as recovered', () => {
  let calls = 0;
  recoverSshConnection(options, () => {
    calls++;
    if (calls === 1) return { status: 0 };
    if (calls === 2) return { error: { code: 'ETIMEDOUT' } };
    return { status: 255, stderr: 'Control socket connect(/tmp/cm-test): No such file or directory\n' };
  });
  assert.equal(calls, 3);
});

test('compute authentication recovers its own stale master before reuse', () => {
  const calls = [];
  prepareComputeSsh({ ...options, node: 'gl1502' }, {
    files: { lstatSync: () => { throw Object.assign(new Error('absent'), { code: 'ENOENT' }); } },
    execute: (_file, args) => {
      calls.push(args);
      if (args.includes('-G')) return { status: 0, stdout: 'hostname gl1502\ncontrolmaster auto\ncontrolpath /tmp/cm-test\ncontrolpersist 1800\n' };
      if (args.at(-1) === 'true') return { error: { code: 'ETIMEDOUT' } };
      if (args.includes('-MNf')) {
        assert.ok(calls.some(args => args.includes('exit') && args.at(-1) === 'gl-compute'));
        assert.ok(args.includes('ServerAliveInterval=15'));
      }
      return { status: 0 };
    },
    remote: () => ({ body: 'gl1502' }),
  });
  assert.equal(calls.filter(args => args.includes('-MNf')).length, 1);
});
