import test from 'node:test';
import assert from 'node:assert/strict';
import * as fs from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { main } from '../src/cli.js';
import { configure } from '../src/configure.js';
import { loadConfiguration, saveConfiguration, userConfigPath } from '../src/config.js';

const resources = { account: 'new_class', partition: 'spgpu', gpus: 1, cpus: 8, memory: '24G', time: '01:00:00', projectPath: '/home/remote/project' };
function fixture(t, answers = []) {
  const root = fs.mkdtempSync(join(tmpdir(), 'gl-first-run-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const home = join(root, 'home'), cwd = join(root, 'repo');
  fs.mkdirSync(home); fs.mkdirSync(cwd);
  const target = userConfigPath(home);
  const calls = { configure: 0, connects: [], output: [], errors: [] };
  const options = { home, cwd };
  const dependencies = {
    interactive: true,
    loadConfig: opts => loadConfiguration({ ...options, ...opts }),
    runConfigure: async (opts, io) => {
      calls.configure++;
      return configure({ ...options, ...opts }, { ...io, prompts: () => ({
        ask: async () => {
          assert.ok(answers.length, 'Unexpected configuration prompt');
          const answer = answers.shift();
          if (answer instanceof Error) throw answer;
          return typeof answer === 'function' ? answer() : answer;
        }, close() {},
      }) });
    },
    runConnect: async opts => { calls.connects.push(opts); return { jobId: '12345', state: 'PENDING', ready: false }; },
    updateSsh: () => assert.fail('must not update SSH'), prepareSsh: () => assert.fail('must not authenticate'),
    openWindow: () => assert.fail('must not open a window'),
    out: text => calls.output.push(text), err: text => calls.errors.push(text),
  };
  return { root, home, cwd, target, options, calls, dependencies };
}

test('first interactive connect saves defaults before continuing and subsequent connects skip setup', async t => {
  const f = fixture(t, ['1', 'new_class', '4', '8', '6', '01:00:00', '7', resources.projectPath, 's', 'y']);
  const connect = f.dependencies.runConnect;
  f.dependencies.runConnect = async opts => {
    assert.deepEqual(JSON.parse(fs.readFileSync(f.target, 'utf8')), resources, 'must persist before connecting');
    assert.equal(fs.existsSync(join(f.cwd, 'gl-dev.config.json')), false);
    return connect(opts);
  };
  assert.equal(await main(['connect', '--open', '--no-wait'], f.dependencies), 0);
  assert.equal(f.calls.configure, 1);
  assert.equal(f.calls.connects.length, 1);
  assert.equal(f.calls.connects[0].config.cpus, 8);
  assert.equal(f.calls.connects[0].projectPath, resources.projectPath);
  assert.equal(await main(['connect', '--no-wait'], f.dependencies), 0);
  assert.equal(f.calls.configure, 1);
  assert.equal(f.calls.connects.length, 2);
});

test('connection flags override saved defaults without becoming persistent defaults', async t => {
  const f = fixture(t, ['1', 'new_class', 's', 'y']);
  assert.equal(await main(['connect', '--gpus', '2', '--time', '00:30:00'], f.dependencies), 0);
  const saved = JSON.parse(fs.readFileSync(f.target, 'utf8'));
  assert.equal(saved.gpus, 1); assert.equal(saved.time, '03:00:00');
  assert.equal(f.calls.connects[0].config.gpus, 2);
  assert.equal(f.calls.connects[0].config.time, '00:30:00');
});

test('cancel and interruption during first-use setup do not save or start any connection', async t => {
  for (const [answers, expected] of [[['1', 'new_class', 'q'], 0], [[Object.assign(new Error('cancelled'), { name: 'AbortError' })], 130]]) {
    const f = fixture(t, answers);
    assert.equal(await main(['connect'], f.dependencies), expected);
    assert.equal(fs.existsSync(join(f.home, '.config')), false);
    assert.equal(f.calls.connects.length, 0);
  }
});

test('failed setup saves and concurrent file creation prevent connection and retain existing data', async t => {
  const f = fixture(t, ['1', 'new_class', 's', () => { saveConfiguration(resources, f.options); return 'y'; }]);
  assert.equal(await main(['connect'], f.dependencies), 1);
  assert.equal(f.calls.connects.length, 0);
  assert.deepEqual(JSON.parse(fs.readFileSync(f.target, 'utf8')), resources);
  assert.match(f.calls.errors.at(-1), /changed during editing/);
  const failed = fixture(t);
  failed.dependencies.runConfigure = async () => { throw new Error('Disk failure'); };
  assert.equal(await main(['connect'], failed.dependencies), 1);
  assert.equal(failed.calls.connects.length, 0);
  assert.equal(fs.existsSync(failed.target), false);
  assert.match(failed.calls.errors.at(-1), /Disk failure/);
});

test('non-interactive and JSON first-use connect fail with setup instructions without prompting or writing', async t => {
  for (const [args, interactive] of [[['connect'], false], [['connect', '--json'], true], [['connect', '--json', '--account', 'new_class'], false]]) {
    const f = fixture(t); f.dependencies.interactive = interactive;
    assert.equal(await main(args, f.dependencies), 1);
    assert.equal(f.calls.configure, 0); assert.equal(f.calls.connects.length, 0);
    assert.equal(fs.existsSync(join(f.home, '.config')), false);
    if (args.includes('--json')) assert.equal(JSON.parse(f.calls.errors[0]).error.code, 'CONFIGURATION_REQUIRED');
    else assert.match(f.calls.errors[0], /configure.*interactive WSL terminal/);
  }
});

test('dry-run stays read-only, and invalid options fail before any first-use setup', async t => {
  const f = fixture(t);
  assert.equal(await main(['connect', '--account', 'preview_class', '--dry-run', '--json'], f.dependencies), 0);
  assert.equal(JSON.parse(f.calls.output[0]).account, 'preview_class');
  for (const args of [['connect', '--gpus', '0'], ['connect', '--memory', '24GB'], ['connect', '--poll-interval', '1'], ['connect', '--project-path', 'relative']]) {
    assert.equal(await main(args, f.dependencies), 2);
  }
  assert.equal(f.calls.configure, 0); assert.equal(f.calls.connects.length, 0);
  assert.equal(fs.existsSync(join(f.home, '.config')), false);
});

test('existing repository or user config skips setup, while malformed and explicit missing files fail', async t => {
  const f = fixture(t);
  const repo = join(f.cwd, 'gl-dev.config.json');
  fs.writeFileSync(repo, JSON.stringify(resources));
  assert.equal(await main(['connect'], f.dependencies), 0);
  assert.equal(fs.existsSync(f.target), false);
  saveConfiguration({ ...resources, cpus: 16 }, f.options);
  assert.equal(await main(['connect', '--json'], f.dependencies), 0);
  assert.equal(f.calls.connects.at(-1).config.cpus, 16);
  fs.writeFileSync(f.target, '{broken');
  assert.equal(await main(['connect'], f.dependencies), 2);
  assert.equal(await main(['connect', '--config', join(f.root, 'missing.json')], f.dependencies), 2);
  assert.equal(f.calls.configure, 0);
  assert.equal(f.calls.connects.length, 2);
});
