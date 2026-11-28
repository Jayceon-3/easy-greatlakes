const FIELDS = Object.freeze([
  { key: 'gpus', label: 'GPU count', hint: 'Positive integer, e.g. 1', numeric: true },
  { key: 'cpus', label: 'CPU cores', hint: 'CPUs per task, e.g. 4', numeric: true },
  { key: 'memory', label: 'CPU memory', hint: 'CPU memory, not GPU memory; e.g. 24G or 24000M' },
  { key: 'time', label: 'Time limit', hint: 'Allocation runtime, not SSH timeout; HH:MM:SS, e.g. 01:00:00' },
  { key: 'account', label: 'Account', hint: 'Slurm resource account, not your SSH username' },
  { key: 'partition', label: 'Partition', hint: 'Slurm partition name' },
]);

// Immediate form feedback. The CLI remains responsible for final validation
// when the returned selection is eventually connected.
function validateResourceInput(key, value) {
  if (typeof value !== 'string') return 'Enter a value.';
  if (key === 'gpus' || key === 'cpus') {
    if (!/^[1-9]\d*$/.test(value) || !Number.isSafeInteger(Number(value))) return 'Enter a positive integer.';
  } else if (key === 'memory') {
    if (!/^\d+[MG]$/.test(value) || parseInt(value, 10) < 1) return 'Use a positive M or G value, such as 24G.';
  } else if (key === 'time') {
    if (!/^\d{2,3}:[0-5]\d:[0-5]\d$/.test(value) || !/[1-9]/.test(value)) return 'Use a positive HH:MM:SS value, such as 01:00:00.';
  } else if (key === 'account' || key === 'partition') {
    if (!/^[A-Za-z0-9][A-Za-z0-9_.-]*$/.test(value)) return 'Start with a letter or digit; use letters, digits, _, . or -.';
  } else return 'Unknown resource field.';
  return undefined;
}

function validateResourceConfig(value) {
  if (!value || typeof value !== 'object' || Array.isArray(value)) throw new Error('Invalid CLI resource configuration.');
  const config = {};
  for (const field of FIELDS) {
    const input = value[field.key];
    if (field.numeric ? !Number.isSafeInteger(input) : typeof input !== 'string') throw new Error(`Invalid CLI resource field: ${field.key}.`);
    const invalid = validateResourceInput(field.key, String(input));
    if (invalid) throw new Error(`Invalid CLI resource field ${field.key}: ${invalid}`);
    config[field.key] = input;
  }
  return config;
}

async function loadDefaultResources(vscode, settings, output, { bridge, signal } = {}) {
  // Lazy import keeps bridge schema validation independent of module load order.
  const run = bridge ?? require('./wsl-connect.cjs').runWslConnect;
  return validateResourceConfig(await run(vscode, settings, output, {
    action: 'config', signal, maxWaitMs: 30000,
  }));
}

async function editResourceConfig(vscode, settings, output, { loadDefaults = loadDefaultResources, signal, initialConfig } = {}) {
  // Use one environment for initial load and reset even if settings change.
  const snapshot = Object.fromEntries(['wslDistribution', 'wslUser', 'wslRepositoryPath'].map(key => [key, settings.get(key)]));
  const source = { get: (key, fallback) => snapshot[key] ?? fallback };
  const readDefaults = async () => validateResourceConfig(await loadDefaults(vscode, source, output, { signal }));
  if (signal?.aborted) return undefined;
  let defaults = await readDefaults();
  let config = initialConfig ? validateResourceConfig(initialConfig) : { ...defaults };
  while (!signal?.aborted) {
    const choice = await vscode.window.showQuickPick([
      { label: '$(plug) Connect', action: 'connect', description: 'Use these resources for this connection' },
      ...FIELDS.map(field => ({ label: field.label, description: String(config[field.key]), field: field.key })),
      { label: '$(discard) Restore defaults', action: 'reset', description: 'Reload the effective configuration; discard these edits' },
    ], {
      title: 'Great Lakes — Connection resources',
      placeHolder: 'Connect, or choose a resource to edit. Changes apply only to this connection.',
      ignoreFocusOut: true,
    });
    if (signal?.aborted || !choice) return undefined;
    if (choice.action === 'connect') {
      return { config: { ...config }, defaults: { ...defaults }, modified: FIELDS.some(field => config[field.key] !== defaults[field.key]) };
    }
    if (choice.action === 'reset') {
      defaults = await readDefaults();
      config = { ...defaults };
      continue;
    }
    const field = FIELDS.find(item => item.key === choice.field);
    if (!field) throw new Error('Unknown resource selection.');
    let input = String(config[field.key]);
    while (!signal?.aborted) {
      const value = await vscode.window.showInputBox({
        title: `Great Lakes — ${field.label}`, prompt: field.hint, value: input,
        ignoreFocusOut: true, validateInput: candidate => validateResourceInput(field.key, candidate),
      });
      if (signal?.aborted) return undefined;
      if (value === undefined) break; // Escape returns to the summary, preserving edits.
      const invalid = validateResourceInput(field.key, value);
      if (invalid) { input = value; continue; }
      config[field.key] = field.numeric ? Number(value) : value;
      break;
    }
  }
  return undefined;
}

module.exports = { FIELDS, validateResourceInput, validateResourceConfig, loadDefaultResources, editResourceConfig };
