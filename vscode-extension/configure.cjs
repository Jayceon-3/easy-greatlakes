const { FIELDS, validateResourceInput } = require('./resource-editor.cjs');
const { validateProjectPath } = require('./open-project.cjs');

const { ENVIRONMENT_FIELDS: STARTUP, environmentValues, resolveEnvironment, validateEnvironment } = require('./environment.cjs');
const CONFIG_FIELDS = [...FIELDS, { key: 'projectPath', label: 'Remote project directory', hint: 'Absolute remote Linux directory; leave empty to use the existing VS Code path setting' }];

function validateStartup(key, value) {
  try { validateEnvironment({ [key]: value }, { allowEmpty: true }); }
  catch (error) { return error.message; }
}

function createConfigure(vscode, output, { bridge, resolve = resolveEnvironment, connectionSetup } = {}) {
  const run = bridge ?? require('./wsl-connect.cjs').runWslConnect;
  let running = false;
  const runConfigure = async ({ settings: connectionSettings, snapshot: initialSnapshot, signal, firstRun = false } = {}) => {
    const cancelled = () => ({ saved: false, cancelled: true });
    if (signal?.aborted) return cancelled();
    if (running) { void vscode.window.showInformationMessage('Great Lakes Configure is already running.'); return; }
    running = true;
    let savedPath;
    try {
      const configuration = vscode.workspace.getConfiguration('greatLakes');
      const initial = environmentValues(connectionSettings ?? configuration);
      const startup = { ...initial };
      const initialGlobal = Object.fromEntries(STARTUP.map(([key]) => [key, configuration.inspect?.(key)?.globalValue]));
      // Automatic setup uses the environment already selected for Connect.
      // The standalone command still allows changing WSL startup settings.
      for (; !firstRun;) {
        const choice = await vscode.window.showQuickPick([
          { label: 'Continue to default configuration', action: 'continue' },
          ...STARTUP.map(([key, label]) => ({ label, key, description: startup[key] || (key === 'dataDirectory' ? '(normal configuration/state)' : '(discover automatically)') })),
        ], { title: 'Great Lakes — Configure WSL environment', ignoreFocusOut: true, placeHolder: 'Use the current environment or edit it. No settings are saved yet.' });
        if (signal?.aborted || !choice) return cancelled();
        if (choice.action === 'continue') break;
        const entry = STARTUP.find(([key]) => key === choice.key);
        if (!entry) throw new Error('Unknown environment field.');
        const value = entry[0] === 'wslDistribution' && connectionSetup?.selectDistribution
          ? await connectionSetup.selectDistribution(startup[entry[0]])
          : await vscode.window.showInputBox({ title: entry[1], value: startup[entry[0]], ignoreFocusOut: true, validateInput: text => validateStartup(entry[0], text) });
        if (signal?.aborted) return cancelled();
        if (value === undefined) continue;
        const invalid = validateStartup(entry[0], value);
        if (invalid) { void vscode.window.showErrorMessage(invalid); continue; }
        startup[entry[0]] = value;
      }
      const edited = { ...startup };
      const settings = await resolve({ get: (key, fallback) => startup[key] ?? fallback });
      if (signal?.aborted) return cancelled();
      Object.assign(startup, environmentValues(settings));
      let connectionReady = !connectionSetup || (await connectionSetup.inspect(settings)).ready;
      if (signal?.aborted) return cancelled();
      const invoke = (action, payload) => run(vscode, settings, output, { action, payload, ...(signal ? { signal } : {}), maxWaitMs: 30000 });
      let snapshot = initialSnapshot ?? await invoke('configure-read');
      if (signal?.aborted) return cancelled();
      let draft = { ...snapshot.config };
      for (;;) {
        const choice = await vscode.window.showQuickPick([
          { label: '$(save) Save default configuration', action: 'save', description: snapshot.savePath },
          ...CONFIG_FIELDS.map(field => ({ label: field.label, field: field.key, description: String(draft[field.key] ?? '') || '(not set)' })),
          ...(connectionSetup ? [{ label: '$(key) Set up SSH and Remote SSH / Test Login', action: 'connection', description: connectionReady ? 'Connection setup verified' : 'Required before first connection' }] : []),
          { label: '$(discard) Reload saved defaults', action: 'reload' },
        ], { title: 'Great Lakes — Configure defaults', ignoreFocusOut: true, placeHolder: firstRun ? 'First connection: save your defaults to continue to connection resources. Close to cancel Connect.' : 'These values become defaults for future connections. Close to cancel.' });
        if (signal?.aborted || !choice) return cancelled();
        if (choice.action === 'connection') {
          const setup = await connectionSetup.configure(settings, { signal });
          if (signal?.aborted) return cancelled();
          connectionReady = setup.ready;
          continue;
        }
        if (choice.action === 'reload') { snapshot = await invoke('configure-read'); if (signal?.aborted) return cancelled(); draft = { ...snapshot.config }; continue; }
        if (choice.action === 'save') {
          let validated;
          try { validated = await invoke('configure-check', { config: draft, revision: snapshot.revision }); }
          catch (error) { if (signal?.aborted) return cancelled(); void vscode.window.showErrorMessage(`Configuration validation failed: ${error.message}`); continue; }
          if (signal?.aborted) return cancelled();
          if (validated.savePath !== snapshot.savePath) throw new Error('Configuration destination changed; reload before saving.');
          const environmentChanges = STARTUP.filter(([key]) => edited[key] !== initial[key]).map(([key]) => ({ key, before: initialGlobal[key], effective: initial[key], after: edited[key] }));
          const environmentPreview = environmentChanges.map(change => `${change.key}: ${JSON.stringify(change.effective)} → ${JSON.stringify(change.after)}`).join('\n');
          const confirmation = await vscode.window.showWarningMessage('Save Great Lakes defaults?', {
            modal: true,
            detail: `WSL: ${startup.wslDistribution} / ${startup.wslUser}\nCLI: bundled with this extension (installed automatically in WSL)\nEnvironment changes: ${environmentPreview || '(none)'}\nPrevious environment settings will be backed up before any updates.\nSource: ${snapshot.source.kind} (${snapshot.source.path ?? 'built-in defaults'})\nSave to: ${snapshot.savePath}\n\n${CONFIG_FIELDS.map(field => `${field.label}: ${validated.config[field.key] ?? '(not set)'}`).join('\n')}\n\nThis saves defaults for future connections. Resource defaults do not change existing jobs. Required connection setup has its own change preview and confirmation.${firstRun ? '\nAfter saving, Connect continues to resource review and connection confirmation.' : ''}`,
          }, 'Save Defaults', 'Back to Editing');
          if (signal?.aborted) return cancelled();
          if (confirmation === 'Back to Editing') continue;
          if (confirmation !== 'Save Defaults') return cancelled();
          if (!connectionReady) {
            const setup = await connectionSetup.configure(settings, { signal });
            if (signal?.aborted || !setup.ready) return cancelled();
            connectionReady = true;
          }
          const saved = await invoke('configure-save', { config: validated.config, revision: snapshot.revision });
          if (signal?.aborted) return cancelled();
          if (saved.saved !== true || saved.path !== snapshot.savePath) throw new Error('Unexpected configuration save result; inspect configure --show.');
          savedPath = saved.path;
          // Bootstrap settings are persisted only after explicit save succeeds.
          if (environmentChanges.length && connectionSetup) {
            for (const change of environmentChanges) if (JSON.stringify(configuration.inspect?.(change.key)?.globalValue) !== JSON.stringify(change.before)) throw new Error(`greatLakes.${change.key} changed during editing. Reopen Configure.`);
            await connectionSetup.backupEnvironment(settings, environmentChanges);
          }
          for (const change of environmentChanges) await configuration.update(change.key, change.after, vscode.ConfigurationTarget.Global);
          output.appendLine(`Configuration saved: ${saved.path}${saved.backupPath ? `; backup: ${saved.backupPath}` : ''}`);
          void vscode.window.showInformationMessage(`Great Lakes defaults saved: ${saved.path}`);
          return { ...saved, settings };
        }
        const field = CONFIG_FIELDS.find(item => item.key === choice.field);
        if (!field) throw new Error('Unknown configuration field.');
        const validateInput = value => field.key === 'projectPath' ? (value === '' ? undefined : validateProjectPath(value)) : validateResourceInput(field.key, value);
        const value = await vscode.window.showInputBox({ title: field.label, prompt: field.hint, value: String(draft[field.key] ?? ''), ignoreFocusOut: true, validateInput });
        if (signal?.aborted) return cancelled();
        if (value === undefined) continue;
        const invalid = validateInput(value);
        if (invalid) { void vscode.window.showErrorMessage(invalid); continue; }
        draft[field.key] = field.numeric ? Number(value) : value;
      }
    } catch (error) {
      if (signal?.aborted) return cancelled();
      const detail = savedPath ? `Defaults were saved to ${savedPath}, but updating VS Code settings failed: ${error.message}` : error.message;
      output.appendLine(`Configure failed: ${detail}`);
      void vscode.window.showErrorMessage(`Great Lakes Configure: ${detail}`);
      return { saved: false, error };
    } finally { running = false; }
  };
  runConfigure.needsSetup = async settings => connectionSetup ? !(await connectionSetup.inspect(settings)).ready : false;
  return runConfigure;
}

async function ensureConnectionConfiguration(vscode, settings, output, { bridge, configure, signal } = {}) {
  const run = bridge ?? require('./wsl-connect.cjs').runWslConnect;
  const read = () => run(vscode, settings, output, { action: 'configure-read', signal, maxWaitMs: 30000 });
  if (signal?.aborted) return;
  const snapshot = await read();
  if (signal?.aborted) return;
  if (snapshot.source.kind !== 'defaults' && snapshot.config.account && !await configure?.needsSetup?.(settings)) return snapshot;
  output.appendLine('No user or repository configuration was found. Configure defaults before connecting.');
  const wizard = configure ?? createConfigure(vscode, output, { bridge: run });
  const saved = await wizard({ firstRun: true, settings, snapshot, signal });
  if (signal?.aborted || saved?.saved !== true) return;
  // Reload the real shared file rather than treating the editor's draft as saved.
  const current = await read();
  if (signal?.aborted) return;
  if (current.source.kind !== 'user') throw new Error('The saved user configuration could not be loaded. Run Great Lakes: Configure before retrying Connect.');
  return current;
}

module.exports = { createConfigure, ensureConnectionConfiguration };
