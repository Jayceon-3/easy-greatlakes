import test from 'node:test';
import assert from 'node:assert/strict';
import * as fs from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { spawnSync } from 'node:child_process';
import { createRequire } from 'node:module';
const require = createRequire(import.meta.url);
const { buildRequest } = require('../vscode-extension/wsl-connect.cjs');
const machine = require('./fixtures/environment.cjs');
const cli = new URL('../bin/gl-dev.js', import.meta.url).pathname;
const configModule = new URL('../src/config.js', import.meta.url).href;
const config = { account: 'my_class', partition: 'spgpu', gpus: 1, cpus: 4, memory: '24G', time: '03:00:00' };

test('isolated CLI starts empty, saves separately, and never selects normal configuration/state', t => {
  const root = fs.mkdtempSync(join(tmpdir(), 'gl-isolation-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const normal = join(root, 'normal'), isolated = join(root, 'new user');
  const repo = join(root, 'repo'); fs.mkdirSync(repo);
  fs.mkdirSync(join(normal, '.config/easy-greatlakes'), { recursive: true });
  const normalPath = join(normal, '.config/easy-greatlakes/config.json');
  fs.writeFileSync(normalPath, JSON.stringify(config));
  fs.writeFileSync(join(repo, 'gl-dev.config.json'), JSON.stringify({ ...config, account: 'repo_class' }));
  const env = { ...process.env, EASY_GREATLAKES_DATA_DIR: isolated };
  const invoke = (args, extra = {}) => {
    const output = join(root, 'stdout'), errors = join(root, 'stderr');
    const result = spawnSync('/bin/bash', ['-c', 'output=$1; errors=$2; shift 2; node "$@" > "$output" 2> "$errors"', 'bash', output, errors, ...args], {
      cwd: repo, encoding: 'utf8', env, ...extra,
    });
    return { ...result, stdout: fs.readFileSync(output, 'utf8'), stderr: fs.readFileSync(errors, 'utf8') };
  };
  const run = (args, extra = {}) => {
    const result = invoke(args, extra);
    assert.equal(result.status, 0, result.stderr);
    return JSON.parse(result.stdout);
  };
  const snapshot = run([cli, 'configure', '--snapshot', '--json']);
  assert.equal(snapshot.source.kind, 'defaults');
  assert.equal(snapshot.config.account, '');
  assert.equal(snapshot.savePath, join(isolated, 'config.json'));
  const firstConnect = invoke([cli, 'connect', '--json']);
  assert.equal(firstConnect.status, 1);
  assert.equal(JSON.parse(firstConnect.stderr).error.code, 'CONFIGURATION_REQUIRED');
  // Another profile already owns a job: the empty profile must not query it.
  const daily = join(root, 'daily-profile');
  const stateModule = new URL('../src/state.js', import.meta.url).href;
  run(['--input-type=module', '-e', `import {withStateLock,saveState} from ${JSON.stringify(stateModule)};
    await withStateLock({host:'gl-login'}, path => saveState(path, {version:1,phase:'active',name:'gldev-'+'a'.repeat(24),jobId:'12345',createdAt:1}));
    console.log('{}');`], { env: { ...env, EASY_GREATLAKES_DATA_DIR: daily } });
  const dailyState = join(daily, 'state');
  const jobFile = join(dailyState, fs.readdirSync(dailyState).find(name => name.endsWith('.json')));
  const beforeJob = fs.readFileSync(jobFile, 'utf8');
  // Local status with no isolated job returns before making any SSH connection.
  assert.equal(run([cli, 'status', '--json']).state, 'NO_MANAGED_JOB');
  assert.ok(fs.existsSync(join(isolated, 'state')));
  assert.equal(fs.readFileSync(jobFile, 'utf8'), beforeJob);
  const payload = join(root, 'payload.json');
  fs.writeFileSync(payload, JSON.stringify({ config, revision: snapshot.revision }));
  assert.equal(run([cli, 'configure', '--apply-file', payload, '--json']).saved, true);
  assert.equal(run([cli, 'configure', '--snapshot', '--json']).source.kind, 'user');
  assert.equal(run([cli, 'connect', '--dry-run', '--json']).account, config.account);
  const normalEnv = { ...process.env }; delete normalEnv.EASY_GREATLAKES_DATA_DIR;
  const normalRead = run(['--input-type=module', '-e', `import {loadConfiguration} from ${JSON.stringify(configModule)}; console.log(JSON.stringify(loadConfiguration({home:${JSON.stringify(normal)},cwd:${JSON.stringify(repo)}})));`], { env: normalEnv });
  assert.equal(normalRead.source.kind, 'user');
  assert.equal(fs.readFileSync(normalPath, 'utf8'), JSON.stringify(config));
  assert.equal(fs.existsSync(join(normal, '.local')), false);
  const invalid = invoke([cli, 'configure', '--snapshot', '--json'], { env: { ...env, EASY_GREATLAKES_DATA_DIR: 'relative' } });
  assert.notEqual(invalid.status, 0);
});

test('every extension action carries isolation, including resource reads and status/stop', () => {
  const settings = { get: (key, fallback) => key === 'dataDirectory' ? "/tmp/new user/'quote $(literal)" : machine.get(key, fallback) };
  for (const action of ['connect', 'status', 'stop', 'config', 'project', 'configure-read', 'configure-check', 'configure-save']) {
    const request = buildRequest(settings, undefined, { action, expectedJobId: '12345', payload: {} });
    assert.match(request.script, /EASY_GREATLAKES_DATA_DIR=/);
    assert.ok(request.script.includes("'\"'\"'"));
  }
  assert.match(buildRequest(machine).script, /env -u EASY_GREATLAKES_DATA_DIR node/);
});
