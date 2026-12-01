import { testLogin } from './login-test.js';
import { prepareComputeSsh } from './compute-ssh.js';
import { updateComputeHost } from './ssh-config.js';
import { stop } from './stop.js';
import { connect } from './connect.js';
import { parseArgs } from 'node:util';
import { queryStatus, validateOptions } from './status.js';
import { queryManagedStatus } from './managed-status.js';
import { readProjectPath, openProject } from './open.js';
import { loadConfiguration, resolveConnectConfig, resolveProjectPath, inspectConfiguration } from './config.js';
import { configure } from './configure.js';
import { stdin } from 'node:process';
import { readFileSync } from 'node:fs';

const VERSION = JSON.parse(readFileSync(new URL('../package.json', import.meta.url), 'utf8')).version;

const HELP = `Great Lakes development tool (run in local WSL, Node.js >= 20)

Usage:
  gl-dev --version
  gl-dev connect [--config gl-dev.config.json] [--no-wait] [--json] [--skip-ssh-update] [--prepare-ssh]
                 [--poll-interval 30] [--wait-timeout 1800] [--state-dir PATH]
                 [--account ACCOUNT] [--partition PARTITION] [--gpus N] [--cpus N]
                 [--memory 24G] [--time HH:MM:SS] [--dry-run]
                 [--retry-unsubmitted EXACT_REQUEST_NAME]
                 [--reuse-managed]
                 [--expected-job-id ID]
                 [--open] [--project-path /remote/project]
  gl-dev open [--project-path /remote/project] [--config gl-dev.config.json] [--json] [--dry-run]
  gl-dev login-test --login-user USER [--timeout 300] [--json]
  gl-dev config [--config PATH] [--json]
  gl-dev configure [--config PATH] [--show] [--json]
  gl-dev stop [--job-id EXPECTED_ID] [--no-wait] [--json] [--exit-ssh]
              [--poll-interval 15] [--wait-timeout 120] [--state-dir PATH]
  gl-dev status [JobID] [--host gl-login] [--json] [--timeout 120]
                       [--ssh-config /absolute/path/to/config] [--state-dir PATH]

Examples:
  npm run gl-dev -- connect
  node bin/gl-dev.js connect --gpus 2 --cpus 8 --memory 48G --time 06:00:00
  node bin/gl-dev.js connect --dry-run --json
  node bin/gl-dev.js status
  npm run gl-dev -- status 66262642
  node bin/gl-dev.js status 66262642 --json

Query the current user's Slurm queue using existing SSH settings and normal Okta authentication.
--timeout limits each SSH operation in seconds, including authentication (default: 120).
connect displays requested resources, submits/reuses a managed job, waits for its node, and updates gl-compute HostName.
Resource precedence: built-in defaults < --config file < command-line resource flags.
Config file selection: explicit --config > ~/.config/easy-greatlakes/config.json > ./gl-dev.config.json.
EASY_GREATLAKES_DATA_DIR selects separate config.json and state/ directories and disables implicit user/repository config fallback.
If neither implicit config exists, interactive connect opens Configure, saves user defaults, then continues.
Non-interactive/JSON connect requires configuration first: run gl-dev configure in a terminal.
--dry-run prints validated resources and exits without SSH or job/state changes.
--retry-unsubmitted NAME confirms that an unresolved request was never submitted.
It checks the queue first, then backs up the old record before retrying if absent.
Resource overrides apply only to this invocation; the configuration file is not modified.
--reuse-managed prefers the saved resources of a valid managed job or unresolved request.
It cannot be combined with resource overrides or --dry-run; defaults apply if a new allocation is needed.
--prepare-ssh authenticates the compute node in the current terminal before Remote SSH opens.
The SSH update uses --ssh-config or ~/.ssh/config, with validation and a backup.
--open includes --prepare-ssh and requests a new VS Code window after verification.
open only opens the current gl-compute target; it does not query, submit or cancel jobs.
Project path precedence: --project-path > projectPath in --config JSON.
stop cancels only the saved managed job, after checking its ID, name, and remote owner.
--exit-ssh also exits the gl-compute and login SSH masters after release is confirmed.
This disconnects sessions sharing those masters; cleanup failures do not undo job release.
status without a JobID inspects the saved managed job; explicit JobIDs must be ordinary integers.
Managed status also displays saved requested resources, not live allocated resources.
stop and status do not modify SSH settings.
Ctrl+C stops waiting and retains the job. Use gl-dev stop to release the managed allocation.
Exit codes: 0 = command succeeded (check released/ready fields); 1 = operation failed; 2 = invalid arguments; 130 = interrupted.`;

export function main(argv, { query = queryStatus, managedQuery = queryManagedStatus, runConnect = connect, runStop = stop, updateSsh = updateComputeHost, prepareSsh = prepareComputeSsh, openWindow = openProject, runConfigure = configure, runLoginTest = testLogin, loadConfig = loadConfiguration, interactive = Boolean(stdin.isTTY), out = console.log, err = console.error } = {}) {
  let values, positionals, tokens;
  try {
    ({ values, positionals, tokens } = parseArgs({
      args: argv,
      tokens: true,
      allowPositionals: true,
      options: {
        version: { type: 'boolean', default: false },
        config: { type: 'string' },
        'login-user': { type: 'string' },
        show: { type: 'boolean', default: false },
        snapshot: { type: 'boolean', default: false },
        'apply-file': { type: 'string' },
        'validate-file': { type: 'string' },
        account: { type: 'string' },
        partition: { type: 'string' },
        gpus: { type: 'string' },
        cpus: { type: 'string' },
        memory: { type: 'string' },
        time: { type: 'string' },
        'dry-run': { type: 'boolean', default: false },
        'retry-unsubmitted': { type: 'string' },
        'reuse-managed': { type: 'boolean', default: false },
        'expected-job-id': { type: 'string' },
        'no-wait': { type: 'boolean', default: false },
        'poll-interval': { type: 'string' },
        'wait-timeout': { type: 'string' },
        'prepare-ssh': { type: 'boolean', default: false },
        open: { type: 'boolean', default: false },
        'project-path': { type: 'string' },
        'skip-ssh-update': { type: 'boolean', default: false },
        'job-id': { type: 'string' },
        'exit-ssh': { type: 'boolean', default: false },
        'state-dir': { type: 'string' },
        help: { type: 'boolean', short: 'h' },
        host: { type: 'string', default: 'gl-login' },
        json: { type: 'boolean', default: false },
        timeout: { type: 'string', default: '120' },
        'ssh-config': { type: 'string' },
      },
    }));
    if (values.version) {
      if (positionals.length || tokens.some(token => token.kind === 'option' && token.name !== 'version')) throw new Error('--version must be used on its own.');
      out(VERSION);
      return 0;
    }
    if (values.help || argv.length === 0) {
      out(HELP);
      return 0;
    }
    if (values.open && (positionals[0] !== 'connect' || values['skip-ssh-update'])) throw new Error('--open requires connect with SSH updates enabled.');
    if (values.show && positionals[0] !== 'configure') throw new Error('--show is only supported by configure.');
    if ((values.snapshot || values['apply-file'] !== undefined || values['validate-file'] !== undefined) && positionals[0] !== 'configure') throw new Error('Configuration machine options require configure.');
    if (values['project-path'] !== undefined && !['connect', 'open'].includes(positionals[0])) throw new Error('--project-path requires connect or open.');
    if (values['prepare-ssh'] && (positionals[0] !== 'connect' || values['skip-ssh-update'])) throw new Error('--prepare-ssh requires connect with SSH updates enabled.');
    if (values['skip-ssh-update'] && positionals[0] !== 'connect') throw new Error('--skip-ssh-update is only supported by connect.');
    if (values['job-id'] && positionals[0] !== 'stop') throw new Error('--job-id is only supported by stop.');
    if (values['exit-ssh'] && positionals[0] !== 'stop') throw new Error('--exit-ssh is only supported by stop.');
    const resourceKeys = ['account', 'partition', 'gpus', 'cpus', 'memory', 'time'];
    if (values['expected-job-id'] !== undefined && (positionals[0] !== 'connect' || !/^[1-9]\d*$/.test(values['expected-job-id']))) {
      throw new Error('--expected-job-id requires connect and a positive JobID.');
    }
    if (values['reuse-managed'] && (positionals[0] !== 'connect' || values['dry-run'] || resourceKeys.some(key => values[key] !== undefined))) {
      throw new Error('--reuse-managed requires connect without resource overrides or --dry-run.');
    }
    if (values['retry-unsubmitted'] !== undefined && (positionals[0] !== 'connect' || !/^gldev-[a-f0-9]{24}$/.test(values['retry-unsubmitted']))) {
      throw new Error('--retry-unsubmitted requires connect and an exact gldev request name.');
    }
    if ((values['dry-run'] && !['connect', 'open'].includes(positionals[0])) || (positionals[0] !== 'connect' && resourceKeys.some(key => values[key] !== undefined))) {
      throw new Error('Resource overrides and --dry-run are only supported by connect.');
    }
    if (values['login-user'] !== undefined && positionals[0] !== 'login-test') throw new Error('--login-user requires login-test.');
    if (positionals[0] === 'configure') {
      if (positionals.length !== 1) throw new Error('Usage: gl-dev configure [--show] [--config PATH] [--json].');
      if (tokens.some(token => token.kind === 'option' && !['config', 'show', 'json', 'snapshot', 'apply-file', 'validate-file'].includes(token.name))) {
        throw new Error('Configure accepts only --show, --config and --json.');
      }
      if ([values.show, values.snapshot, values['apply-file'] !== undefined, values['validate-file'] !== undefined].filter(Boolean).length > 1) throw new Error('Choose one configure operation.');
      if ((values.snapshot || values['apply-file'] !== undefined || values['validate-file'] !== undefined) && !values.json) throw new Error('Configuration machine operations require --json.');
      return finishConfigure({ configPath: values.config, show: values.show, ...(values.snapshot ? { snapshot: true } : {}), ...(values['apply-file'] !== undefined ? { applyFile: values['apply-file'] } : {}), ...(values['validate-file'] !== undefined ? { validateFile: values['validate-file'] } : {}) }, values.json, { runConfigure, out, err });
    }
    if (positionals[0] === 'login-test') {
      if (positionals.length !== 1 || !/^[a-zA-Z0-9][a-zA-Z0-9_.-]*$/.test(values['login-user'] ?? '')) throw new Error('Usage: gl-dev login-test --login-user USER [--timeout 300] [--json].');
      validateOptions({ jobId: '1', host: values.host, timeout: Number(values.timeout) });
      return (async () => {
        try {
          const result = await runLoginTest({ host: values.host, timeout: Number(values.timeout), sshConfig: values['ssh-config'], loginUser: values['login-user'] });
          out(values.json ? JSON.stringify(result) : `Authenticated as ${result.user} on ${result.host}.`);
          return 0;
        } catch (error) {
          err(values.json ? JSON.stringify({ error: { code: error.code ?? 'LOGIN_TEST_FAILED', message: error.message } }) : error.message);
          return 1;
        }
      })();
    }
    if (positionals[0] === 'config') {
      if (positionals.length !== 1) throw new Error('Usage: gl-dev config [--config PATH] [--json].');
      const result = inspectConfiguration({ configPath: values.config });
      out(values.json ? JSON.stringify(result, null, 2) : `Configuration source: ${result.source.kind}\nPath: ${result.source.path ?? 'built-in defaults'}\n${JSON.stringify(result.config, null, 2)}`);
      return 0;
    }
    if (positionals[0] === 'open') {
      if (positionals.length !== 1) throw new Error('Usage: gl-dev open [--project-path PATH].');
      const projectPath = readProjectPath(values.config, values['project-path']);
      if (values['dry-run']) { out(JSON.stringify({ projectPath }, null, 2)); return 0; }
      if (!projectPath) throw new Error('Set projectPath in the config JSON or pass --project-path /remote/project.');
      return finishOpen({ projectPath }, values.json, { openWindow, out, err });
    }
    if (positionals[0] === 'stop') {
      if (positionals.length !== 1) throw new Error('Usage: gl-dev stop [options].');
      validateOptions({ jobId: values['job-id'] ?? '1', host: values.host, timeout: Number(values.timeout) });
      const pollInterval = Number(values['poll-interval'] ?? '15');
      const waitTimeout = Number(values['wait-timeout'] ?? '120');
      if (!Number.isInteger(pollInterval) || pollInterval < 15 || pollInterval > 300) throw new Error('Poll interval must be 15 to 300 seconds.');
      if (!Number.isInteger(waitTimeout) || waitTimeout < 0 || waitTimeout > 86400) throw new Error('Wait timeout must be 0 to 86400 seconds.');
      return finishManaged('stop', {
        host: values.host, timeout: Number(values.timeout), sshConfig: values['ssh-config'],
        exitSsh: values['exit-ssh'],
        expectedJobId: values['job-id'], noWait: values['no-wait'], stateDir: values['state-dir'], pollInterval, waitTimeout,
      }, values.json, { run: runStop, out, err });
    }
    if (positionals[0] === 'connect') {
      if (positionals.length !== 1) throw new Error('Usage: gl-dev connect [options].');
      const overrides = {};
      for (const key of resourceKeys) {
        if (values[key] === undefined) continue;
        if (['gpus', 'cpus'].includes(key)) {
          if (!/^[1-9]\d*$/.test(values[key])) throw new Error(`--${key} must be a positive integer.`);
          overrides[key] = Number(values[key]);
        } else overrides[key] = values[key];
      }
      validateOptions({ jobId: '1', host: values.host, timeout: Number(values.timeout) });
      const pollInterval = Number(values['poll-interval'] ?? '30');
      const waitTimeout = Number(values['wait-timeout'] ?? '1800');
      if (!Number.isInteger(pollInterval) || pollInterval < 15 || pollInterval > 300) throw new Error('Poll interval must be 15 to 300 seconds.');
      if (!Number.isInteger(waitTimeout) || waitTimeout < 0 || waitTimeout > 86400) throw new Error('Wait timeout must be 0 to 86400 seconds.');
      // Reject invalid invocation values before first-use configuration can save.
      resolveConnectConfig({ account: 'validation' }, overrides);
      if (values['project-path'] !== undefined) resolveProjectPath({}, values['project-path']);
      const read = () => loadConfig({ configPath: values.config });
      const loaded = read();
      const proceed = current => {
        const config = resolveConnectConfig(current.values, overrides);
        const projectPath = values.open || values['project-path'] !== undefined ? resolveProjectPath(current.values, values['project-path']) : undefined;
        if (values.open && !values['dry-run'] && !projectPath) throw new Error('Set projectPath in the config JSON or pass --project-path before connecting with --open.');
        const summary = `Account: ${config.account}\nPartition: ${config.partition}\nGPUs: ${config.gpus}\nCPUs: ${config.cpus}\nCPU memory: ${config.memory}\nTime limit: ${config.time}`;
        if (values['dry-run']) {
          out(values.json ? JSON.stringify(config, null, 2) : summary);
          return 0;
        }
        err(values['reuse-managed'] ? 'Checking for an existing managed job before using default resources...' : `Requested resources:\n${summary}`);
        return finishManaged('connect', {
          retryUnsubmitted: values['retry-unsubmitted'],
          reuseManaged: values['reuse-managed'],
          expectedJobId: values['expected-job-id'],
          config, prepareSsh: values['prepare-ssh'] || values.open, open: values.open, projectPath, skipSshUpdate: values['skip-ssh-update'], host: values.host, timeout: Number(values.timeout), sshConfig: values['ssh-config'],
          noWait: values['no-wait'], stateDir: values['state-dir'], pollInterval, waitTimeout,
        }, values.json, { run: runConnect, updateSsh, prepareSsh, openWindow, out, err });
      };
      if ((loaded.source.kind === 'defaults' || (values.config === undefined && !loaded.values.account)) && !values['dry-run']) {
        return firstRunConnect({ json: values.json, interactive }, { runConfigure, read, proceed, out, err });
      }
      return proceed(loaded);
    }
    if (positionals[0] === 'status' && positionals.length === 1) {
      validateOptions({ jobId: '1', host: values.host, timeout: Number(values.timeout) });
      return finishManaged('status', {
        host: values.host, timeout: Number(values.timeout), sshConfig: values['ssh-config'], stateDir: values['state-dir'],
      }, values.json, { run: managedQuery, out, err });
    }
    if (positionals.length !== 2 || positionals[0] !== 'status') {
      throw new Error('Usage: gl-dev status [JobID]; use --help for details.');
    }
    // Validate before invoking even an injected query implementation.
    validateOptions({ jobId: positionals[1], host: values.host, timeout: Number(values.timeout) });
  } catch (error) {
    err(`Invalid arguments: ${error.message}`);
    return 2;
  }
  try {
    const result = query({
      jobId: positionals[1], host: values.host, timeout: Number(values.timeout),
      sshConfig: values['ssh-config'],
    });
    if (values.json) {
      out(JSON.stringify(result, null, 2));
    } else printStatus(result, out);
    return 0;
  } catch (error) {
    if (values.json) err(JSON.stringify({ error: { code: error.code ?? 'UNKNOWN_ERROR', message: error.message } }));
    else err(`Query failed: ${error.message}`);
    return 1;
  }
}

async function firstRunConnect({ json, interactive }, { runConfigure, read, proceed, out, err }) {
  const report = (code, message) => err(json ? JSON.stringify({ error: { code, message } }) : `Connect setup failed: ${message}`);
  if (json || !interactive) {
    report('CONFIGURATION_REQUIRED', 'No complete user or repository configuration was found. Run node bin/gl-dev.js configure in an interactive WSL terminal, then retry connect.');
    return 1;
  }
  try {
    err('No complete user or repository configuration was found. Set your defaults before connecting. Saving writes the selected environment’s user configuration file, then this connection continues. Connection flags apply only to this invocation.');
    const saved = await runConfigure({}, { print: err });
    if (!saved.saved) {
      out('Connect cancelled; no configuration was saved and no connection was started.');
      return 0;
    }
    err(`Configuration saved: ${saved.path}${saved.backupPath ? `\nBackup: ${saved.backupPath}` : ''}`);
    const loaded = read();
    if (loaded.source.kind === 'defaults') throw new Error('The saved configuration could not be loaded. Run configure --show before retrying connect.');
    return await proceed(loaded);
  } catch (error) {
    report(error.code ?? 'CONFIGURE_FAILED', error.message);
    return error.code === 'INTERRUPTED' ? 130 : 1;
  }
}

async function finishConfigure(options, json, { runConfigure, out, err }) {
  try {
    const result = await runConfigure(options, { print: err });
    if (json) out(JSON.stringify(result, null, 2));
    else if (options.show) out(`Configuration source: ${result.source.kind}\nPath: ${result.source.path ?? 'built-in defaults'}\nDefault save destination: ${result.savePath}\n${JSON.stringify(result.config, null, 2)}`);
    else if (result.saved) out(`Configuration saved: ${result.path}${result.backupPath ? `\nBackup: ${result.backupPath}` : ''}`);
    else out('Configuration cancelled; no changes saved.');
    return 0;
  } catch (error) {
    if (json) err(JSON.stringify({ error: { code: error.code ?? 'CONFIGURE_FAILED', message: error.message } }));
    else err(`Configure failed: ${error.message}`);
    return error.code === 'INTERRUPTED' ? 130 : 1;
  }
}

function printStatus(result, out) {
  out(`Job ID: ${result.jobId ?? '—'}\nState: ${result.state}\nNode: ${result.node ?? '—'}`);
  if (result.jobName) out(`Managed job: ${result.jobName}`);
  if (result.found) {
    out(`Elapsed: ${result.elapsed}\nTime limit: ${result.timeLimit}\nTime left: ${result.timeLeft}\nReason: ${result.reason}`);
  } else if (result.note) out(result.note);
  if (Object.hasOwn(result, 'requestedConfig')) {
    const config = result.requestedConfig;
    out(config
      ? `Requested resources (saved at submission):\nAccount: ${config.account}\nPartition: ${config.partition}\nGPUs: ${config.gpus}\nCPUs: ${config.cpus}\nCPU memory: ${config.memory}\nRequested time limit: ${config.time}`
      : 'Requested resources: unavailable in the saved job record.');
  }
}

async function finishOpen(options, json, { openWindow, out, err }) {
  try {
    const result = await openWindow(options);
    out(json ? JSON.stringify(result, null, 2) : `VS Code window requested: ${options.projectPath}`);
    return 0;
  } catch (error) {
    if (json) err(JSON.stringify({ error: { code: error.code ?? 'VSCODE_OPEN_FAILED', message: error.message } }));
    else err(`Open failed: ${error.message}`);
    return 1;
  }
}

async function finishManaged(action, options, json, { run, updateSsh, prepareSsh, openWindow, out, err }) {
  const controller = new AbortController();
  const interrupt = () => controller.abort();
  process.once('SIGINT', interrupt);
  process.once('SIGTERM', interrupt);
  try {
    const result = await run({ ...options, signal: controller.signal }, { progress: err });
    if (action === 'connect' && result.ready && !options.skipSshUpdate) {
      try {
        result.sshConfigUpdate = updateSsh({ node: result.node, sshConfig: options.sshConfig });
        err(`gl-compute now targets ${result.node}. Config: ${result.sshConfigUpdate.path}`);
        if (result.sshConfigUpdate.backupPath) err(`SSH configuration backup: ${result.sshConfigUpdate.backupPath}`);
      } catch (error) {
        error.code = 'SSH_CONFIG_UPDATE_FAILED';
        error.message = `Job ${result.jobId} remains allocated on ${result.node}. SSH configuration update failed: ${error.message} Rerun connect after fixing the configuration; it will reuse the managed job.`;
        throw error;
      }
    }
    if (action === 'connect' && result.ready && options.prepareSsh) {
      try {
        result.computeSsh = prepareSsh({ ...options, node: result.node }, { progress: err });
      } catch (error) {
        error.message = `Job ${result.jobId} remains allocated on ${result.node}. ${error.message}`;
        throw error;
      }
    }
    if (action === 'connect' && result.ready && options.open) {
      if (controller.signal.aborted) throw new Error(`Interrupted. Job ${result.jobId} is retained; no window was requested.`);
      try { result.window = await openWindow({ projectPath: options.projectPath }); }
      catch (error) {
        error.code = 'VSCODE_OPEN_FAILED';
        error.message = `Job ${result.jobId} remains allocated on ${result.node}. SSH is prepared, but opening VS Code failed: ${error.message} Retry gl-dev open; do not resubmit the allocation.`;
        throw error;
      }
    }
    if (json) out(JSON.stringify(result, null, 2));
    else if (action === 'status') printStatus(result, out);
    else {
      out(`Job ID: ${result.jobId}\nState: ${result.state}\nNode: ${result.node ?? '—'}`);
      if (action === 'stop') out(result.released ? 'No managed allocation remains in the queue.' : 'Cancellation requested; release is not confirmed yet. Rerun stop to verify.');
      else out(result.ready ? (options.skipSshUpdate ? 'Allocation ready. SSH update skipped.' : 'Allocation ready. gl-compute updated; connect with Remote SSH.') : 'Allocation pending. Rerun connect to resume waiting.');
      if (result.window) out(`VS Code window requested: ${options.projectPath}`);
    }
    return 0;
  } catch (error) {
    if (json) err(JSON.stringify({ error: { code: error.code ?? `${action.toUpperCase()}_FAILED`, message: error.message } }));
    else err(`${action} failed: ${error.message}`);
    return controller.signal.aborted ? 130 : 1;
  } finally {
    process.removeListener('SIGINT', interrupt);
    process.removeListener('SIGTERM', interrupt);
  }
}
