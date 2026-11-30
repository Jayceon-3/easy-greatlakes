const { createConnectProject } = require('./wsl-connect.cjs');
const { createOpenProject } = require('./open-project.cjs');
const { createReleaseResources } = require('./release-resources.cjs');
const { createJobStatus } = require('./job-status.cjs');
const { runWslConnect } = require('./wsl-connect.cjs');
const { createConfigure } = require('./configure.cjs');

function activate(context) {
  const vscode = require('vscode');
  const output = vscode.window.createOutputChannel('Great Lakes');
  context.subscriptions.push(output);
  const jobStatus = createJobStatus(vscode, output);
  context.subscriptions.push(jobStatus);
  const bridge = async (api, settings, log, options = {}) => {
    try {
      const result = await runWslConnect(api, settings, log, options);
      jobStatus.observe(options.action ?? 'connect', result, settings, options);
      return result;
    } catch (error) {
      if (!['config', 'project', 'login-test'].includes(options.action) && !options.action?.startsWith('configure-')) jobStatus.unknown(error, settings);
      throw error;
    }
  };
  const loadProjectPath = async () => (await bridge(vscode, vscode.workspace.getConfiguration('greatLakes'), output, { action: 'project', maxWaitMs: 30000 })).projectPath;
  const connectionSetup = require('./connection-setup.cjs').createConnectionSetup(vscode, output, { storagePath: context.globalStorageUri.fsPath, bridge });
  const configure = createConfigure(vscode, output, { bridge, connectionSetup });
  const connectProject = createConnectProject(vscode, output, { bridge, configure });
  const releaseResources = createReleaseResources(vscode, output, { bridge });
  let activeOperation;
  const exclusive = (name, command) => async () => {
    if (activeOperation) {
      void vscode.window.showInformationMessage(`Great Lakes ${activeOperation} is already running. Check its terminal before starting ${name}.`);
      return;
    }
    activeOperation = name;
    try { await command(); } finally { activeOperation = undefined; }
  };
  context.subscriptions.push(vscode.commands.registerCommand(
    'greatLakes.configure', exclusive('Configure', configure),
  ));
  context.subscriptions.push(vscode.commands.registerCommand(
    'greatLakes.showJobStatus', exclusive('Status', jobStatus.show),
  ));
  context.subscriptions.push(vscode.commands.registerCommand(
    'greatLakes.connectProject', exclusive('Connect', connectProject),
  ));
  context.subscriptions.push(vscode.commands.registerCommand(
    'greatLakes.releaseResources', exclusive('Release', releaseResources),
  ));
  context.subscriptions.push(vscode.commands.registerCommand(
    'greatLakes.cancelConnect', () => connectProject.cancel(),
  ));
  context.subscriptions.push({ dispose: () => connectProject.cancel() });
  context.subscriptions.push(vscode.commands.registerCommand(
    'greatLakes.openProject', createOpenProject(vscode, output, { loadProjectPath }),
  ));
}

module.exports = { activate };
