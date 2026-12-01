const fs = require('node:fs/promises');
const path = require('node:path');
const { createHash, randomUUID } = require('node:crypto');
const { execFile } = require('node:child_process');
const { promisify } = require('node:util');
const { validateProjectPath } = require('./open-project.cjs');
const { resolveEnvironment } = require('./environment.cjs');
const { ensureRuntime } = require('./cli-runtime.cjs');
const { reviewSetup } = require('./setup-preview.cjs');

const BEGIN = '# BEGIN EASY GREATLAKES CONNECTION';
const END = '# END EASY GREATLAKES CONNECTION';
const validUser = value => typeof value === 'string' && /^[a-zA-Z0-9][a-zA-Z0-9_.-]*$/.test(value);
const quote = value => "'" + value.replaceAll("'", "'\"'\"'") + "'";
const digest = value => createHash('sha256').update(value ?? '<absent>').digest('hex');
function parseEffective(text) {
  return Object.fromEntries(text.trim().split(/\r?\n/).map(line => { const index = line.indexOf(' '); return [line.slice(0, index), line.slice(index + 1).trim()]; }));
}
function validateEffective(login, compute, user) {
  if (!validUser(user) || login.user !== user || compute.user !== user) throw new Error('Both SSH aliases must use the selected Great Lakes username.');
  if (login.hostname !== 'greatlakes.arc-ts.umich.edu' || compute.proxyjump !== 'gl-login') throw new Error('Expected gl-login to target greatlakes.arc-ts.umich.edu and gl-compute to use ProxyJump gl-login.');
  for (const entry of [login, compute]) {
    if (!['auto', 'true', 'yes'].includes(entry.controlmaster) || !entry.controlpath || entry.controlpath === 'none' || ['no', '0', undefined].includes(entry.controlpersist)) throw new Error('Both SSH aliases require ControlMaster auto, a ControlPath and positive ControlPersist.');
  }
}
function greatLakesAliases(text, { includeShared = false } = {}) {
  const aliases = new Set();
  for (const line of (text ?? '').split(/\r?\n/)) {
    const match = line.match(/^\s*Host(?:\s*=\s*|\s+)(.*)$/i);
    if (!match) continue;
    const tokens = match[1].replace(/#.*$/, '').match(/"[^"]*"|\S+/g) ?? [];
    if (!includeShared && tokens.length !== 1) continue;
    for (const token of tokens) {
      const value = token.replace(/^"|"$/g, '').toLowerCase();
      if (/^(gl-login|gl-compute)$/.test(value)) aliases.add(value);
    }
  }
  return aliases;
}
function hasGreatLakesAliases(text) { return greatLakesAliases(text, { includeShared: true }).size > 0; }
function generatedConfig(original, user, aliases = greatLakesAliases(original)) {
  if (!validUser(user)) throw new Error('Enter a valid Great Lakes login username.');
  const text = original ?? '';
  if (aliases.size === 2) throw new Error('Great Lakes SSH entries already exist. Import the existing configuration to keep them.');
  const newline = text.includes('\r\n') ? '\r\n' : '\n';
  const login = aliases.has('gl-login') ? '' : `Host gl-login\n    HostName greatlakes.arc-ts.umich.edu\n    User ${user}\n`;
  const compute = aliases.has('gl-compute') ? '' : `Host gl-compute\n    HostName unallocated.invalid\n    ProxyJump gl-login\n    User ${user}\n`;
  // A shared defaults block supplies missing reuse settings without replacing
  // existing login identity, node, key paths, or any earlier SSH directives.
  const shared = `Host gl-login gl-compute\n    User ${user}\n    ControlMaster auto\n    ControlPath ~/.ssh/cm-%C\n    ControlPersist 30m\n    ServerAliveInterval 15\n    ServerAliveCountMax 2\n`;
  const block = `${BEGIN}\n${login}${compute}${shared}${END}\n`;
  const separator = text ? (text.endsWith('\n') ? newline : newline + newline) : '';
  return text + separator + block.replaceAll('\n', newline);
}
function wrapperScripts(settings, sshConfig) {
  const distribution = settings.get('wslDistribution'), user = settings.get('wslUser');
  const helper = `${settings.get('wslHome')}/.ssh/easy-greatlakes-vscode-ssh.sh`;
  if (/["%!^&|<>\r\n]/.test(helper)) throw new Error('This WSL home path cannot be safely represented in a Windows SSH wrapper.');
  const shell = `#!/usr/bin/env bash\nset -e\nargs=()\nwhile (( $# )); do\n  case "$1" in\n    -F) (( $# >= 2 )) || exit 2; args+=("-F" ${quote(sshConfig)}); shift 2 ;;\n    -F*) args+=("-F" ${quote(sshConfig)}); shift ;;\n    *) args+=("$1"); shift ;;\n  esac\ndone\nexec /usr/bin/ssh "${'${args[@]}'}"\n`;
  const windows = `@echo off\r\nsetlocal DisableDelayedExpansion\r\n"%SystemRoot%\\System32\\wsl.exe" --distribution ${distribution} --user ${user} --exec /bin/bash "${helper}" %*\r\n`;
  return { helper, shell, windows };
}
function preview(plan) {
  const sections = [`WSL: ${plan.distribution} / ${plan.wslUser}`, `Great Lakes login: ${plan.user}`, `SSH mode: ${plan.mode}`, `Data directory: ${plan.dataDirectory || '(normal user configuration)'}`, 'SSH configuration applies to connections using this WSL user.', 'This setup checks login without requesting resources.'];
  for (const file of plan.files) {
    if (file.before === file.after) continue;
    sections.push(`\nFILE: ${file.path}\n--- BEFORE\n${file.before ?? '(new file)'}\n+++ AFTER\n${file.after}`);
  }
  for (const change of plan.settings) sections.push(`\nSETTING remote.SSH.${change.key}\n--- BEFORE: ${JSON.stringify(change.effective)}\n+++ AFTER: ${JSON.stringify(change.after)}`);
  sections.push('\nExisting changed files get sibling .backup-<id> copies. Previous VS Code setting values are backed up in the plugin connection directory. Saving may disconnect future/reconnecting Remote SSH sessions from their previous target configuration.');
  return sections.join('\n');
}

async function readFile(file, files = fs) {
  try { const stat = await files.lstat(file); if (!stat.isFile() || stat.isSymbolicLink()) throw new Error(`Refusing to replace a symlink or non-file: ${file}`); return await files.readFile(file, 'utf8'); }
  catch (error) { if (error.code === 'ENOENT') return null; throw error; }
}
async function writeChanged(file, files = fs, paths = path.win32) {
  if (file.before === file.after) return null;
  await files.mkdir(paths.dirname(file.path), { recursive: true, mode: 0o700 });
  const lockPath = `${file.path}${file.isSshConfig ? '.gl-dev.lock' : '.easy-greatlakes-setup.lock'}`;
  const lock = await files.open(lockPath, 'wx', 0o600);
  const id = randomUUID(), temporary = `${file.path}.tmp-${id}`;
  try {
    if (await readFile(file.path, files) !== file.before) throw new Error(`File changed since preview: ${file.path}. Reopen Configure.`);
    let backup = null;
    if (file.before !== null) {
      backup = `${file.path}.backup-${id}`;
      await files.writeFile(backup, file.before, { flag: 'wx', mode: 0o600 });
    }
    await files.writeFile(temporary, file.after, { flag: 'wx', mode: 0o600 });
    await files.rename(temporary, file.path);
    return backup;
  } finally {
    await files.rm(temporary, { force: true });
    await lock.close();
    await files.rm(lockPath, { force: true });
  }
}

function createConnectionSetup(vscode, output, { storagePath, files = fs, execute = promisify(execFile), runtime = ensureRuntime, resolve = resolveEnvironment, bridge, paths = path.win32, review = reviewSetup } = {}) {
  const share = (settings, linux) => `\\\\wsl.localhost\\${settings.get('wslDistribution')}${linux.replaceAll('/', '\\')}`;
  const connectionId = settings => digest(JSON.stringify([settings.get('wslDistribution'), settings.get('wslUser')])).slice(0, 20);
  const directory = settings => paths.join(storagePath, 'connections', connectionId(settings));
  const remote = () => vscode.workspace.getConfiguration('remote.SSH');
  async function inspect(settings) {
    const selected = await resolve(settings);
    const configPath = share(selected, `${selected.get('wslHome')}/.ssh/config`);
    let marker;
    try { marker = JSON.parse(await files.readFile(paths.join(directory(selected), 'ready.json'), 'utf8')); }
    catch (error) { if (error.code !== 'ENOENT' && !(error instanceof SyntaxError)) throw error; }
    const wanted = marker?.settings;
    if (!wanted || !wanted.every(change => JSON.stringify(remote().get(change.key)) === JSON.stringify(change.after))) return { ready: false, settings: selected };
    for (const file of marker.files ?? []) if (digest(await readFile(file.path, files)) !== file.hash) return { ready: false, settings: selected };
    // HostName changes when Connect selects a node, so it is not part of the marker.
    try {
      const text = await readFile(configPath, files);
      if ((text?.match(/^\s*Host\s+(?:"gl-compute"|gl-compute)\s*(?:#.*)?$/gim) ?? []).length !== 1) return { ready: false, settings: selected };
      validateEffective(...await effective(selected, `${selected.get('wslHome')}/.ssh/config`), marker.user);
    }
    catch { return { ready: false, settings: selected }; }
    return { ready: true, settings: selected, user: marker.user, configPath };
  }
  async function effective(settings, linuxPath) {
    const results = [];
    for (const host of ['gl-login', 'gl-compute']) {
      const result = await execute('wsl.exe', ['--distribution', settings.get('wslDistribution'), '--user', settings.get('wslUser'), '--exec', '/usr/bin/ssh', '-G', '-T', '-F', linuxPath, host], { encoding: 'utf8', timeout: 10000, windowsHide: true });
      results.push(parseEffective(result.stdout));
    }
    return results;
  }
  async function configure(settings, { signal } = {}) {
    const cancelled = () => ({ ready: false, cancelled: true });
    if (signal?.aborted) return cancelled();
    settings = await runtime(await resolve(settings), output);
    const sshPath = `${settings.get('wslHome')}/.ssh/config`;
    const original = await readFile(share(settings, sshPath), files);
    let choice = await vscode.window.showQuickPick([
      { label: 'Import existing SSH configuration', mode: 'import', description: 'Reuse existing gl-login and dedicated gl-compute entries; choose their WSL config file' },
      { label: 'Generate Great Lakes SSH configuration', mode: 'generate', description: 'Append Great Lakes entries to your SSH configuration' },
    ], { title: 'Great Lakes — SSH connection setup', ignoreFocusOut: true });
    if (!choice || signal?.aborted) return cancelled();
    const aliases = greatLakesAliases(original);
    if (choice.mode === 'generate' && original) {
      if (/^\s*Include(?:\s*=\s*|\s+)/im.test(original)) {
        const [login, compute] = await effective(settings, sshPath);
        if (login.hostname && login.hostname !== 'gl-login') aliases.add('gl-login');
        if ((compute.hostname && compute.hostname !== 'gl-compute') || (compute.proxyjump && compute.proxyjump !== 'none')) aliases.add('gl-compute');
      }
      if (aliases.size === 2) {
        choice = await vscode.window.showQuickPick([
          { label: 'Import existing SSH configuration', mode: 'import', description: 'Keep the existing Great Lakes entries' },
          { label: 'Cancel', mode: 'cancel' },
        ], { title: 'Great Lakes SSH entries already exist', ignoreFocusOut: true });
        if (!choice || choice.mode !== 'import' || signal?.aborted) return cancelled();
      }
    }
    let text, suggestedUser = '', source = sshPath;
    if (choice.mode === 'import') {
      source = await vscode.window.showInputBox({ title: 'Existing SSH configuration in WSL', value: sshPath, prompt: 'Absolute path to your SSH configuration in WSL.', ignoreFocusOut: true, validateInput: validateProjectPath });
      if (source === undefined || signal?.aborted) return cancelled();
      if (validateProjectPath(source)) throw new Error('Invalid SSH configuration path.');
      text = await readFile(share(settings, source), files);
      if (text === null) throw new Error('The selected SSH configuration does not exist.');
      const values = await effective(settings, source);
      suggestedUser = values[0].user;
      // The CLI updater needs one dedicated compute block in the primary file.
      if ((text.match(/^\s*Host\s+(?:"gl-compute"|gl-compute)\s*(?:#.*)?$/gim) ?? []).length !== 1) throw new Error('Import requires exactly one dedicated Host gl-compute block in this file. Choose a file with a dedicated gl-compute entry, or split the shared entry before importing.');
    }
    if (choice.mode === 'generate' && aliases.has('gl-login')) {
      suggestedUser = (await effective(settings, sshPath))[0].user ?? '';
    }
    const user = await vscode.window.showInputBox({ title: 'Great Lakes SSH login username', value: suggestedUser, prompt: 'Enter your Great Lakes username.', ignoreFocusOut: true, validateInput: value => validUser(value) ? undefined : 'Enter your Great Lakes username.' });
    if (user === undefined || signal?.aborted) return cancelled();
    if (!validUser(user)) throw new Error('Invalid Great Lakes username.');
    if (choice.mode === 'generate') text = generatedConfig(original, user, aliases);
    const scripts = wrapperScripts(settings, sshPath);
    const wrapper = paths.join(directory(settings), 'wsl-ssh.bat');
    if (/["%!^&|<>\r\n]/.test(wrapper)) throw new Error('Plugin storage path cannot be safely used as an SSH wrapper path.');
    const desired = { path: wrapper, configFile: share(settings, sshPath), useLocalServer: false, showLoginTerminal: true };
    const changes = Object.entries(desired).map(([key, after]) => {
      const entry = remote().inspect(key);
      return { key, hadGlobal: entry?.globalValue !== undefined, before: entry?.globalValue, effective: remote().get(key), after };
    });
    const plan = { distribution: settings.get('wslDistribution'), wslUser: settings.get('wslUser'), user, dataDirectory: settings.get('dataDirectory', ''), mode: choice.mode, settings: changes, files: [
      { path: share(settings, sshPath), linux: sshPath, isSshConfig: true, before: original, after: text },
      { path: share(settings, scripts.helper), before: await readFile(share(settings, scripts.helper), files), after: scripts.shell },
      { path: wrapper, before: await readFile(wrapper, files), after: scripts.windows },
    ] };
    const approved = await review(vscode, preview(plan), { signal });
    if (!approved || signal?.aborted) return cancelled();
    // Validate in the same directory so relative Include paths keep their meaning.
    await files.mkdir(paths.dirname(plan.files[0].path), { recursive: true, mode: 0o700 });
    const temporaryLinux = `${sshPath}.setup-${randomUUID()}`;
    const temporaryPath = share(settings, temporaryLinux);
    await files.writeFile(temporaryPath, text, { flag: 'wx', mode: 0o600 });
    try {
      const values = await effective(settings, temporaryLinux);
      validateEffective(...values, user);
      if (choice.mode === 'generate' && !aliases.has('gl-compute') && values[1].hostname !== 'unallocated.invalid') throw new Error('An earlier SSH directive overrides the appended compute entry. Import or adjust the existing configuration before retrying.');
    }
    finally { await files.rm(temporaryPath, { force: true }); }
    if (signal?.aborted) return cancelled();
    const backups = [];
    const settingsBackup = paths.join(directory(settings), `settings.backup-${randomUUID()}.json`);
    await files.mkdir(directory(settings), { recursive: true, mode: 0o700 });
    await files.writeFile(settingsBackup, JSON.stringify({ settings: changes }, null, 2), { flag: 'wx', mode: 0o600 });
    backups.push(settingsBackup);
    try {
      for (const file of plan.files) {
        if (signal?.aborted) throw new Error('Setup interrupted after confirmation. Some files may already have been saved.');
        const backup = await writeChanged(file, files, paths);
        if (backup) backups.push(backup);
      }
      for (const change of changes) {
        if (signal?.aborted) throw new Error('Setup interrupted; inspect backups before retrying.');
        const current = remote().inspect(change.key)?.globalValue;
        if (JSON.stringify(current) !== JSON.stringify(change.before)) throw new Error(`remote.SSH.${change.key} changed since preview. Reopen Configure.`);
        await remote().update(change.key, change.after, vscode.ConfigurationTarget.Global);
        if (JSON.stringify(remote().get(change.key)) !== JSON.stringify(change.after)) throw new Error(`A workspace/remote setting overrides remote.SSH.${change.key}. Remove the override and retry Configure.`);
      }
      // Exercise the Windows entrypoint that Remote SSH will actually invoke.
      const wrapperValues = [];
      for (const host of ['gl-login', 'gl-compute']) {
        const command = `""${wrapper}" -G -T -F "${desired.configFile}" ${host}"`;
        const result = await execute('cmd.exe', ['/d', '/s', '/c', command], { encoding: 'utf8', timeout: 15000, windowsHide: true, windowsVerbatimArguments: true });
        wrapperValues.push(parseEffective(result.stdout));
      }
      validateEffective(...wrapperValues, user);
      output.appendLine(`Connection setup saved. Backups: ${backups.join(', ')}`);
      const result = await bridge(vscode, settings, output, { action: 'login-test', loginUser: user, signal, maxWaitMs: 6 * 60 * 1000 });
      if (signal?.aborted) throw new Error('Login test monitoring cancelled. Settings remain saved; no setup completion was recorded.');
      if (!result?.authenticated || result.user !== user) throw new Error('Login did not confirm the expected Great Lakes username.');
      const marker = { user, settings: changes, files: plan.files.slice(1).map(file => ({ path: file.path, hash: digest(file.after) })) };
      await files.writeFile(paths.join(directory(settings), 'ready.json'), JSON.stringify(marker), { mode: 0o600 });
      return { ready: true, user, backups, settings };
    } catch (error) {
      throw new Error(`${error.message} Connection setup may already be partly saved. Backups: ${backups.join(', ')}. No job was requested by setup.`);
    }
  }
  async function selectDistribution(current) {
    const result = await execute('wsl.exe', ['--list', '--quiet'], { encoding: null, timeout: 10000, windowsHide: true });
    const text = Buffer.isBuffer(result.stdout) ? result.stdout.toString('utf16le') : result.stdout;
    const names = text.replace(/^\uFEFF/, '').split(/\r?\n/).map(value => value.trim()).filter(value => /^[A-Za-z0-9][A-Za-z0-9_.-]*$/.test(value));
    const selected = await vscode.window.showQuickPick([
      { label: 'Use default WSL distribution', value: '' },
      ...[...new Set(names)].map(value => ({ label: value, value, description: value === current ? 'Currently selected' : undefined })),
    ], { title: 'Great Lakes — Select WSL distribution', ignoreFocusOut: true });
    return selected?.value;
  }
  async function backupEnvironment(settings, changes) {
    const destination = paths.join(directory(settings), `environment-settings.backup-${randomUUID()}.json`);
    await files.mkdir(paths.dirname(destination), { recursive: true, mode: 0o700 });
    await files.writeFile(destination, JSON.stringify({ settings: changes }, null, 2), { flag: 'wx', mode: 0o600 });
    output.appendLine(`Previous Great Lakes environment settings: ${destination}`);
    return destination;
  }
  return { inspect, configure, selectDistribution, backupEnvironment };
}
module.exports = { createConnectionSetup, generatedConfig, greatLakesAliases, hasGreatLakesAliases, wrapperScripts, validateEffective, parseEffective, preview, writeChanged };
