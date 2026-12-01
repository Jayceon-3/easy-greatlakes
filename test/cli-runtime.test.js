import test from 'node:test';
import assert from 'node:assert/strict';
import * as fs from 'node:fs/promises';
import { mkdtempSync, rmSync, writeFileSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { spawnSync } from 'node:child_process';
import { createRequire } from 'node:module';
const require = createRequire(import.meta.url);
const { loadBundle, installBundle, verifyInstallation, checkDependencies, DEPENDENCY_CHECK, ensureRuntime } = require('../vscode-extension/cli-runtime.cjs');
const { buildRequest } = require('../vscode-extension/wsl-connect.cjs');
const { frozenSettings } = require('../vscode-extension/environment.cjs');

function fixture(t) {
  const root = mkdtempSync(join(tmpdir(), 'gl-runtime-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  return root;
}

test('bundle matches extension version; concurrent installation is atomic and reuses complete contents', async t => {
  const root = fixture(t);
  const bundle = await loadBundle();
  assert.equal(bundle.manifest.version, require('../vscode-extension/package.json').version);
  const parent = join(root, "home with 'quote", 'cli');
  const [first, second] = await Promise.all([installBundle(parent, bundle), installBundle(parent, bundle)]);
  assert.equal(first, second);
  assert.equal(await verifyInstallation(first, bundle), true);
  assert.equal(await fs.readFile(join(first, 'LICENSE'), 'utf8'), await fs.readFile(new URL('../LICENSE', import.meta.url), 'utf8'));
  assert.equal(JSON.parse(await fs.readFile(join(first, 'package.json'), 'utf8')).license, 'MIT');
  assert.equal((await fs.readdir(parent)).length, 1, 'staging directories were cleaned');
  assert.equal(await installBundle(parent, bundle), first);
  await fs.writeFile(join(first, 'LICENSE'), 'changed license');
  assert.equal(await verifyInstallation(first, bundle), false, 'license is covered by runtime integrity verification');
});

test('bundled CLI runs real first-use configure/status with no source checkout or personal data', async t => {
  const root = fixture(t);
  const bundle = await loadBundle();
  const directory = await installBundle(join(root, 'managed-cli'), bundle);
  const isolated = join(root, 'data');
  const run = args => {
    const output = join(root, 'output');
    const result = spawnSync('/bin/bash', ['-c', 'output=$1; shift; node "$@" > "$output"', 'bash', output, join(directory, 'bin/gl-dev.js'), ...args], {
      encoding: 'utf8', cwd: directory, env: { ...process.env, EASY_GREATLAKES_DATA_DIR: isolated }, timeout: 5000,
    });
    assert.equal(result.status, 0, result.stderr);
    return JSON.parse(readFileSync(output, 'utf8'));
  };
  const initial = run(['configure', '--snapshot', '--json']);
  assert.equal(initial.source.kind, 'defaults');
  assert.equal(initial.config.account, '');
  assert.equal(initial.savePath, join(isolated, 'config.json'));
  const payload = join(root, 'payload.json');
  writeFileSync(payload, JSON.stringify({ revision: initial.revision, config: { ...initial.config, account: 'test_class', projectPath: '/home/remote/project' } }));
  assert.equal(run(['configure', '--apply-file', payload, '--json']).saved, true);
  assert.equal(run(['connect', '--dry-run', '--json']).account, 'test_class');
  assert.equal(run(['status', '--json']).state, 'NO_MANAGED_JOB');
});

test('copy interruption never activates a partial runtime, and retry succeeds', async t => {
  const root = fixture(t), bundle = await loadBundle();
  let writes = 0;
  await assert.rejects(installBundle(root, bundle, { files: { ...fs, writeFile: async (...args) => {
    if (++writes === 2) throw new Error('simulated lost file share');
    return fs.writeFile(...args);
  } } }), /lost file share/);
  assert.deepEqual(await fs.readdir(root), []);
  assert.equal(await verifyInstallation(await installBundle(root, bundle), bundle), true);
});

test('modified runtimes are rejected and source bundle corruption fails before installation', async t => {
  const root = fixture(t), bundle = await loadBundle();
  const directory = await installBundle(join(root, 'installed'), bundle);
  await fs.writeFile(join(directory, 'src/cli.js'), 'modified');
  assert.equal(await verifyInstallation(directory, bundle), false);
  await assert.rejects(installBundle(join(root, 'installed'), bundle), /incomplete or modified/);
  const copy = join(root, 'bundle');
  await fs.cp(new URL('../vscode-extension/cli-bundle', import.meta.url), copy, { recursive: true });
  await fs.writeFile(join(copy, 'bin/gl-dev.js'), 'damaged');
  await assert.rejects(loadBundle(copy), /damaged/);
});

test('dependency check runs in the selected interactive WSL shell and fails closed', async () => {
  const settings = frozenSettings({ wslDistribution: 'Debian', wslUser: 'localuser' });
  await checkDependencies(settings, async (file, args, options) => {
    assert.equal(file, 'wsl.exe');
    assert.deepEqual(args.slice(0, 7), ['--distribution', 'Debian', '--user', 'localuser', '--exec', 'bash', '-ic']);
    assert.ok(options.timeout <= 20000);
    return { stdout: 'bash startup banner\nGL_RUNTIME_READY\n' };
  });
  for (const message of ['Missing WSL dependency: node', 'Missing WSL dependency: ssh', 'Missing WSL dependency: flock', 'WSL requires Node.js >=20; found 18']) {
    await assert.rejects(checkDependencies(settings, async () => { throw { stderr: message }; }), error => error.message.includes(message));
  }
  await assert.rejects(checkDependencies(settings, async () => ({ stdout: '' })), /did not finish/);
});

test('runtime bootstrap uses WSL user home and packaged version, ignoring the old repository setting', async t => {
  const root = fixture(t);
  const settings = frozenSettings({ wslDistribution: 'Debian', wslUser: 'localuser', wslHome: '/srv/local home',
    wslRepositoryPath: '/never/executed/old-checkout', dataDirectory: '/tmp/test-data' });
  const map = name => join(root, name.replace(/^\\\\wsl\.localhost\\Debian\\/, '').replaceAll('\\', '/'));
  const files = Object.fromEntries(['mkdir', 'lstat', 'readFile', 'writeFile', 'rm'].map(method => [method, (name, ...args) => fs[method](map(name), ...args)]));
  files.rename = (from, to) => fs.rename(map(from), map(to));
  const runtime = await ensureRuntime(settings, { appendLine() {} }, {
    files, execute: async () => ({ stdout: 'GL_RUNTIME_READY\n' }),
  });
  assert.ok(runtime.get('cliDirectory').startsWith('/srv/local home/.local/share/easy-greatlakes/cli/' + require('../vscode-extension/package.json').version + '-'));
  assert.match(runtime.get('cliDirectory'), /-[a-f0-9]{64}$/);
  const request = buildRequest(runtime, undefined, { action: 'status' });
  assert.ok(request.script.includes(runtime.get('cliDirectory')));
  assert.ok(!request.script.includes('/never/executed'));
  assert.equal(runtime.get('dataDirectory'), '/tmp/test-data');
  let writes = 0;
  await assert.rejects(ensureRuntime(settings, { appendLine() {} }, {
    files: { mkdir: () => writes++ }, execute: async () => { throw new Error('Missing Node.js'); },
  }), /Missing Node/);
  assert.equal(writes, 0);
});
