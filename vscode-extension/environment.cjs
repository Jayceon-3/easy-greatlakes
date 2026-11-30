const { execFile } = require('node:child_process');
const { promisify } = require('node:util');
const { validateProjectPath } = require('./open-project.cjs');

// Empty means discover, never another person's machine/account.
const ENVIRONMENT_DEFAULTS = Object.freeze({
  wslDistribution: '', wslUser: '', dataDirectory: '',
});
const ENVIRONMENT_FIELDS = Object.freeze([
  ['wslDistribution', 'WSL distribution'],
  ['wslUser', 'Local WSL user'],
  ['dataDirectory', 'Custom data directory (optional)'],
]);
function environmentValues(settings) {
  return Object.fromEntries(Object.entries(ENVIRONMENT_DEFAULTS).map(([key, fallback]) => [key, settings.get(key, fallback) ?? fallback]));
}
function frozenSettings(values) {
  return { get: (key, fallback) => values[key] ?? fallback };
}
function validateEnvironment(values, { allowEmpty = false } = {}) {
  for (const [key, value] of Object.entries(environmentValues(frozenSettings(values)))) {
    if (value === '' && (allowEmpty || key === 'dataDirectory')) continue;
    if (typeof value !== 'string' || (key === 'wslDistribution' ? !/^[A-Za-z0-9][A-Za-z0-9_.-]*$/.test(value)
      : key === 'wslUser' ? !/^[a-z_][a-z0-9_-]*\$?$/.test(value) : validateProjectPath(value))) {
      throw new Error(`Invalid greatLakes.${key}. Run Great Lakes: Configure.`);
    }
  }
}
async function resolveEnvironment(settings, { execute = promisify(execFile), platform = process.platform } = {}) {
  const values = environmentValues(settings);
  const scoped = values => ({ ...frozenSettings(values), scope: settings.scope ?? environmentValues(settings) });
  validateEnvironment(values, { allowEmpty: true });
  if (values.wslDistribution && values.wslUser && settings.get('cliDirectory')) return scoped({ ...values, cliDirectory: settings.get('cliDirectory'), wslHome: settings.get('wslHome') });
  if (platform !== 'win32') throw new Error('WSL discovery requires Windows local VS Code. Run Great Lakes: Configure in the local extension host.');
  const args = [];
  if (values.wslDistribution) args.push('--distribution', values.wslDistribution);
  if (values.wslUser) args.push('--user', values.wslUser);
  // Run as WSL's default user when no user was selected. No SSH or login occurs.
  args.push('--exec', 'sh', '-c', 'printf "%s\\n" "$WSL_DISTRO_NAME"; id -un; printf "%s\\n" "$HOME"');
  let result;
  try { result = await execute('wsl.exe', args, { encoding: 'utf8', timeout: 15000, maxBuffer: 65536, windowsHide: true }); }
  catch (error) { throw new Error(`Could not discover WSL environment: ${error.message}. Check WSL, then run Great Lakes: Configure.`); }
  const [distribution, user, home] = result.stdout.replace(/^\uFEFF/, '').trimEnd().split(/\r?\n/);
  if (validateProjectPath(home)) throw new Error('WSL discovery returned an invalid home directory. Run Great Lakes: Configure.');
  values.wslDistribution ||= distribution;
  values.wslUser ||= user;

  validateEnvironment(values);
  return scoped({ ...values, wslHome: home, cliDirectory: `${home.replace(/\/$/, '')}/.local/share/easy-greatlakes/cli` });
}
module.exports = { ENVIRONMENT_DEFAULTS, ENVIRONMENT_FIELDS, environmentValues, frozenSettings, validateEnvironment, resolveEnvironment };
