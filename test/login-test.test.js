import test from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { testLogin } from '../src/login-test.js';
import { main } from '../src/cli.js';
const require = createRequire(import.meta.url);
const { buildRequest, runWslConnect } = require('../vscode-extension/wsl-connect.cjs');
const settings = require('./fixtures/environment.cjs');

test('login test only checks remote identity and rejects another authenticated user', () => {
  const options = { host: 'gl-login', timeout: 300, loginUser: 'remoteuser' };
  assert.equal(testLogin(options, { remote: (_options, command) => {
    assert.equal(command, 'id -un'); return { body: 'remoteuser' };
  } }).authenticated, true);
  assert.throws(() => testLogin(options, { remote: () => ({ body: 'localuser' }) }), { code: 'SSH_USER_MISMATCH' });
});

test('CLI login-test preserves JSON errors and never invokes managed job operations', async () => {
  const output = [], errors = [];
  assert.equal(await main(['login-test', '--login-user', 'remoteuser', '--json'], {
    runLoginTest: options => ({ host: options.host, authenticated: true, user: options.loginUser }),
    runConnect: () => assert.fail('no allocation'), managedQuery: () => assert.fail('no queue query'),
    out: text => output.push(JSON.parse(text)), err: text => errors.push(text),
  }), 0);
  assert.equal(output[0].user, 'remoteuser');
  assert.equal(await main(['login-test', '--login-user', 'remoteuser', '--json'], {
    runLoginTest: () => { throw Object.assign(new Error('Timeout'), { code: 'TIMEOUT' }); },
    out: () => assert.fail('must not succeed'), err: text => errors.push(JSON.parse(text)),
  }), 1);
  assert.equal(errors.at(-1).error.code, 'TIMEOUT');
});

test('login bridge opens an authentication terminal and validates exact expected username', async () => {
  const request = buildRequest(settings, undefined, { action: 'login-test', loginUser: 'remoteuser' });
  assert.match(request.script, /login-test --json --timeout 300 --login-user 'remoteuser'/);
  assert.doesNotMatch(request.script, /squeue|sbatch|scancel/);
  let shown = 0;
  const vscode = { window: { createTerminal: () => ({ show: () => shown++ }), onDidCloseTerminal: () => ({ dispose() {} }) } };
  const result = await runWslConnect(vscode, settings, { appendLine() {} }, {
    platform: 'win32', request, prepare: async () => {}, files: {
      readFile: async name => name.endsWith('\\exit') ? '0' : JSON.stringify({ host: 'gl-login', user: 'remoteuser', authenticated: true }), rm: async () => {},
    },
  });
  assert.equal(shown, 1); assert.equal(result.authenticated, true);
});
