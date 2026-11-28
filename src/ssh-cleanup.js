import { spawnSync } from 'node:child_process';

// -O exit talks only to the local master; it never opens a new SSH login.
// Close compute first, then the login transport used by its ProxyJump.
export function exitSshMasters(options, { execute = spawnSync, progress = () => {} } = {}) {
  const configArgs = options.sshConfig ? ['-F', options.sshConfig] : [];
  const connections = [...new Set(['gl-compute', options.host])].map(host => {
    let result;
    try {
      result = execute('ssh', [...configArgs, '-o', 'BatchMode=yes', '-O', 'exit', host], {
        encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'],
        env: { ...process.env, LC_ALL: 'C' }, timeout: 5000, killSignal: 'SIGKILL',
      });
    } catch (error) {
      result = { error };
    }
    if (!result.error && !result.signal && result.status === 0) {
      progress(`SSH ${host}: master exit requested.`);
      return { host, state: 'EXIT_REQUESTED' };
    }
    const message = (result.stderr ?? '').trim();
    if (!result.error && !result.signal && result.status === 255 &&
        /^(?:Control socket connect\(.+\): (?:No such file or directory|Connection refused)|No ControlPath specified for "-O" command)\r?$/m.test(message)) {
      progress(`SSH ${host}: no listening master.`);
      return { host, state: 'NOT_RUNNING' };
    }
    const reason = result.error?.message || message || `SSH control command exited with ${result.signal ?? result.status}.`;
    progress(`Resources released, but SSH ${host} cleanup failed: ${reason}`);
    return { host, state: 'FAILED', message: reason };
  });
  return { complete: connections.every(connection => connection.state !== 'FAILED'), connections };
}
