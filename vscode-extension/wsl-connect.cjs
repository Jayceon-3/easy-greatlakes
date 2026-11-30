const fs = require('node:fs/promises');
const { win32 } = require('node:path');
const { randomUUID } = require('node:crypto');
const { environmentValues, frozenSettings, validateEnvironment, resolveEnvironment } = require('./environment.cjs');
const { validateProjectPath } = require('./open-project.cjs');

function quote(value) { return "'" + String(value).replaceAll("'", "'\"'\"'") + "'"; }

function buildRequest(settings, id = randomUUID(), { action = 'connect', expectedJobId, resources, payload, loginUser } = {}) {
  if (!['connect', 'status', 'stop', 'config', 'project', 'configure-read', 'configure-check', 'configure-save', 'login-test'].includes(action)) throw new Error('Invalid CLI action.');
  if (action === 'login-test' && !/^[a-zA-Z0-9][a-zA-Z0-9_.-]*$/.test(loginUser ?? '')) throw new Error('Login test requires a Great Lakes username.');
  if (action === 'stop' && !/^[1-9]\d*$/.test(expectedJobId ?? '')) throw new Error('Release requires an explicit JobID.');
  if (expectedJobId !== undefined && !/^[1-9]\d*$/.test(expectedJobId)) throw new Error('Invalid expected JobID.');
  if (resources !== undefined && !['connect', 'config'].includes(action)) throw new Error('Resource parameters require connect or config.');
  const resourceFlags = resources === undefined ? '' : Object.entries(require('./resource-editor.cjs').validateResourceConfig(resources))
    .map(([key, value]) => ` --${key} ${quote(String(value))}`).join('');
  const localPreview = ['config', 'project'].includes(action) || action.startsWith('configure-');
  const label = action === 'login-test' ? 'Login Test' : action === 'connect' ? 'Connect' : action === 'stop' ? 'Release' : localPreview ? 'Configuration' : 'Status';
  const environment = environmentValues(settings);
  validateEnvironment(environment);
  const { wslDistribution: distribution, wslUser: user, dataDirectory } = environment;
  const repository = settings.get('cliDirectory');
  if (validateProjectPath(repository)) throw new Error('Managed CLI directory is unavailable.');
  if (!/^[a-f0-9-]+$/.test(id)) throw new Error('Invalid request ID.');
  const directory = `/tmp/gl-dev-extension-${id}`;
  const windowsDirectory = `\\\\wsl.localhost\\${distribution}\\tmp\\gl-dev-extension-${id}`;
  if (['configure-check', 'configure-save'].includes(action) && !payload) throw new Error('Configuration payload required.');
  const command = action === 'login-test' ? `login-test --json --timeout 300 --login-user ${quote(loginUser)}` : action === 'connect' ? `connect --json --prepare-ssh${resources === undefined ? ' --reuse-managed' : resourceFlags}${expectedJobId ? ` --expected-job-id ${quote(expectedJobId)}` : ''}`
    : action === 'stop' ? `stop --json --job-id ${quote(expectedJobId)} --exit-ssh` : action === 'config' ? `connect --dry-run --json${resourceFlags}` : action === 'project' ? 'open --dry-run --json' : action === 'configure-read' ? 'configure --snapshot --json' : action === 'configure-check' ? `configure --validate-file ${quote(`${directory}/payload.json`)} --json` : action === 'configure-save' ? `configure --apply-file ${quote(`${directory}/payload.json`)} --json` : 'status --json';
  const script = [
    'umask 077',
    `mkdir -p -m 700 -- ${quote(directory)} || exit 1`,
    'gl_finalize() {',
    '  gl_status=$?',
    '  trap - EXIT INT TERM',
    `  if [ -f ${quote(`${directory}/result.tmp`)} ]; then`,
    `    mv -- ${quote(`${directory}/result.tmp`)} ${quote(`${directory}/result.json`)}`,
    '  else',
    `    : > ${quote(`${directory}/result.json`)}`,
    '  fi',
    `  printf '%s' "$gl_status" > ${quote(`${directory}/exit.tmp`)}`,
    `  mv -- ${quote(`${directory}/exit.tmp`)} ${quote(`${directory}/exit`)}`,
    '  if [ "$gl_status" -ne 0 ]; then',
    `    printf "\\nGreat Lakes ${label} failed (exit %s). Review the terminal output above.\\n" "$gl_status" >&2`,
    ...(localPreview ? [] : ['    if [ -t 0 ]; then read -r -p "Press Enter to close this terminal... " gl_unused || :; fi']),
    '  fi',
    '}',
    'trap gl_finalize EXIT',
    "trap 'exit 130' INT",
    "trap 'exit 143' TERM",
    // The conditional also works when interactive startup enables errexit.
    `if (cd ${quote(repository)} && ${dataDirectory ? `EASY_GREATLAKES_DATA_DIR=${quote(dataDirectory)} ` : 'env -u EASY_GREATLAKES_DATA_DIR '}node bin/gl-dev.js ${command}) > ${quote(`${directory}/result.tmp`)}; then`,
    '  exit 0',
    'else',
    '  exit "$?"',
    'fi',
  ].join('\n');
  return { action, expectedJobId, loginUser, label, payload, directory: windowsDirectory, scriptPath: `${directory}/run.sh`, distribution, user, repository, script };
}

async function prepareRequest(request, files = fs) {
  // Stage literal UTF-8 bytes: do not pass multi-line shell code through Windows argv.
  await files.mkdir(request.directory, { mode: 0o700 });
  if (request.payload) await files.writeFile(win32.join(request.directory, 'payload.json'), JSON.stringify(request.payload), { encoding: 'utf8', flag: 'wx', mode: 0o600 });
  await files.writeFile(win32.join(request.directory, 'run.sh'), request.script, { encoding: 'utf8', flag: 'wx', mode: 0o600 });
}

async function runWslConnect(vscode, settings, output, {
  action = 'connect', expectedJobId, resources, payload, loginUser, platform = process.platform, files = fs, request, pollMs = 750, signal, ioTimeoutMs = 10000, maxWaitMs = 40 * 60 * 1000, prepare = prepareRequest, ensureRuntime = require('./cli-runtime.cjs').ensureRuntime,
} = {}) {
  if (platform !== 'win32') throw new Error('This command must run in the Windows local extension host. Install this extension locally, not in WSL.');
  if (signal?.aborted) throw new Error('Operation monitoring cancelled before WSL discovery.');
  if (!request) {
    const resolved = await resolveEnvironment(settings, { platform });
    const runtime = await ensureRuntime(resolved, output);
    if (signal?.aborted) throw new Error('Operation cancelled before CLI startup.');
    request = buildRequest(runtime, undefined, { action, expectedJobId, resources, payload, loginUser });
  }
  const label = request.label ?? 'Connect';
  const configurationAction = ['config', 'project'].includes(request.action) || request.action?.startsWith('configure-');
  const interruptionNote = request.action === 'stop'
    ? 'Cancellation may already have been sent; check job status before retrying.'
    : request.action === 'configure-save'
      ? 'Saving may already have completed. Inspect configure --show before editing again; no automatic retry is performed.'
      : configurationAction ? 'No SSH or job operations were requested.' : 'No cancellation was sent. Any submitted job is retained.';
  if (signal?.aborted) throw new Error(`${label} monitoring cancelled.`);
  output.appendLine(`Running WSL ${label.toLowerCase()}: ${request.distribution}, user ${request.user}, managed CLI ${request.repository}`);
  try {
    await prepare(request, files);
  } catch (error) {
    throw new Error(`Could not stage the WSL launcher at ${request.directory}: ${error.message}. Check the WSL distribution/user and Windows WSL file-share access.`);
  }
  if (signal?.aborted) throw new Error(`${label} monitoring cancelled before terminal startup.`);
  if (settings.get('dataDirectory', '')) output.appendLine(`Custom data directory: ${settings.get('dataDirectory')}`);
  output.appendLine(`Launcher file: ${request.scriptPath}`);
  // An actual VS Code terminal gives SSH a controlling TTY for password/Okta prompts.
  // stdout carries only JSON to a private per-request file; stderr stays visible.
  const terminal = vscode.window.createTerminal({
    name: `Great Lakes ${label}`, shellPath: 'wsl.exe',
    shellArgs: ['--distribution', request.distribution, '--user', request.user, '--exec', 'bash', '-i', request.scriptPath],
    isTransient: true,
  });
  // Configuration reads cannot prompt for SSH credentials; keep them unobtrusive.
  if (!['config', 'project'].includes(request.action) && !request.action?.startsWith('configure-')) terminal.show(true);
  return new Promise((resolve, reject) => {
    let settled = false, busy = false, closed = false;
    let timer;
    let subscription;
    const started = Date.now();
    const aborted = () => finish(new Error(`${label} monitoring cancelled. The CLI may still be running; check its terminal. ${interruptionNote}`));
    async function boundedRead(path) {
      let timeout;
      try {
        return await Promise.race([
          files.readFile(path, 'utf8'),
          new Promise((_, reject) => { timeout = setTimeout(() => reject(new Error(`WSL result file access timed out. Check the ${label} terminal and WSL file share.`)), ioTimeoutMs); }),
        ]);
      } finally { clearTimeout(timeout); }
    }
    function finish(error, value) {
      if (settled) return;
      settled = true;
      clearInterval(timer);
      subscription?.dispose();
      signal?.removeEventListener('abort', aborted);
      if (error) reject(error); else resolve(value);
    }
    async function poll() {
      if (settled || busy) return;
      if (Date.now() - started >= maxWaitMs) { finish(new Error(`${label} monitoring timed out. Inspect the CLI terminal before retrying. ${interruptionNote}`)); return; }
      busy = true;
      try {
        const rawExit = await boundedRead(win32.join(request.directory, 'exit'));
        const exit = rawExit.trim();
        if (settled) return;
        if (!/^\d+$/.test(exit)) throw new Error(`Invalid CLI exit status ${JSON.stringify(rawExit)}. Inspect ${request.directory} and the retained Great Lakes ${label} terminal.`);
        if (Number(exit) === 130 || Number(exit) === 143) throw new Error(`${label} was interrupted. ${interruptionNote} No remote window was opened.`);
        if (Number(exit) !== 0) {
          if (['config', 'project'].includes(request.action) || request.action?.startsWith('configure-')) terminal.show(true);
          throw new Error(`WSL ${label.toLowerCase()} exited with code ${exit}. Check the Great Lakes ${label} terminal${configurationAction ? ' for the configuration error' : ' and job status before retrying'}.`);
        }
        const text = await boundedRead(win32.join(request.directory, 'result.json'));
        if (settled) return;
        const result = JSON.parse(text);
        validateResult(result, request.action ?? 'connect', request.expectedJobId, request.loginUser);
        try { await files.rm(request.directory, { recursive: true, force: true }); }
        catch (error) { output.appendLine(`Could not remove temporary result files: ${error.message}`); }
        finish(null, result);
      } catch (error) {
        if (error.code !== 'ENOENT') finish(error);
        else if (closed || terminal.exitStatus) finish(new Error(`WSL terminal exited without a complete result (terminal exit code: ${terminal.exitStatus?.code ?? 'unknown'}). Launcher: ${request.scriptPath}. Check the terminal output before retrying. ${interruptionNote}`));
      } finally { busy = false; if (closed && !settled) poll(); }
    }
    subscription = vscode.window.onDidCloseTerminal(endedTerminal => {
      if (endedTerminal === terminal) {
        closed = true;
        if (!busy) poll();
      }
    });
    signal?.addEventListener('abort', aborted, { once: true });
    if (signal?.aborted) { aborted(); return; }
    timer = setInterval(poll, pollMs);
    poll();
  });
}

function validateResult(result, action, expectedJobId, loginUser) {
  if (action === 'login-test') {
    if (result?.host !== 'gl-login' || result.authenticated !== true || result.user !== loginUser) throw new Error('Login test did not confirm the expected Great Lakes username.');
    return;
  }
  if (action.startsWith('configure-')) {
    if (!result || typeof result.config !== 'object' || !result.config || Array.isArray(result.config)) throw new Error('Invalid configuration result.');
    if (action === 'configure-read') {
      if (!result.source || !['explicit', 'user', 'repository', 'defaults'].includes(result.source.kind) || !/^sha256-[a-f0-9]{64}$/.test(result.revision ?? '') || validateProjectPath(result.savePath)) throw new Error('Invalid configuration snapshot.');
    } else {
      require('./resource-editor.cjs').validateResourceConfig(result.config);
      if (result.config.projectPath !== undefined && validateProjectPath(result.config.projectPath)) throw new Error('Invalid saved project path.');
      if (action === 'configure-save' ? result.saved !== true || validateProjectPath(result.path) : validateProjectPath(result.savePath)) throw new Error('Invalid configuration save/validation result.');
    }
    return;
  }

  if (action === 'project') {
    if (!result || (result.projectPath !== null && validateProjectPath(result.projectPath))) throw new Error('Invalid CLI project path result.');
    return;
  }
  if (action === 'config') {
    require('./resource-editor.cjs').validateResourceConfig(result);
    return;
  }
  if (!result || result.host !== 'gl-login' || typeof result.state !== 'string') throw new Error('Invalid CLI result or unexpected login host.');
  const validId = /^[1-9]\d*$/.test(result.jobId ?? '');
  if (action === 'status') {
    if (typeof result.found !== 'boolean' || (result.found ? !validId || !/^gldev-[a-f0-9]{24}$/.test(result.jobName ?? '') : result.jobId !== null && !validId)) throw new Error('Invalid CLI managed status result.');
  } else if (action === 'stop') {
    if (result.jobId !== expectedJobId || typeof result.released !== 'boolean' || (result.released ? result.state !== 'NOT_IN_QUEUE' : result.cancellationRequested !== true)) throw new Error('Invalid CLI release result or mismatched JobID.');
    if (result.sshCleanup !== undefined) {
      const cleanup = result.sshCleanup;
      if (!result.released || !cleanup || typeof cleanup.complete !== 'boolean' || !Array.isArray(cleanup.connections) ||
          cleanup.connections.length !== 2 || !['gl-compute', 'gl-login'].every((host, index) => {
            const connection = cleanup.connections[index];
            return connection?.host === host && ['EXIT_REQUESTED', 'NOT_RUNNING', 'FAILED'].includes(connection.state) &&
              (connection.message === undefined || typeof connection.message === 'string');
          }) || cleanup.complete !== cleanup.connections.every(connection => connection.state !== 'FAILED')) {
        throw new Error('Invalid CLI SSH cleanup result.');
      }
    }
  } else {
    if (typeof result.ready !== 'boolean' || !validId) throw new Error('Invalid CLI connect result.');
    if (expectedJobId && result.jobId !== expectedJobId) throw new Error('The connected job differs from the confirmed JobID.');
    if (result.ready && (!result.sshConfigUpdate || result.sshConfigUpdate.node !== result.node || !/^gl\d+$/.test(result.node) || !result.computeSsh?.ready || result.computeSsh.node !== result.node)) {
      throw new Error('CLI did not confirm a valid allocation, SSH update and reusable authenticated compute connection. No remote window will be opened.');
    }
  }
}

function waitForOperation(task, signal) {
  return new Promise((resolve, reject) => {
    const aborted = () => reject(new Error('Stopped waiting for Connect. The CLI may still run in its terminal. No job was cancelled.'));
    signal.addEventListener('abort', aborted, { once: true });
    if (signal.aborted) aborted();
    Promise.resolve(task).then(resolve, reject).finally(() => signal.removeEventListener('abort', aborted));
  });
}

function createConnectProject(vscode, output, { bridge = runWslConnect, selectResources = require('./connect-resources.cjs').selectConnectionResources, loadProjectPath, configure, ensureConfiguration = require('./configure.cjs').ensureConnectionConfiguration, resolve = resolveEnvironment } = {}) {
  let running = false;
  let controller;
  const run = async () => {
    if (running) {
      const action = await vscode.window.showInformationMessage('Great Lakes Connect is already running. See its terminal, or stop waiting to clear this operation.', 'Stop Waiting');
      if (action === 'Stop Waiting') controller?.abort();
      return;
    }
    running = true;
    const operation = new AbortController();
    controller = operation;
    try {
      if (!vscode.extensions.getExtension('ms-vscode-remote.remote-ssh')) throw new Error('Install and enable Remote - SSH locally.');
      const configuration = vscode.workspace.getConfiguration('greatLakes');
      const settings = await waitForOperation(resolve(frozenSettings(environmentValues(configuration))), operation.signal);
      if (operation.signal.aborted) return;
      const current = await waitForOperation(ensureConfiguration(vscode, settings, output, { bridge, configure: configure ?? require('./configure.cjs').createConfigure(vscode, output, { bridge, resolve }), signal: operation.signal }), operation.signal);
      if (!current || operation.signal.aborted) return;
      // First-use setup must finish before resolving a folder or querying jobs.
      const { getProjectPath, openProjectWindow } = require('./open-project.cjs');
      const projectPath = await waitForOperation(getProjectPath(vscode, {
        isolated: Boolean(settings.get('dataDirectory', '')),
        loadProjectPath: loadProjectPath ?? (async () => current.config.projectPath === '' ? null : current.config.projectPath ?? null),
      }), operation.signal);
      if (projectPath === undefined || operation.signal.aborted) return;
      const selection = await waitForOperation(selectResources(vscode, settings, output, { bridge, signal: operation.signal }), operation.signal);
      if (!selection || operation.signal.aborted) return;
      const result = await waitForOperation(bridge(vscode, settings, output, {
        action: 'connect', resources: selection.config, expectedJobId: selection.expectedJobId, signal: operation.signal,
      }), operation.signal);
      if (operation.signal.aborted) return;
      output.appendLine(`Job ${result.jobId}: ${result.state}; node ${result.node ?? 'not allocated'}`);
      if (!result.ready) {
        void vscode.window.showInformationMessage(`Job ${result.jobId} is ${result.state}. Run Great Lakes: Connect and Open Project again to resume. The job is retained.`);
        return;
      }
      await waitForOperation(openProjectWindow(vscode, output, projectPath), operation.signal);
    } catch (error) {
      output.appendLine(`Connect failed: ${error.message}`);
      void vscode.window.showErrorMessage(`Great Lakes: ${error.message}`);
    } finally { running = false; }
  };
  run.cancel = () => controller?.abort();
  return run;
}

module.exports = { buildRequest, prepareRequest, runWslConnect, createConnectProject };
