import { spawnSync } from 'node:child_process';
import { QueryError } from './ssh.js';

export { validateProjectPath } from './config.js';
import { validateProjectPath, resolveProjectPath, loadConfiguration } from './config.js';

export function readProjectPath(configPath, explicit) {
  if (explicit !== undefined) return validateProjectPath(explicit);
  return resolveProjectPath(loadConfiguration({ configPath }).values);
}

export function openProject({ projectPath }, { execute = spawnSync } = {}) {
  validateProjectPath(projectPath);
  const uri = 'vscode-remote://ssh-remote+gl-compute' + projectPath.split('/').map(encodeURIComponent).join('/');
  const result = execute('code', ['--new-window', '--folder-uri', uri], {
    encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'], timeout: 30000, killSignal: 'SIGTERM',
  });
  if (result.error || result.signal || result.status !== 0) {
    const reason = result.error?.code === 'ENOENT' ? 'VS Code command "code" was not found in this local WSL terminal.'
      : result.error?.code === 'ETIMEDOUT' ? 'VS Code window request timed out; check whether a window opened before retrying.'
      : result.error?.message ?? result.stderr?.trim() ?? `VS Code exited with code ${result.status}.`;
    throw new QueryError('VSCODE_OPEN_FAILED', reason);
  }
  return { requested: true, host: 'gl-compute', projectPath, uri };
}
