import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, writeFileSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { createRequire } from 'node:module';
import { main } from '../src/cli.js';
import { readProjectPath, openProject } from '../src/open.js';
const require = createRequire(import.meta.url);
const testEnvironment = require('./fixtures/environment.cjs');
const { getProjectPath } = require('../vscode-extension/open-project.cjs');
const { buildRequest, runWslConnect } = require('../vscode-extension/wsl-connect.cjs');

function configFile(t, update = {}) {
  const directory = mkdtempSync(join(tmpdir(), 'gl-open-'));
  t.after(() => rmSync(directory, { recursive: true, force: true }));
  const path = join(directory, 'config.json');
  writeFileSync(path, JSON.stringify({ account: 'example', projectPath: '/home/example/project', ...update }));
  return path;
}

test('project path resolution uses explicit override, then JSON, and validates before operations', t => {
  const path = configFile(t);
  assert.equal(readProjectPath(path), '/home/example/project');
  assert.equal(readProjectPath(path + '.missing', '/other/project'), '/other/project');
  assert.equal(readProjectPath(configFile(t, { projectPath: undefined })), null);
  for (const projectPath of ['relative', '~/project', '//server/path', '/a\nb', '/a\\b', '']) {
    assert.throws(() => readProjectPath(path, projectPath));
  }
});

test('launcher sends a new-window remote folder URI as argv, without a shell', () => {
  const result = openProject({ projectPath: '/home/example/a folder/#draft?100%$file' }, {
    execute: (file, args, settings) => {
      assert.equal(file, 'code');
      assert.deepEqual(args, ['--new-window', '--folder-uri', 'vscode-remote://ssh-remote+gl-compute/home/example/a%20folder/%23draft%3F100%25%24file']);
      assert.equal(settings.shell, undefined);
      assert.deepEqual(settings.stdio, ['ignore', 'pipe', 'pipe']);
      return { status: 0 };
    },
  });
  assert.equal(result.requested, true);
});

test('missing VS Code, launch errors and timeout report a window failure', () => {
  for (const result of [{ error: { code: 'ENOENT' } }, { error: { code: 'ETIMEDOUT' } }, { status: 1, stderr: 'Editor failure' }]) {
    assert.throws(() => openProject({ projectPath: '/project' }, { execute: () => result }), { code: 'VSCODE_OPEN_FAILED' });
  }
});

test('standalone open invokes only the editor, and dry-run invokes nothing', async t => {
  const config = configFile(t);
  const output = [];
  let opens = 0;
  const dependencies = {
    runConnect: () => assert.fail('open must not allocate'),
    runStop: () => assert.fail('open must not cancel'),
    updateSsh: () => assert.fail('open must not update SSH'),
    prepareSsh: () => assert.fail('open must not prepare SSH'),
    query: () => assert.fail('open must not query'),
    openWindow: options => { opens++; assert.equal(options.projectPath, '/home/example/project'); return { requested: true }; },
    out: text => output.push(text), err: text => assert.fail(text),
  };
  assert.equal(await main(['open', '--config', config, '--json'], dependencies), 0);
  assert.equal(opens, 1);
  assert.equal(JSON.parse(output.pop()).requested, true);
  assert.equal(await main(['open', '--config', config, '--dry-run', '--json'], dependencies), 0);
  assert.equal(opens, 1);
  assert.deepEqual(JSON.parse(output.pop()), { projectPath: '/home/example/project' });
});

test('connect --open performs allocation, SSH update and verification before requesting a window', async t => {
  const config = configFile(t);
  const order = [], output = [];
  const code = await main(['connect', '--config', config, '--open', '--json'], {
    runConnect: async options => { order.push('connect'); assert.equal(options.prepareSsh, true); return { jobId: '12345', ready: true, node: 'gl1504' }; },
    updateSsh: () => { order.push('update'); return { path: '/tmp/config' }; },
    prepareSsh: () => { order.push('verify'); return { ready: true }; },
    openWindow: options => { order.push('open'); assert.equal(options.projectPath, '/home/example/project'); return { requested: true }; },
    out: text => output.push(text), err: () => {},
  });
  assert.equal(code, 0);
  assert.deepEqual(order, ['connect', 'update', 'verify', 'open']);
  assert.equal(JSON.parse(output[0]).window.requested, true);
});

test('pending allocations, failed SSH checks and dry-run cannot open a window', async t => {
  const config = configFile(t);
  for (const state of ['pending', 'auth-failed', 'dry-run']) {
    const code = await main(['connect', '--config', config, '--open', ...(state === 'dry-run' ? ['--dry-run'] : [])], {
      runConnect: async () => { assert.notEqual(state, 'dry-run'); return { jobId: '12345', ready: state !== 'pending', node: 'gl1504' }; },
      updateSsh: () => ({ path: '/tmp/config' }),
      prepareSsh: () => { throw new Error('Authentication failed'); },
      openWindow: () => assert.fail('must not open'), out: () => {}, err: () => {},
    });
    assert.equal(code, state === 'auth-failed' ? 1 : 0);
  }
});

test('missing path is rejected before allocating; window failure retains job and does not retry', async t => {
  const missing = configFile(t, { projectPath: undefined });
  assert.equal(await main(['connect', '--config', missing, '--open'], {
    runConnect: () => assert.fail('missing path must not allocate'), err: () => {},
  }), 2);
  const errors = [];
  let connects = 0;
  assert.equal(await main(['connect', '--config', 'test/fixtures/resources.json', '--open', '--project-path', '/project', '--json'], {
    runConnect: async () => { connects++; return { jobId: '12345', ready: true, node: 'gl1504' }; },
    updateSsh: () => ({ path: '/tmp/config' }), prepareSsh: () => ({ ready: true }),
    openWindow: () => { throw new Error('code missing'); }, out: () => assert.fail('must not print success'), err: text => errors.push(text),
  }), 1);
  assert.equal(connects, 1);
  const error = JSON.parse(errors.at(-1)).error;
  assert.equal(error.code, 'VSCODE_OPEN_FAILED');
  assert.match(error.message, /Job 12345 remains allocated/);
  assert.match(error.message, /Retry gl-dev open/);
});

test('extension prefers shared JSON project path and preserves legacy setting fallback', async () => {
  const vscode = { workspace: { getConfiguration: () => ({ get: (key, fallback) => key === 'projectPath' ? '/legacy' : fallback }) } };
  assert.equal(await getProjectPath(vscode, { loadProjectPath: async () => '/shared' }), '/shared');
  assert.equal(await getProjectPath(vscode, { loadProjectPath: async () => null }), '/legacy');
  await assert.rejects(getProjectPath(vscode, { loadProjectPath: async () => 'relative' }), /projectPath/);
});

test('project bridge uses only open dry-run and validates null/shared project paths', async () => {
  const settings = testEnvironment;
  const request = buildRequest(settings, undefined, { action: 'project' });
  assert.match(request.script, /open --dry-run --json/);
  assert.doesNotMatch(request.script, /--prepare-ssh|connect --json|read -r/);
  for (const projectPath of [null, '/shared', 'relative']) {
    const vscode = { window: { createTerminal: () => ({ show: () => assert.fail('preview should remain hidden') }), onDidCloseTerminal: () => ({ dispose() {} }) } };
    const task = runWslConnect(vscode, settings, { appendLine() {} }, {
      action: 'project', platform: 'win32', ensureRuntime: async settings => settings, prepare: async () => {},
      files: { readFile: async path => path.endsWith('\\exit') ? '0' : JSON.stringify({ projectPath }), rm: async () => {} },
    });
    if (projectPath === 'relative') await assert.rejects(task, /Invalid CLI project/);
    else assert.equal((await task).projectPath, projectPath);
  }
});
