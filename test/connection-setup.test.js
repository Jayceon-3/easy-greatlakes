import test from 'node:test';
import assert from 'node:assert/strict';
import * as files from 'node:fs/promises';
import { mkdtempSync, rmSync, writeFileSync, readFileSync, existsSync } from 'node:fs';
import { join, posix, win32 } from 'node:path';
import { tmpdir } from 'node:os';
import { spawnSync } from 'node:child_process';
import { createRequire } from 'node:module';
const require = createRequire(import.meta.url);
const { createConnectionSetup, generatedConfig, wrapperScripts, validateEffective, parseEffective, hasGreatLakesAliases, writeChanged } = require('../vscode-extension/connection-setup.cjs');
const { frozenSettings } = require('../vscode-extension/environment.cjs');
const user = 'remoteuser';
const login = { user, hostname: 'greatlakes.arc-ts.umich.edu', controlmaster: 'auto', controlpath: '/tmp/cm-test', controlpersist: '1800' };
const compute = { ...login, hostname: 'unallocated.invalid', proxyjump: 'gl-login' };
const effectiveText = value => Object.entries(value).map(([key, value]) => `${key} ${value}`).join('\n');

async function fixture(t, { mode = 'generate', approve = true, onConfirm, loginError, username = user, abort, wrapperError, existingChoice = 'import', confirm } = {}) {
  const root = mkdtempSync(join(tmpdir(), 'gl-onboarding-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const state = { path: 'C:\\old-wrapper.cmd', configFile: 'C:\\old-config', useLocalServer: true, showLoginTerminal: false };
  let confirmationReady;
  const confirmationStarted = new Promise(resolve => { confirmationReady = resolve; });
  const calls = { inputs: [], pickers: [], confirmations: [], updates: [], actions: [], documents: [], logs: [], effective: [] };
  const settings = frozenSettings({ wslDistribution: 'Test', wslUser: 'localuser', wslHome: '/home/localuser', dataDirectory: '/tmp/test-data' });
  const map = value => value.startsWith('\\\\wsl.localhost\\Test\\') ? join(root, 'wsl', value.slice('\\\\wsl.localhost\\Test\\'.length).replaceAll('\\', '/')) : value;
  const mapped = Object.fromEntries(['lstat', 'stat', 'readFile', 'writeFile', 'mkdir', 'open', 'rm'].map(method => [method, (name, ...args) => files[method](map(name), ...args)]));
  mapped.rename = (a, b) => files.rename(map(a), map(b));
  const primary = join(root, 'wsl/home/localuser/.ssh/config');
  const vscode = {
    ConfigurationTarget: { Global: 1 },
    workspace: {
      getConfiguration: section => { assert.equal(section, 'remote.SSH'); return {
        get: key => state[key], inspect: key => ({ globalValue: state[key] }),
        update: async (key, value, target) => { assert.equal(target, 1); calls.updates.push({ key, value }); state[key] = value; },
      }; },
      openTextDocument: async options => { calls.documents.push(options.content); return options; },
    },
    window: {
      showQuickPick: async (_items, options) => { calls.pickers.push(options); return options.title.includes('Select WSL distribution') ? { value: 'Test' } : options.title.includes('entries already exist') ? { mode: existingChoice } : { mode }; },
      showInputBox: async options => { calls.inputs.push(options); return options.title.startsWith('Existing SSH') ? '/home/localuser/.ssh/config' : options.title.startsWith('Great Lakes SSH') ? username : ''; },
      showTextDocument: async () => {},
      showWarningMessage: async (...args) => { calls.confirmations.push(args); confirmationReady(); if (confirm) return confirm(...args); await onConfirm?.({ primary, state }); abort?.abort(); return approve ? 'Apply and Test Login' : undefined; },
    },
  };
  const setup = createConnectionSetup(vscode, { appendLine: line => calls.logs.push(line) }, {
    storagePath: join(root, 'plugin'), files: mapped, paths: { join: posix.join, dirname: value => value.startsWith('\\\\') ? win32.dirname(value) : posix.dirname(value) },
    resolve: async value => value, runtime: async value => value,
    review: async (_vscode, text) => {
      calls.documents.push(text);
      return await vscode.window.showWarningMessage() === 'Apply and Test Login';
    },
    execute: async (_file, args) => {
      if (args.includes('--list')) return { stdout: Buffer.from('Test\r\nDebian\r\n', 'utf16le') };
      if (_file === 'cmd.exe') {
        if (wrapperError) throw new Error('Windows wrapper failed');
        assert.equal(args[0], '/d');
        return { stdout: effectiveText(args.at(-1).endsWith('gl-login"') ? login : compute) };
      }
      assert.ok(args.includes('-G')); assert.ok(args.includes('-T'));
      calls.effective.push(args);
      return { stdout: effectiveText(args.at(-1) === 'gl-login' ? login : compute) };
    },
    bridge: async (_v, selected, _o, options) => {
      calls.actions.push(options);
      assert.equal(selected.get('wslUser'), 'localuser');
      assert.equal(options.action, 'login-test');
      if (loginError) throw new Error('Okta timed out');
      return { host: 'gl-login', authenticated: true, user };
    },
  });
  return { root, setup, settings, calls, primary, state, map, confirmationStarted };
}

test('generated config appends entries, preserves existing bytes and passes real ssh -G', t => {
  const root = mkdtempSync(join(tmpdir(), 'gl-ssh-generate-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const before = '# Existing configuration\nHost github.com\n HostName github.com\n User git\n IdentityFile ~/.ssh/id_ed25519\n';
  const after = generatedConfig(before, user);
  assert.ok(after.includes('Host github.com\n HostName github.com\n User git'));
  assert.equal((after.match(/^Host gl-compute$/gm) ?? []).length, 1);
  assert.ok(after.startsWith(before));
  assert.ok(!after.slice(before.length).includes('IdentityFile'));
  assert.ok(!after.slice(before.length).includes('Host *'));
  const candidate = join(root, 'config'); writeFileSync(candidate, after);
  const effective = ['gl-login', 'gl-compute'].map(host => {
    const result = spawnSync('/usr/bin/ssh', ['-G', '-T', '-F', candidate, host], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'inherit'] });
    assert.equal(result.status, 0);
    return parseEffective(result.stdout);
  });
  validateEffective(...effective, user);
  assert.equal(effective[1].hostname, 'unallocated.invalid');
  assert.throws(() => generatedConfig(before, 'user;bad'), /username/);
  assert.throws(() => generatedConfig('Host gl-login\n User olduser\nHost gl-compute\n HostName gl1510\n', user), /already exist/);
});

test('full setup previews exact changes, backs up files/settings, tests login and records readiness', async t => {
  const f = await fixture(t);
  await files.mkdir(posix.dirname(f.primary), { recursive: true });
  const original = 'Host github.com\n User git\n'; await files.writeFile(f.primary, original);
  assert.equal((await f.setup.inspect(f.settings)).ready, false);
  const result = await f.setup.configure(f.settings);
  assert.equal(result.ready, true);
  assert.equal(f.calls.documents.length, 1);
  assert.deepEqual(f.calls.inputs.map(value => value.title), ['Great Lakes SSH login username']);
  assert.ok((await files.readFile(f.primary, 'utf8')).startsWith(original));
  assert.ok(f.calls.documents[0].includes('+++ AFTER'));
  assert.ok(f.calls.documents[0].includes(JSON.stringify('C:\\old-wrapper.cmd')));
  const primaryBackup = result.backups.find(name => name.includes('config.backup-'));
  assert.equal(await files.readFile(f.map(primaryBackup), 'utf8'), original);
  const settingsBackup = JSON.parse(await files.readFile(result.backups[0], 'utf8'));
  assert.equal(settingsBackup.settings.find(value => value.key === 'path').before, 'C:\\old-wrapper.cmd');
  assert.equal(f.calls.actions.length, 1);
  assert.equal(f.calls.actions[0].loginUser, user);
  assert.equal((await f.setup.inspect(f.settings)).ready, true);
  f.state.path = 'another-wrapper';
  assert.equal((await f.setup.inspect(f.settings)).ready, false);
});

test('declining or aborting preview makes no SSH/settings changes and does not test login', async t => {
  for (const options of [{ approve: false }, { abort: new AbortController() }]) {
    const f = await fixture(t, options);
    const result = await f.setup.configure(f.settings, { signal: options.abort?.signal });
    assert.equal(result.cancelled, true);
    assert.equal(existsSync(f.primary), false);
    assert.equal(f.calls.updates.length, 0);
    assert.equal(f.calls.actions.length, 0);
  }
});

test('import reuses current SSH config and prefilled username instead of local WSL username', async t => {
  const f = await fixture(t, { mode: 'import' });
  const original = generatedConfig('', user);
  await files.mkdir(posix.dirname(f.primary), { recursive: true }); await files.writeFile(f.primary, original);
  const result = await f.setup.configure(f.settings);
  assert.equal(result.ready, true);
  assert.equal(await files.readFile(f.primary, 'utf8'), original);
  assert.equal(f.calls.actions[0].loginUser, user);
});

test('changed files are not overwritten and failed authentication does not mark setup complete', async t => {
  const stale = await fixture(t, { onConfirm: async ({ primary }) => {
    await files.mkdir(posix.dirname(primary), { recursive: true }); await files.writeFile(primary, 'edited elsewhere');
  } });
  await assert.rejects(stale.setup.configure(stale.settings), /changed since preview/);
  assert.equal(await files.readFile(stale.primary, 'utf8'), 'edited elsewhere');
  assert.equal(stale.calls.actions.length, 0);
  const failed = await fixture(t, { loginError: true });
  await assert.rejects(failed.setup.configure(failed.settings), /Okta timed out.*partly saved.*Backups/s);
  assert.equal((await failed.setup.inspect(failed.settings)).ready, false);
});

test('wrapper replaces only SSH config arguments, preserving spaces and command argv', async t => {
  const root = mkdtempSync(join(tmpdir(), 'gl-wrapper-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const settings = frozenSettings({ wslDistribution: 'Test', wslUser: 'localuser', wslHome: '/home/localuser' });
  const script = wrapperScripts(settings, "/home/localuser/.ssh/config with 'quote");
  assert.ok(script.windows.includes('--user localuser'));
  assert.ok(!script.windows.includes(user));
  // Replace only the final executable for an argv observation fixture.
  const helper = join(root, 'wrapper.sh');
  writeFileSync(helper, script.shell.replace('exec /usr/bin/ssh "${args[@]}"', 'printf \'%s\\n\' "${args[@]}"'));
  const result = spawnSync('/bin/bash', [helper, '-F', 'C:\\Windows config', '-T', 'gl-compute', 'printf "a b"'], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'inherit'] });
  assert.equal(result.status, 0);
  assert.deepEqual(result.stdout.trim().split('\n'), ['-F', "/home/localuser/.ssh/config with 'quote", '-T', 'gl-compute', 'printf "a b"']);
});

test('a failed Windows wrapper check retains backups and prevents the authentication test', async t => {
  const f = await fixture(t, { wrapperError: true });
  await assert.rejects(f.setup.configure(f.settings), /Windows wrapper failed.*Backups/s);
  assert.equal(f.calls.actions.length, 0);
  assert.equal((await f.setup.inspect(f.settings)).ready, false);
});

test('environment selection lists WSL distributions and backs up previous profile values', async t => {
  const f = await fixture(t);
  assert.equal(await f.setup.selectDistribution(''), 'Test');
  const changes = [{ key: 'wslUser', before: 'oldlocaluser', after: 'localuser' }];
  const backup = await f.setup.backupEnvironment(f.settings, changes);
  assert.deepEqual(JSON.parse(await files.readFile(backup, 'utf8')).settings, changes);
  assert.equal(existsSync(f.primary), false);
});

test('preview permits reviewing the editor before choosing Apply or Cancel', async t => {
  let decide;
  const f = await fixture(t, { confirm: () => new Promise(resolve => { decide = resolve; }) });
  const pending = f.setup.configure(f.settings);
  await f.confirmationStarted;
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(f.calls.documents.length, 1);
  assert.equal(existsSync(f.primary), false);
  assert.equal(f.calls.updates.length, 0);
  decide('Cancel');
  assert.equal((await pending).cancelled, true);
  assert.equal(f.calls.actions.length, 0);
});

test('generating when aliases exist offers import and preserves the existing node', async t => {
  const f = await fixture(t);
  const original = generatedConfig('', user).replace('unallocated.invalid', 'gl1510');
  await files.mkdir(posix.dirname(f.primary), { recursive: true }); await files.writeFile(f.primary, original);
  assert.equal((await f.setup.configure(f.settings)).ready, true);
  assert.equal(await files.readFile(f.primary, 'utf8'), original);
  assert.ok(f.calls.pickers.some(value => value.title.includes('entries already exist')));
});

test('cancelling the existing-alias choice never changes configuration or asks for a key', async t => {
  const f = await fixture(t, { existingChoice: 'cancel' });
  const original = generatedConfig('', user);
  await files.mkdir(posix.dirname(f.primary), { recursive: true }); await files.writeFile(f.primary, original);
  assert.equal((await f.setup.configure(f.settings)).cancelled, true);
  assert.equal(await files.readFile(f.primary, 'utf8'), original);
  assert.equal(f.calls.inputs.length, 0);
  assert.equal(f.calls.updates.length, 0);
});

test('append preserves CRLF and missing final newline, and detects grouped/quoted aliases', () => {
  for (const original of ['Host github.com\r\n User git\r\n', 'Host github.com\n User git', '']) {
    assert.ok(generatedConfig(original, user).startsWith(original));
  }
  assert.ok(generatedConfig('Host github.com\r\n User git\r\n', user).includes('\r\nHost gl-login\r\n'));
  for (const text of ['Host gl-login gl-compute\n', 'Host "gl-compute" # comment\n', 'Host=gl-login\n']) {
    assert.equal(hasGreatLakesAliases(text), true);
    assert.ok(generatedConfig(text, user).startsWith(text));
  }
});

test('generate completes a remaining login entry without forcing an impossible import', async t => {
  const f = await fixture(t);
  const original = 'Host github.com\n User git\nHost gl-login\n HostName greatlakes.arc-ts.umich.edu\n User remoteuser\n';
  await files.mkdir(posix.dirname(f.primary), { recursive: true }); await files.writeFile(f.primary, original);
  assert.equal((await f.setup.configure(f.settings)).ready, true);
  const updated = await files.readFile(f.primary, 'utf8');
  assert.ok(updated.startsWith(original));
  assert.equal((updated.match(/^Host gl-login$/gm) ?? []).length, 1);
  assert.equal((updated.match(/^Host gl-compute$/gm) ?? []).length, 1);
  assert.ok(!f.calls.pickers.some(value => value.title.includes('entries already exist')));
});

test('partial configurations and leftover marker comments work with real offline SSH evaluation', t => {
  const root = mkdtempSync(join(tmpdir(), 'gl-partial-ssh-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const originals = [
    '# BEGIN EASY GREATLAKES CONNECTION\n# END EASY GREATLAKES CONNECTION\n',
    'Host gl-login gl-compute\n ControlMaster auto\n ControlPath ~/.ssh/cm-%C\n ControlPersist 30m\n',
    'Host gl-login\n HostName greatlakes.arc-ts.umich.edu\n User remoteuser\n',
    'Host gl-compute\n HostName gl1510\n User remoteuser\n ProxyJump gl-login\n',
  ];
  for (const original of originals) {
    const candidate = join(root, 'config');
    const updated = generatedConfig(original, user);
    writeFileSync(candidate, updated);
    assert.ok(updated.startsWith(original));
    const values = ['gl-login', 'gl-compute'].map(host => {
      const result = spawnSync('/usr/bin/ssh', ['-G', '-T', '-F', candidate, host], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'inherit'] });
      assert.equal(result.status, 0);
      return parseEffective(result.stdout);
    });
    validateEffective(...values, user);
    assert.equal(values[1].hostname, original.includes('gl1510') ? 'gl1510' : 'unallocated.invalid');
  }
});

test('a leftover shared reuse block does not force import when dedicated entries were deleted', async t => {
  const f = await fixture(t);
  const original = 'Host github.com\n User git\nHost gl-login gl-compute\n ControlMaster auto\n ControlPath ~/.ssh/cm-%C\n ControlPersist 30m\n';
  await files.mkdir(posix.dirname(f.primary), { recursive: true }); await files.writeFile(f.primary, original);
  assert.equal((await f.setup.configure(f.settings)).ready, true);
  assert.ok((await files.readFile(f.primary, 'utf8')).startsWith(original));
  assert.ok(!f.calls.pickers.some(value => value.title.includes('entries already exist')));
});
