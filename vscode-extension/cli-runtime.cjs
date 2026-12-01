const fs = require('node:fs/promises');
const path = require('node:path');
const { createHash, randomUUID } = require('node:crypto');
const { execFile } = require('node:child_process');
const { promisify } = require('node:util');
const { validateProjectPath } = require('./open-project.cjs');
const { environmentValues } = require('./environment.cjs');

const hash = bytes => createHash('sha256').update(bytes).digest('hex');
async function loadBundle(directory = path.join(__dirname, 'cli-bundle')) {
  const manifest = JSON.parse(await fs.readFile(path.join(directory, 'manifest.json'), 'utf8'));
  if (manifest.version !== require('./package.json').version || !manifest.files ||
      hash(JSON.stringify(manifest.files)) !== manifest.digest) throw new Error('Bundled CLI version or manifest is invalid. Reinstall this extension.');
  const contents = {};
  for (const [name, digest] of Object.entries(manifest.files)) {
    if (!/^(?:LICENSE|package\.json|bin\/gl-dev\.js|src\/[a-z-]+\.js)$/.test(name)) throw new Error('Invalid bundled CLI filename.');
    const bytes = await fs.readFile(path.join(directory, name));
    if (hash(bytes) !== digest) throw new Error(`Bundled CLI is damaged (${name}). Reinstall this extension.`);
    contents[name] = bytes;
  }
  if (!contents['bin/gl-dev.js'] || !contents['package.json'] || !contents.LICENSE) throw new Error('Bundled CLI entrypoint or license is missing.');
  return { manifest, contents };
}

async function verifyInstallation(directory, bundle, { files = fs, paths = path } = {}) {
  try {
    for (const name of ['', 'src', 'bin']) {
      const stat = await files.lstat(paths.join(directory, name));
      if (!stat.isDirectory() || stat.isSymbolicLink()) return false;
    }
    for (const [name, digest] of Object.entries(bundle.manifest.files)) {
      const file = paths.join(directory, name);
      const stat = await files.lstat(file);
      if (!stat.isFile() || stat.isSymbolicLink() || hash(await files.readFile(file)) !== digest) return false;
    }
    return true;
  } catch (error) { if (error.code === 'ENOENT') return false; throw error; }
}

async function installBundle(parent, bundle, { files = fs, paths = path } = {}) {
  const name = `${bundle.manifest.version}-${bundle.manifest.digest}`;
  const destination = paths.join(parent, name);
  const options = { files, paths };
  if (await verifyInstallation(destination, bundle, options)) return destination;
  // Never overwrite an incomplete, modified, or concurrently installed runtime.
  try {
    await files.lstat(destination);
    if (await verifyInstallation(destination, bundle, options)) return destination;
    throw new Error(`Managed CLI at ${destination} is incomplete or modified. Move that version directory aside and retry.`);
  }
  catch (error) { if (error.code !== 'ENOENT') throw error; }
  await files.mkdir(parent, { recursive: true, mode: 0o700 });
  const staging = paths.join(parent, `.install-${randomUUID()}`);
  await files.mkdir(staging, { mode: 0o700 });
  try {
    for (const [name, bytes] of Object.entries(bundle.contents)) {
      const file = paths.join(staging, name);
      await files.mkdir(paths.dirname(file), { recursive: true, mode: 0o700 });
      await files.writeFile(file, bytes, { flag: 'wx', mode: 0o600 });
    }
    if (!await verifyInstallation(staging, bundle, options)) throw new Error('Managed CLI staging verification failed.');
    try { await files.rename(staging, destination); }
    catch (error) {
      if (!['EEXIST', 'ENOTEMPTY'].includes(error.code) || !await verifyInstallation(destination, bundle, options)) throw error;
    }
    return destination;
  } finally { await files.rm(staging, { recursive: true, force: true }); }
}

const DEPENDENCY_CHECK = [
  'for gl_dep in node ssh flock; do',
  '  command -v "$gl_dep" >/dev/null 2>&1 || { printf "Missing WSL dependency: %s. Install it for this WSL user and retry.\\n" "$gl_dep" >&2; exit 1; }',
  'done',
  'node -e \'if (Number(process.versions.node.split(".")[0]) < 20) { console.error("WSL requires Node.js >=20; found " + process.versions.node); process.exit(1); }\' || exit 1',
  'printf "\\nGL_RUNTIME_READY\\n"',
].join('\n');
async function checkDependencies(settings, execute = promisify(execFile)) {
  try {
    const result = await execute('wsl.exe', ['--distribution', settings.get('wslDistribution'), '--user', settings.get('wslUser'), '--exec', 'bash', '-ic', DEPENDENCY_CHECK], {
      encoding: 'utf8', timeout: 20000, maxBuffer: 65536, windowsHide: true,
    });
    if (!result.stdout.split(/\r?\n/).includes('GL_RUNTIME_READY')) throw new Error('Dependency check did not finish. Check WSL bash startup.');
  } catch (error) { throw new Error(`WSL dependency check failed: ${(error.stderr || error.message).trim()}`); }
}

async function ensureRuntime(settings, output, { execute, bundleDirectory, files = fs } = {}) {
  if (validateProjectPath(settings.get('wslHome'))) throw new Error('WSL home discovery is required before installing the CLI.');
  await checkDependencies(settings, execute);
  const bundle = await loadBundle(bundleDirectory);
  const parent = `${settings.get('wslHome').replace(/\/$/, '')}/.local/share/easy-greatlakes/cli`;
  const share = `\\\\wsl.localhost\\${settings.get('wslDistribution')}${parent.replaceAll('/', '\\')}`;
  await installBundle(share, bundle, { files, paths: path.win32 });
  const cliDirectory = `${parent}/${bundle.manifest.version}-${bundle.manifest.digest}`;
  output.appendLine(`Managed CLI ${bundle.manifest.version}: ${cliDirectory}`);
  const values = { ...environmentValues(settings), wslHome: settings.get('wslHome'), cliDirectory };
  return { get: (key, fallback) => values[key] ?? fallback, scope: settings.scope };
}
module.exports = { loadBundle, installBundle, verifyInstallation, checkDependencies, ensureRuntime, DEPENDENCY_CHECK };
