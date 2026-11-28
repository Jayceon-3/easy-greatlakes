import test from 'node:test';
import assert from 'node:assert/strict';
import * as fs from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { configure } from '../src/configure.js';
import { saveConfiguration, userConfigPath, inspectConfiguration } from '../src/config.js';
import { main } from '../src/cli.js';

const resources = { account: 'example', partition: 'spgpu', gpus: 1, cpus: 4, memory: '24G', time: '03:00:00', projectPath: '/home/example/project' };
function fixture(t, repo = true) {
  const root = fs.mkdtempSync(join(tmpdir(), 'gl-configure-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const home = join(root, 'home'), cwd = join(root, 'repo'); fs.mkdirSync(home); fs.mkdirSync(cwd);
  const repoPath = join(cwd, 'gl-dev.config.json'), target = userConfigPath(home);
  if (repo) fs.writeFileSync(repoPath, JSON.stringify(resources));
  return { root, home, cwd, repoPath, target };
}
function promptScript(answers) {
  const calls = { questions: [], output: [], closed: 0 };
  return { calls, prompts: () => ({
    ask: async text => {
      calls.questions.push(text);
      assert.ok(answers.length, `Unexpected prompt: ${text}`);
      const answer = answers.shift();
      if (answer instanceof Error) throw answer;
      return typeof answer === 'function' ? answer(text) : answer;
    }, close: () => { calls.closed++; },
  }), print: text => calls.output.push(text) };
}

test('configure --show reports source and destination without prompts or writes', async t => {
  const f = fixture(t);
  const result = await configure({ ...f, show: true }, { prompts: () => assert.fail('must not prompt') });
  assert.equal(result.source.kind, 'repository');
  assert.equal(result.savePath, f.target);
  assert.deepEqual(result.config, resources);
  assert.equal(fs.existsSync(join(f.home, '.config')), false);
});

test('cancel at menu, field or confirmation never creates a file or lock', async t => {
  for (const answers of [['q'], ['1', '/cancel'], ['s', '/cancel'], ['s', 'n', 'q']]) {
    const f = fixture(t); const io = promptScript(answers);
    assert.equal((await configure(f, io)).saved, false);
    assert.equal(io.calls.closed, 1);
    assert.equal(fs.existsSync(join(f.home, '.config')), false);
    assert.deepEqual(JSON.parse(fs.readFileSync(f.repoPath, 'utf8')), resources);
  }
});

test('first-time configuration validates missing account and saves defaults to the user file', async t => {
  const f = fixture(t, false);
  const io = promptScript(['s', '1', 'first_class', '7', '/home/new/project', 's', 'yes']);
  const result = await configure(f, io);
  assert.equal(result.saved, true);
  assert.equal(result.path, f.target);
  assert.equal(result.config.account, 'first_class');
  assert.equal(result.config.gpus, 1);
  assert.equal(result.config.projectPath, '/home/new/project');
  assert.ok(io.calls.output.some(text => text.includes('Invalid configuration')));
  assert.deepEqual(inspectConfiguration(f).config, result.config);
});

test('repeated edits retain defaults, validate input and support clearing project path', async t => {
  const f = fixture(t);
  const first = await configure(f, promptScript(['3', '0', '2', '6', '01:00:00', 's', 'y']));
  assert.equal(first.config.gpus, 2);
  assert.equal(first.config.time, '01:00:00');
  const original = fs.readFileSync(f.target, 'utf8');
  const second = await configure(f, promptScript(['3', '', '4', '1e2', '8', '7', '/clear', 's', 'y']));
  assert.equal(second.config.gpus, 2);
  assert.equal(second.config.cpus, 8);
  assert.equal(second.config.projectPath, undefined);
  assert.equal(fs.readFileSync(second.backupPath, 'utf8'), original);
  assert.deepEqual(JSON.parse(fs.readFileSync(f.repoPath, 'utf8')), resources);
});

test('configure can create an explicit file or edit it without changing user config', async t => {
  const f = fixture(t);
  const path = join(f.root, 'new', 'custom.json');
  const result = await configure({ ...f, configPath: path }, promptScript(['1', 'custom_class', 's', 'y']));
  assert.equal(result.path, path);
  assert.equal(result.config.account, 'custom_class');
  assert.equal(fs.existsSync(f.target), false);
  const shown = await configure({ ...f, configPath: path, show: true });
  assert.equal(shown.source.kind, 'explicit');
  assert.equal(shown.config.account, 'custom_class');
});

test('concurrent edits and failed writes retain original files and close the prompt', async t => {
  const f = fixture(t); saveConfiguration(resources, f);
  const original = fs.readFileSync(f.target, 'utf8');
  const io = promptScript(['4', '8', 's', 'y']);
  await assert.rejects(configure(f, { ...io, save: (config, options) => saveConfiguration(config, {
    ...options, files: { ...fs, renameSync: () => { throw new Error('Disk failure'); } },
  }) }), /Disk failure/);
  assert.equal(fs.readFileSync(f.target, 'utf8'), original);
  assert.equal(io.calls.closed, 1);
  const stale = promptScript(['s', () => { fs.writeFileSync(f.target, JSON.stringify({ ...resources, cpus: 12 })); return 'y'; }]);
  await assert.rejects(configure(f, stale), /changed during editing/);
  assert.equal(JSON.parse(fs.readFileSync(f.target, 'utf8')).cpus, 12);
  assert.equal(stale.calls.closed, 1);
});

test('interruption/EOF is cancellation without saving, and malformed JSON does not silently reset', async t => {
  const f = fixture(t);
  const io = promptScript([Object.assign(new Error('closed'), { name: 'AbortError' })]);
  await assert.rejects(configure(f, io), { code: 'INTERRUPTED' });
  assert.equal(fs.existsSync(f.target), false);
  assert.equal(io.calls.closed, 1);
  fs.writeFileSync(f.repoPath, '{broken');
  await assert.rejects(configure(f, { prompts: () => assert.fail('invalid JSON must not be silently discarded') }), /Invalid JSON/);
});

test('CLI configure routes show, JSON, cancellation and errors without other operations', async () => {
  const output = [], errors = [];
  const dependencies = {
    query: () => assert.fail('no queries'), runConnect: () => assert.fail('no submissions'), runStop: () => assert.fail('no cancellation'),
    out: text => output.push(text), err: text => errors.push(text),
  };
  assert.equal(await main(['configure', '--show', '--json'], {
    ...dependencies, runConfigure: async options => { assert.equal(options.show, true); return { source: { kind: 'user', path: '/config' }, config: resources, savePath: '/config' }; },
  }), 0);
  assert.equal(JSON.parse(output.pop()).config.gpus, 1);
  assert.equal(await main(['configure'], { ...dependencies, runConfigure: async () => ({ saved: false }) }), 0);
  assert.match(output.pop(), /cancelled/);
  assert.equal(await main(['configure', '--json'], { ...dependencies, runConfigure: async () => { throw new Error('Save failed'); } }), 1);
  assert.equal(JSON.parse(errors.pop()).error.code, 'CONFIGURE_FAILED');
  assert.equal(await main(['configure'], { ...dependencies, runConfigure: async () => { throw Object.assign(new Error('Interrupted'), { code: 'INTERRUPTED' }); } }), 130);
  for (const args of [['configure', '--host', 'gl-login'], ['configure', '--time', '01:00:00'], ['configure', '--dry-run'], ['status', '--show']]) {
    assert.equal(await main(args, { ...dependencies, runConfigure: () => assert.fail('invalid args must not configure') }), 2);
  }
});

test('machine snapshot provides CLI defaults even without an account and never prompts or writes', async t => {
  const f = fixture(t, false);
  const result = await configure({ ...f, snapshot: true }, { prompts: () => assert.fail('must not prompt') });
  assert.equal(result.source.kind, 'defaults');
  assert.equal(result.config.account, '');
  assert.equal(result.config.gpus, 1);
  assert.equal(result.config.projectPath, '');
  assert.match(result.revision, /^sha256-[a-f0-9]{64}$/);
  assert.equal(result.savePath, f.target);
  assert.equal(fs.existsSync(join(f.home, '.config')), false);
});

test('machine validation and save share normalization, backup and stale-edit protection', async t => {
  const f = fixture(t);
  const snapshot = await configure({ ...f, snapshot: true });
  const input = join(f.root, 'payload.json');
  const draft = { ...resources, cpus: 8, projectPath: '' };
  fs.writeFileSync(input, JSON.stringify({ config: draft, revision: snapshot.revision }));
  const checked = await configure({ ...f, validateFile: input });
  assert.equal(checked.config.projectPath, undefined);
  assert.equal(checked.savePath, f.target);
  assert.equal(fs.existsSync(join(f.home, '.config')), false);
  const saved = await configure({ ...f, applyFile: input });
  assert.equal(saved.saved, true);
  assert.deepEqual(saved.config, checked.config);
  const original = fs.readFileSync(f.target, 'utf8');
  await assert.rejects(configure({ ...f, applyFile: input }), /changed during editing/);
  assert.equal(fs.readFileSync(f.target, 'utf8'), original);
  const next = await configure({ ...f, snapshot: true });
  assert.equal(next.source.kind, 'user');
  assert.notEqual(next.revision, snapshot.revision);
  fs.writeFileSync(input, JSON.stringify({ config: { ...draft, gpus: 2 }, revision: next.revision }));
  const replaced = await configure({ ...f, applyFile: input });
  assert.equal(fs.readFileSync(replaced.backupPath, 'utf8'), original);
  assert.deepEqual(JSON.parse(fs.readFileSync(f.repoPath, 'utf8')), resources);
});

test('machine save rejects malformed or invalid input and failed replacement preserves the old file', async t => {
  const f = fixture(t); saveConfiguration(resources, f);
  const original = fs.readFileSync(f.target, 'utf8');
  const { revision } = await configure({ ...f, snapshot: true });
  const input = join(f.root, 'payload.json');
  for (const payload of [null, {}, { config: resources, revision: 'invalid' },
    { config: { ...resources, cpus: 0 }, revision }, { config: { ...resources, extra: true }, revision }]) {
    fs.writeFileSync(input, JSON.stringify(payload));
    await assert.rejects(configure({ ...f, applyFile: input }));
    assert.equal(fs.readFileSync(f.target, 'utf8'), original);
  }
  fs.writeFileSync(input, JSON.stringify({ config: { ...resources, gpus: 2 }, revision }));
  await assert.rejects(configure({ ...f, applyFile: input }, {
    save: (config, options) => saveConfiguration(config, { ...options, files: { ...fs, renameSync: () => { throw new Error('Disk failure'); } } }),
  }), /Disk failure/);
  assert.equal(fs.readFileSync(f.target, 'utf8'), original);
});

test('CLI machine operations require JSON, are exclusive and pass payload paths unchanged', async () => {
  const dependencies = { out() {}, err() {}, runConfigure: () => assert.fail('must reject invalid args') };
  for (const args of [['configure', '--snapshot'], ['configure', '--apply-file', 'input.json'],
    ['configure', '--snapshot', '--show', '--json'], ['configure', '--apply-file', 'a', '--validate-file', 'b', '--json'],
    ['connect', '--snapshot', '--json']]) assert.equal(await main(args, dependencies), 2);
  for (const [option, key] of [['snapshot', 'snapshot'], ['apply-file', 'applyFile'], ['validate-file', 'validateFile']]) {
    assert.equal(await main(['configure', `--${option}`, ...(option === 'snapshot' ? [] : ['/tmp/input space.json']), '--json'], {
      ...dependencies, runConfigure: async options => { assert.equal(options[key], option === 'snapshot' ? true : '/tmp/input space.json'); return { config: resources }; },
    }), 0);
  }
});
