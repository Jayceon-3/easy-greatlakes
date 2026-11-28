const { FIELDS, validateResourceConfig, editResourceConfig } = require('./resource-editor.cjs');

function resourceSummary(config) {
  return FIELDS.map(field => `${field.label}: ${config[field.key]}`).join('\n');
}

async function selectConnectionResources(vscode, settings, output, { bridge, signal, editor = editResourceConfig } = {}) {
  const run = bridge ?? require('./wsl-connect.cjs').runWslConnect;
  let initialConfig;
  while (!signal?.aborted) {
    const selection = await editor(vscode, settings, output, {
      signal, initialConfig,
      loadDefaults: (_v, _s, _o, options) => run(_v, _s, _o, { ...options, action: 'config', maxWaitMs: 30000 }),
    });
    if (!selection || signal?.aborted) return undefined;
    initialConfig = validateResourceConfig(selection.config);
    // The CLI is authoritative; validation is a dry run and cannot allocate.
    let config = validateResourceConfig(await run(vscode, settings, output, {
      action: 'config', resources: initialConfig, signal, maxWaitMs: 30000,
    }));
    if (signal?.aborted) return undefined;
    const job = await run(vscode, settings, output, { action: 'status', signal });
    if (signal?.aborted) return undefined;
    if (!job || typeof job.found !== 'boolean') throw new Error('Invalid managed status. No allocation was requested.');
    if (!job.found) {
      if (!['NO_MANAGED_JOB', 'NOT_IN_QUEUE', 'SUBMISSION_REJECTED'].includes(job.state)) {
        throw new Error(job.note ?? 'The previous request is unresolved. Inspect its status before requesting resources.');
      }
      const confirmed = await vscode.window.showWarningMessage('Connect with these Great Lakes resources?', {
        modal: true, detail: `${resourceSummary(config)}\n\nThis may submit a new allocation. Changes apply only to this connection; the JSON defaults remain unchanged.`,
      }, 'Connect', 'Back to Resources');
      if (signal?.aborted) return undefined;
      if (confirmed === 'Back to Resources') continue;
      return confirmed === 'Connect' ? { config } : undefined;
    }
    if (!/^[1-9]\d*$/.test(job.jobId ?? '') || !['RUNNING', 'PENDING', 'CONFIGURING'].includes(job.state)) {
      throw new Error(`The managed job is ${job.state}. No new allocation was requested.`);
    }
    const existing = validateResourceConfig(job.requestedConfig);
    const differences = FIELDS.filter(field => existing[field.key] !== config[field.key]);
    const title = differences.length ? `Job ${job.jobId} uses different resources` : `Connect to existing job ${job.jobId}?`;
    const detail = differences.length
      ? differences.map(field => `${field.label}: current ${existing[field.key]} → selected ${config[field.key]}`).join('\n') + '\n\nConnecting to the existing job keeps its original resources and time limit. To request different resources, release it separately first.'
      : `${resourceSummary(existing)}\n\nThis reuses the existing allocation; it does not restart or extend its runtime.`;
    const confirmed = await vscode.window.showWarningMessage(title, {
      modal: true, detail: `JobID: ${job.jobId}\nNode: ${job.node ?? 'not allocated'}\nState: ${job.state}\n\n${detail}`,
    }, 'Connect Existing Job', 'Back to Resources');
    if (signal?.aborted) return undefined;
    if (confirmed === 'Back to Resources') continue;
    if (confirmed !== 'Connect Existing Job') return undefined;
    config = existing;
    output.appendLine(`Confirmed reuse of job ${job.jobId} with its saved resources.`);
    return { config, expectedJobId: job.jobId };
  }
  return undefined;
}

module.exports = { selectConnectionResources };
