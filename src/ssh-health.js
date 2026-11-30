import { spawnSync } from 'node:child_process';

export const KEEPALIVE_ARGS = ['-o', 'ServerAliveInterval=15', '-o', 'ServerAliveCountMax=2'];

// A local master can survive suspend even though its network connection is dead.
// Probe transport before sending any operation, especially sbatch/scancel: those
// operations must never be replayed merely because their response was lost.
export function recoverSshConnection(options, execute = spawnSync) {
  const configArgs = options.sshConfig ? ['-F', options.sshConfig] : [];
  const settings = {
    encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'],
    timeout: Math.min(options.timeout * 1000, 10000), killSignal: 'SIGKILL',
  };
  const check = execute('ssh', [...configArgs, '-O', 'check', options.host], settings);
  // No local master means normal SSH should handle login and diagnostics.
  if (check.error || check.signal || check.status !== 0) return;
  const probe = execute('ssh', [...configArgs, '-T', '-o', 'BatchMode=yes',
    '-o', 'ControlMaster=no', '-o', 'ControlPersist=no',
    '-o', 'ConnectTimeout=5', '-o', 'ConnectionAttempts=1',
    ...KEEPALIVE_ARGS, options.host, 'true'], settings);
  if (!probe.error && !probe.signal && probe.status === 0) return;
  // Only transport failure or a bounded probe timeout warrants disconnection.
  if (probe.error?.code !== 'ETIMEDOUT' &&
      (probe.error || probe.signal || probe.status !== 255)) {
    throw new Error(`SSH health check for ${options.host} failed; existing connection was preserved.`);
  }
  const closed = execute('ssh', [...configArgs, '-O', 'exit', options.host], { ...settings, timeout: 5000 });
  // Keepalive may have retired the master while the probe was timing out.
  const alreadyGone = !closed.error && !closed.signal && closed.status === 255 &&
    /^Control socket connect\(.+\): (?:No such file or directory|Connection refused)\r?$/m.test(closed.stderr ?? '');
  if (!alreadyGone && (closed.error || closed.signal || closed.status !== 0)) {
    throw new Error(`Could not reset unresponsive SSH connection for ${options.host}. Run ssh -O exit ${options.host} in WSL and retry.`);
  }
  // stderr keeps CLI JSON stdout intact and explains a possible new Okta prompt.
  process.stderr.write(`Reset unresponsive SSH connection for ${options.host}; reconnecting. Password/Okta may be required.\n`);
}
