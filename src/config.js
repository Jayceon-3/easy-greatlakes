import * as filesystem from 'node:fs';
import { homedir } from 'node:os';
import { resolve, join, dirname } from 'node:path';
import { randomUUID, createHash } from 'node:crypto';
import { spawnSync } from 'node:child_process';
import { dataDirectory } from './data-paths.js';

export const DEFAULT_RESOURCES = Object.freeze({
  partition: 'spgpu', gpus: 1, cpus: 4, memory: '24G', time: '03:00:00',
});

export function resolveConnectConfig(supplied = {}, overrides = {}) {
  for (const value of [supplied, overrides]) {
    if (!value || typeof value !== 'object' || Array.isArray(value)) throw new Error('Resource configuration must be a JSON object.');
  }
  const config = { ...DEFAULT_RESOURCES, ...supplied, ...overrides };
  for (const key of ['account', 'partition']) {
    if (typeof config[key] !== 'string' || !/^[A-Za-z0-9][A-Za-z0-9_.-]*$/.test(config[key])) {
      throw new Error(`Configuration field ${key} must be a nonempty account or partition name.`);
    }
  }
  for (const key of ['gpus', 'cpus']) {
    if (!Number.isSafeInteger(config[key]) || config[key] < 1) throw new Error(`${key} must be a positive integer.`);
  }
  if (typeof config.memory !== 'string' || !/^\d+[MG]$/.test(config.memory) || parseInt(config.memory) < 1) throw new Error('memory must use a positive M or G value, such as 24G.');
  if (typeof config.time !== 'string' || !/^\d{2,3}:[0-5]\d:[0-5]\d$/.test(config.time) || !/[1-9]/.test(config.time)) throw new Error('time must be a positive HH:MM:SS value.');
  return Object.fromEntries(['account', ...Object.keys(DEFAULT_RESOURCES)].map(key => [key, config[key]]));
}

export function validateProjectPath(value) {
  if (typeof value !== 'string' || !value.startsWith('/') || value.startsWith('//') || /[\x00-\x1f\x7f\\]/.test(value)) {
    throw new Error('projectPath must be an absolute remote Linux directory.');
  }
  return value;
}

export function resolveProjectPath(values, explicit) {
  if (explicit !== undefined) return validateProjectPath(explicit);
  if (values.projectPath === undefined || values.projectPath === '') return null;
  return validateProjectPath(values.projectPath);
}

export function userConfigPath(home = homedir()) {
  const directory = dataDirectory();
  if (directory) return join(directory, 'config.json');
  return join(home, '.config', 'easy-greatlakes', 'config.json');
}

// Select ONE file. A malformed/unreadable higher-priority file never silently
// falls back to another account or resource preset.
export function loadConfiguration({ configPath, cwd = process.cwd(), home = homedir(), files = filesystem } = {}) {
  if (configPath !== undefined && (typeof configPath !== 'string' || !configPath)) throw new Error('Explicit config path must be a nonempty string.');
  const candidates = configPath !== undefined
    ? [{ kind: 'explicit', path: resolve(cwd, configPath) }]
    : [{ kind: 'user', path: userConfigPath(home) },
      ...(dataDirectory() ? [] : [{ kind: 'repository', path: resolve(cwd, 'gl-dev.config.json') }])];
  for (const source of candidates) {
    let text;
    try { text = files.readFileSync(source.path, 'utf8'); }
    catch (error) {
      if (error.code === 'ENOENT' && source.kind !== 'explicit') {
        // A dangling symlink is a broken chosen file, not an absent config.
        try { if (files.lstatSync(source.path).isSymbolicLink()) throw new Error(`Configuration symlink target is missing: ${source.path}`); }
        catch (probe) { if (probe.code !== 'ENOENT') throw probe; }
        continue;
      }
      error.message = `Cannot read configuration ${source.path}: ${error.message}`;
      throw error;
    }
    let values;
    try { values = JSON.parse(text); }
    catch (error) { throw new Error(`Invalid JSON configuration ${source.path}: ${error.message}`); }
    if (!values || typeof values !== 'object' || Array.isArray(values)) throw new Error(`Configuration ${source.path} must be a JSON object.`);
    return { values, source, text };
  }
  return { values: {}, source: { kind: 'defaults', path: null }, text: null };
}

export function inspectConfiguration(options) {
  const loaded = loadConfiguration(options);
  return { source: loaded.source, config: { ...resolveConnectConfig(loaded.values), projectPath: resolveProjectPath(loaded.values) } };
}

export function configurationRevision(text) {
  return 'sha256-' + createHash('sha256').update(text === null ? 'absent' : 'file\0' + text).digest('hex');
}

export function validateSavedConfiguration(values) {
  const allowed = ['account', 'partition', 'gpus', 'cpus', 'memory', 'time', 'projectPath'];
  const normalized = resolveConnectConfig(values);
  for (const key of Object.keys(values)) if (!allowed.includes(key)) throw new Error(`Unsupported configuration field: ${key}`);
  const projectPath = resolveProjectPath(values);
  if (projectPath !== null) normalized.projectPath = projectPath;
  return normalized;
}

// Foundation for configure: save a complete validated snapshot, preserving the
// old file on failure. Caller must explicitly choose to save; reads never write.
export function saveConfiguration(values, {
  configPath, home = homedir(), cwd = process.cwd(), expectedText, expectedRevision, files = filesystem,
} = {}) {
  if (configPath !== undefined && (typeof configPath !== 'string' || !configPath)) throw new Error('Explicit config path must be a nonempty string.');
  const normalized = validateSavedConfiguration(values);
  const path = configPath === undefined ? userConfigPath(home) : resolve(cwd, configPath);
  files.mkdirSync(dirname(path), { recursive: true, mode: 0o700 });
  const refuseLink = target => {
    try { if (files.lstatSync(target).isSymbolicLink()) throw new Error(`Refusing to overwrite a configuration symlink: ${target}`); }
    catch (error) { if (error.code !== 'ENOENT') throw error; }
  };
  refuseLink(path + '.lock');
  const guard = files.openSync(path + '.lock', 'a', 0o600);
  const temporary = `${path}.${randomUUID()}.tmp`;
  let backupPath = null;
  try {
    const locked = spawnSync('flock', ['--nonblock', '3'], { stdio: ['ignore', 'pipe', 'pipe', guard], timeout: 5000 });
    if (locked.error || locked.status !== 0) throw new Error('Configuration is being saved by another process, or flock is unavailable. Retry later.');
    refuseLink(path);
    let original = null;
    try { original = files.readFileSync(path, 'utf8'); } catch (error) { if (error.code !== 'ENOENT') throw error; }
    if (expectedText !== undefined && original !== expectedText) throw new Error('Configuration changed during editing. Reload before saving.');
    if (expectedRevision !== undefined && configurationRevision(original) !== expectedRevision) throw new Error('Configuration changed during editing. Reload before saving.');
    if (original !== null) {
      backupPath = `${path}.backup-${randomUUID()}`;
      files.writeFileSync(backupPath, original, { flag: 'wx', mode: 0o600 });
    }
    const descriptor = files.openSync(temporary, 'wx', 0o600);
    try { files.writeFileSync(descriptor, JSON.stringify(normalized, null, 2) + '\n'); files.fsyncSync(descriptor); }
    finally { files.closeSync(descriptor); }
    files.renameSync(temporary, path);
    return { path, backupPath, config: normalized };
  } finally {
    try { files.unlinkSync(temporary); } catch (error) { if (error.code !== 'ENOENT') throw error; }
    finally { files.closeSync(guard); }
  }
}
