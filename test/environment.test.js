import test from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
const require = createRequire(import.meta.url);
const { resolveEnvironment, frozenSettings, environmentValues } = require('../vscode-extension/environment.cjs');
const { buildRequest, createConnectProject } = require('../vscode-extension/wsl-connect.cjs');
const { getProjectPath } = require('../vscode-extension/open-project.cjs');

test('discovers default WSL distribution, local user and home without SSH', async () => {
  const settings = await resolveEnvironment(frozenSettings({}), { platform: 'win32', execute: async (file, args, options) => {
    assert.equal(file, 'wsl.exe');
    assert.deepEqual(args.slice(0, 3), ['--exec', 'sh', '-c']);
    assert.ok(!args.includes('--user'));
    assert.ok(!args.at(-1).includes('ssh'));
    assert.equal(options.timeout, 15000);
    return { stdout: 'Debian\r\nalice\r\n/home/alice\r\n' };
  } });
  assert.deepEqual(environmentValues(settings), {
    wslDistribution: 'Debian', wslUser: 'alice', dataDirectory: '',
  });
  assert.equal(settings.get('wslHome'), '/home/alice');
  assert.equal(settings.scope.wslDistribution, '', 'raw settings scope remains available to status invalidation');
});

test('explicit machine settings win; partial settings probe the chosen local user', async () => {
  const values = { wslDistribution: 'Custom', wslUser: 'localuser', dataDirectory: '/tmp/isolated' };
  const settings = await resolveEnvironment(frozenSettings(values), { platform: 'win32', execute: async (_file, args) => {
    assert.deepEqual(args.slice(0, 4), ['--distribution', 'Custom', '--user', 'localuser']);
    return { stdout: 'Custom\nlocaluser\n/srv/local home\n' };
  } });
  assert.equal(settings.get('cliDirectory'), '/srv/local home/.local/share/easy-greatlakes/cli');
  assert.equal(settings.get('dataDirectory'), '/tmp/isolated');
  await resolveEnvironment(settings, { execute: () => assert.fail('complete environment must not be probed') });
  const request = buildRequest(settings);
  assert.match(request.script, /EASY_GREATLAKES_DATA_DIR='\/tmp\/isolated' node/);
  assert.doesNotMatch(request.script, /ssh -l|--account/);
});

test('invalid settings, failed discovery and malformed output stop before launcher creation', async () => {
  await assert.rejects(resolveEnvironment(frozenSettings({ wslUser: '-root' }), {
    execute: () => assert.fail('invalid settings must not execute'),
  }), /wslUser/);
  await assert.rejects(resolveEnvironment(frozenSettings({}), { platform: 'win32', execute: async () => { throw new Error('WSL missing'); } }), /WSL missing/);
  await assert.rejects(resolveEnvironment(frozenSettings({}), { platform: 'win32', execute: async () => ({ stdout: 'Debian\nalice\nrelative\n' }) }), /home directory/);
});

test('isolated project prompt does not read or overwrite the normal fallback project', async () => {
  let updates = 0;
  const vscode = {
    workspace: { getConfiguration: () => ({ get: (key, fallback) => ({ dataDirectory: '/tmp/test', projectPath: '/normal/project' })[key] ?? fallback, update: () => updates++ }) },
    window: { showInputBox: async () => '/test/project' },
  };
  assert.equal(await getProjectPath(vscode, { loadProjectPath: async () => null }), '/test/project');
  assert.equal(updates, 0);
});

test('Stop Waiting during discovery cannot start first-use setup or job operations', async () => {
  let finish;
  const run = createConnectProject({
    extensions: { getExtension: () => ({}) },
    workspace: { getConfiguration: () => frozenSettings({}) },
    window: { showErrorMessage() {} },
  }, { appendLine() {} }, {
    resolve: () => new Promise(resolve => { finish = resolve; }),
    ensureConfiguration: () => assert.fail('cancelled discovery must not continue'),
  });
  const task = run();
  run.cancel();
  await task;
  finish(frozenSettings({}));
  await new Promise(resolve => setImmediate(resolve));
});

test('manifest has no personal defaults and ships an unconfigured example only', async () => {
  const { readFileSync } = await import('node:fs');
  const manifest = JSON.parse(readFileSync('vscode-extension/package.json', 'utf8'));
  for (const key of ['wslDistribution', 'wslUser', 'dataDirectory']) {
    assert.equal(manifest.contributes.configuration.properties['greatLakes.' + key].default, '');
  }
  assert.equal(manifest.contributes.configuration.properties['greatLakes.wslRepositoryPath'], undefined);
  assert.equal(JSON.parse(readFileSync('gl-dev.config.example.json', 'utf8')).account, '');
});
