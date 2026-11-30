import test from 'node:test';
import assert from 'node:assert/strict';
import * as fs from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { spawnSync } from 'node:child_process';
import { loadConfiguration, inspectConfiguration, saveConfiguration, userConfigPath } from '../src/config.js';
import { readConnectConfig } from '../src/connect.js';
import { readProjectPath } from '../src/open.js';
import { createRequire } from 'node:module';
const require = createRequire(import.meta.url);
const testEnvironment = require('./fixtures/environment.cjs');
const { buildRequest } = require('../vscode-extension/wsl-connect.cjs');
const resources = { account: 'user_class', partition: 'spgpu', gpus: 2, cpus: 8, memory: '48G', time: '01:00:00', projectPath: '/home/example/project' };

function fixture(t) {
  const root = fs.mkdtempSync(join(tmpdir(), 'gl-config-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const home = join(root, 'home'), cwd = join(root, 'repo');
  fs.mkdirSync(home); fs.mkdirSync(cwd);
  const repoPath = join(cwd, 'gl-dev.config.json'), userPath = userConfigPath(home), explicit = join(root, 'explicit.json');
  const put = (path, value) => { fs.mkdirSync(join(path, '..'), { recursive: true }); fs.writeFileSync(path, JSON.stringify(value)); };
  return { root, home, cwd, repoPath, userPath, explicit, put };
}

test('select one config in order: explicit, user, repository, then built-ins', t => {
  const f = fixture(t);
  assert.deepEqual(loadConfiguration(f).source, { kind: 'defaults', path: null });
  f.put(f.repoPath, { account: 'repo_class', cpus: 32, projectPath: '/repo' });
  assert.equal(loadConfiguration(f).source.kind, 'repository');
  f.put(f.userPath, { account: 'user_class' });
  const selected = inspectConfiguration(f);
  assert.equal(selected.source.path, f.userPath);
  assert.equal(selected.config.account, 'user_class');
  assert.equal(selected.config.cpus, 4); // Do not inherit repository's 32 CPUs.
  assert.equal(selected.config.projectPath, null); // Do not inherit repository project.
  f.put(f.explicit, { account: 'explicit_class' });
  assert.equal(inspectConfiguration({ ...f, configPath: f.explicit }).config.account, 'explicit_class');
  assert.equal(loadConfiguration({ ...f, configPath: f.explicit }).source.kind, 'explicit');
});

test('invalid or unreadable high-priority files never silently fall back', t => {
  const f = fixture(t); f.put(f.repoPath, resources);
  for (const raw of ['{bad', 'null', '[]', '"text"']) {
    fs.mkdirSync(join(f.userPath, '..'), { recursive: true });
    fs.writeFileSync(f.userPath, raw);
    assert.throws(() => loadConfiguration(f), error => error.message.includes(f.userPath));
  }
  assert.throws(() => loadConfiguration({ ...f, configPath: f.explicit }), { code: 'ENOENT' });
  assert.throws(() => loadConfiguration({ ...f, files: { readFileSync: () => { throw Object.assign(new Error('denied'), { code: 'EACCES' }); } } }), { code: 'EACCES' });
  fs.unlinkSync(f.userPath);
  fs.symlinkSync(join(f.root, 'missing-target'), f.userPath);
  assert.throws(() => loadConfiguration(f), /symlink target is missing/);
  assert.throws(() => loadConfiguration({ ...f, configPath: '' }), /nonempty/);
});

test('saving defaults targets user config, keeps repository untouched and creates a private backup', t => {
  const f = fixture(t); f.put(f.repoPath, { account: 'repo_class' });
  const before = fs.readFileSync(f.repoPath, 'utf8');
  const result = saveConfiguration(resources, f);
  assert.equal(result.path, f.userPath);
  assert.equal(result.backupPath, null);
  assert.deepEqual(inspectConfiguration(f).config, resources);
  assert.equal(fs.statSync(f.userPath).mode & 0o777, 0o600);
  const original = fs.readFileSync(f.userPath, 'utf8');
  const next = saveConfiguration({ ...resources, cpus: 12 }, { ...f, expectedText: original });
  assert.equal(fs.readFileSync(next.backupPath, 'utf8'), original);
  assert.equal(fs.statSync(next.backupPath).mode & 0o777, 0o600);
  assert.equal(fs.readFileSync(f.repoPath, 'utf8'), before);
  assert.equal(inspectConfiguration(f).config.cpus, 12);
});

test('invalid inputs, stale edits and failed atomic replacement preserve previous config', t => {
  const f = fixture(t); saveConfiguration(resources, f);
  const original = fs.readFileSync(f.userPath, 'utf8');
  for (const update of [{ gpus: 0 }, { projectPath: 'relative' }, { password: 'must-not-save' }]) {
    assert.throws(() => saveConfiguration({ ...resources, ...update }, f));
    assert.equal(fs.readFileSync(f.userPath, 'utf8'), original);
  }
  assert.throws(() => saveConfiguration(resources, { ...f, expectedText: 'outdated contents' }), /changed during editing/);
  assert.throws(() => saveConfiguration({ ...resources, cpus: 16 }, {
    ...f, files: { ...fs, renameSync: () => { throw new Error('simulated write failure'); } },
  }), /simulated write failure/);
  assert.equal(fs.readFileSync(f.userPath, 'utf8'), original);
  assert.ok(!fs.readdirSync(join(f.userPath, '..')).some(path => path.endsWith('.tmp')));
});

test('save supports explicit destination and rejects concurrent writers and symlink targets', t => {
  const f = fixture(t);
  const explicit = saveConfiguration(resources, { ...f, configPath: f.explicit });
  assert.equal(explicit.path, f.explicit);
  assert.equal(fs.existsSync(f.userPath), false);
  const guard = fs.openSync(f.explicit + '.lock', 'a');
  try {
    assert.equal(spawnSync('flock', ['--nonblock', '3'], { stdio: ['ignore', 'pipe', 'pipe', guard] }).status, 0);
    assert.throws(() => saveConfiguration(resources, { ...f, configPath: f.explicit }), /another process/);
  } finally { fs.closeSync(guard); }
  const link = join(f.root, 'link.json'); fs.symlinkSync(f.explicit, link);
  assert.throws(() => saveConfiguration(resources, { ...f, configPath: link }), /symlink/);
  assert.deepEqual(JSON.parse(fs.readFileSync(f.explicit, 'utf8')), resources);
});

test('CLI and extension launchers read the same user resources and project path', t => {
  const f = fixture(t); f.put(f.repoPath, { account: 'repo_class', projectPath: '/repo' });
  saveConfiguration(resources, f);
  // Link the real CLI into an isolated checkout; use an isolated HOME so no
  // personal settings or files are read or written during tests.
  fs.mkdirSync(join(f.cwd, 'bin'));
  const entry = join(process.cwd(), 'bin/gl-dev.js');
  fs.symlinkSync(entry, join(f.cwd, 'bin/gl-dev.js'));
  const run = args => {
    const destination = join(f.root, 'stdout.json');
    const result = spawnSync('/bin/bash', ['-c', 'output=$1; cd -- "$2" || exit 1; shift 2; node "$@" > "$output"', 'gl-config-test', destination, f.cwd, entry, ...args], { env: { ...process.env, HOME: f.home }, encoding: 'utf8', stdio: ['inherit', 'pipe', 'pipe'], timeout: 5000 });
    assert.equal(result.status, 0, result.stderr);
    return JSON.parse(fs.readFileSync(destination, 'utf8'));
  };
  assert.deepEqual(run(['config', '--json']), { source: { kind: 'user', path: f.userPath }, config: resources });
  assert.equal(run(['connect', '--dry-run', '--json']).gpus, 2);
  assert.equal(run(['connect', '--dry-run', '--json', '--gpus', '3']).gpus, 3);
  assert.equal(run(['open', '--dry-run', '--json']).projectPath, resources.projectPath);
  assert.equal(run(['config', '--config', f.repoPath, '--json']).source.kind, 'explicit');
  assert.equal(run(['connect', '--config', f.repoPath, '--dry-run', '--json']).account, 'repo_class');
  const before = fs.readFileSync(f.userPath, 'utf8');
  for (const action of ['config', 'project']) {
    const request = buildRequest({ get: (key, fallback) => key === 'cliDirectory' ? f.cwd : testEnvironment.get(key, fallback) }, undefined, { action });
    const temp = request.scriptPath.slice(0, -'/run.sh'.length);
    t.after(() => fs.rmSync(temp, { recursive: true, force: true }));
    const result = spawnSync('/bin/bash', ['-c', request.script], { env: { ...process.env, HOME: f.home }, encoding: 'utf8', timeout: 5000 });
    assert.equal(result.status, 0, result.stderr);
    const values = JSON.parse(fs.readFileSync(`${temp}/result.json`, 'utf8'));
    assert.equal(action === 'config' ? values.gpus : values.projectPath, action === 'config' ? resources.gpus : resources.projectPath);
  }
  assert.equal(fs.readFileSync(f.userPath, 'utf8'), before);
  assert.equal(readConnectConfig(f.userPath).gpus, 2);
  assert.equal(readProjectPath(f.userPath), resources.projectPath);
});
