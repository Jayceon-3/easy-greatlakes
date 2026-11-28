const { runWslConnect } = require('./wsl-connect.cjs');
const { FIELDS } = require('./resource-editor.cjs');

const ENVIRONMENT = { wslDistribution: 'Ubuntu-22.04', wslUser: 'jason', wslRepositoryPath: '/home/jason/easy-greatlakes' };
function environment(settings) {
  return Object.fromEntries(Object.entries(ENVIRONMENT).map(([key, fallback]) => [key, settings.get(key, fallback)]));
}

function describeSnapshot(snapshot) {
  const { result, checkedAt, source } = snapshot;
  const lines = [
    `JobID: ${result.jobId ?? '—'}`, `State: ${result.state}`, `Node: ${result.node ?? 'not allocated'}`,
    `Elapsed: ${result.elapsed ?? '—'}`, `Time limit: ${result.timeLimit ?? '—'}`,
    `Time left: ${result.timeLeft ?? '—'}`, `Reason: ${result.reason ?? '—'}`,
  ];
  if (result.note) lines.push(result.note);
  if (result.requestedConfig) {
    lines.push('', 'Requested resources (saved at submission):');
    for (const field of FIELDS) lines.push(`${field.label}: ${result.requestedConfig[field.key] ?? '—'}`);
  } else lines.push('', 'Saved requested resources: unavailable.');
  lines.push('', `Snapshot: ${checkedAt.toLocaleString()}`, `Source: ${source}`, 'Manual refresh; remaining time is from this snapshot.',
    `WSL: ${snapshot.scope.wslDistribution} / ${snapshot.scope.wslUser}`, `Repository: ${snapshot.scope.wslRepositoryPath}`);
  return lines.join('\n');
}

function createJobStatus(vscode, output, { bridge = runWslConnect, now = () => new Date() } = {}) {
  const item = vscode.window.createStatusBarItem(vscode.StatusBarAlignment.Left, 20);
  item.name = 'Great Lakes Job Status';
  item.command = 'greatLakes.showJobStatus';
  let snapshot, lastError, pending, controller, disposed = false;
  let generation = 0;
  const currentSettings = () => vscode.workspace.getConfiguration('greatLakes');
  const sameScope = scope => JSON.stringify(scope) === JSON.stringify(environment(currentSettings()));
  function render(refreshing = false) {
    if (disposed) return;
    if (refreshing) item.text = '$(sync~spin) GL: Refreshing…';
    else if (lastError) item.text = `$(warning) GL: Unknown${snapshot?.result.jobId ? ` (#${snapshot.result.jobId})` : ''}`;
    else if (!snapshot) item.text = '$(server-environment) GL: Not checked';
    else {
      const job = snapshot.result;
      if (job.found) item.text = `$(server-environment) GL #${job.jobId}: ${job.state}${job.node ? ` ${job.node}` : ''}${job.timeLeft ? ` ${job.timeLeft}` : ''}`;
      else item.text = `$(server-environment) GL: ${({ NO_MANAGED_JOB: 'No managed job', NOT_IN_QUEUE: 'Not in queue', SUBMISSION_REJECTED: 'Request rejected', SUBMISSION_UNKNOWN: 'Submission unknown' })[job.state] ?? job.state}`;
    }
    item.tooltip = [
      lastError ? `Current status unknown: ${lastError}\nThe last successful snapshot below may be stale.` : '',
      snapshot ? describeSnapshot(snapshot) : 'No status query yet. Click to query the current managed job.',
      '\nClick to refresh and view details. This does not submit or cancel jobs.',
    ].filter(Boolean).join('\n\n');
  }
  function record(result, settings, source = 'Manual status query') {
    const scope = environment(settings);
    if (disposed || !sameScope(scope)) return;
    snapshot = { result: { ...result }, checkedAt: now(), scope, source };
    lastError = undefined;
    render();
  }
  function unknown(error, settings) {
    if (disposed || !sameScope(environment(settings))) return;
    lastError = error instanceof Error ? error.message : String(error);
    render();
  }
  function observe(action, result, settings, options = {}) {
    if (action === 'status') record(result, settings);
    if (action === 'connect') record({ ...result, found: true, requestedConfig: options.resources ?? null,
      note: 'Allocation confirmed by Connect. Refresh to obtain queue timing details.' }, settings, 'Connect result');
    if (action === 'stop') record({ ...result, found: !result.released, requestedConfig: snapshot?.result.jobId === result.jobId ? snapshot.result.requestedConfig : null,
      note: result.released ? 'Release confirmed. This job is no longer in the queue.' : 'Cancellation requested; release is not yet confirmed. Refresh to check.' }, settings, 'Release result');
  }
  async function refresh() {
    const version = generation;
    const scope = environment(currentSettings());
    const settings = { get: (key, fallback) => scope[key] ?? fallback };
    controller = new AbortController();
    render(true);
    try {
      const result = await bridge(vscode, settings, output, { action: 'status', signal: controller.signal });
      if (disposed || version !== generation) return;
      // The production bridge validates JSON; also guard injected/older bridges.
      if (!result || typeof result.found !== 'boolean' || typeof result.state !== 'string') throw new Error('Invalid managed status result.');
      record(result, settings);
      output.appendLine(`Status: ${result.state}; job ${result.jobId ?? 'none'}; node ${result.node ?? 'none'}`);
      void vscode.window.showInformationMessage('Great Lakes — Job Status', { modal: true, detail: describeSnapshot(snapshot) });
    } catch (error) {
      if (disposed || version !== generation) return;
      unknown(error, settings);
      output.appendLine(`Status query failed: ${lastError}`);
      void vscode.window.showErrorMessage(`Great Lakes status unknown: ${lastError}${snapshot ? ` Last successful snapshot: ${snapshot.checkedAt.toLocaleString()}.` : ''}`);
    } finally {
      if (!disposed && version === generation) render();
    }
  }
  function show() {
    if (disposed) return Promise.resolve();
    if (pending) return pending;
    pending = refresh().finally(() => { pending = undefined; });
    return pending;
  }
  const configuration = vscode.workspace.onDidChangeConfiguration?.(event => {
    if (!Object.keys(ENVIRONMENT).some(key => event.affectsConfiguration(`greatLakes.${key}`))) return;
    generation++;
    controller?.abort();
    snapshot = undefined;
    lastError = undefined;
    render();
  });
  render(); item.show();
  return {
    show, observe, unknown,
    dispose() { disposed = true; generation++; controller?.abort(); configuration?.dispose(); item.dispose(); },
  };
}

module.exports = { createJobStatus };
