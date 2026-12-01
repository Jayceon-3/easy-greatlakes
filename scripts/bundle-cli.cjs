const fs = require('node:fs');
const path = require('node:path');
const { createHash } = require('node:crypto');
const root = path.resolve(__dirname, '..');
const destination = path.join(root, 'vscode-extension/cli-bundle');
const rootPackage = require('../package.json');
const extensionPackage = require('../vscode-extension/package.json');
const { version, license } = rootPackage;
const extensionVersion = extensionPackage.version;
if (version !== extensionVersion) {
  throw new Error(`CLI version ${version} does not match extension version ${extensionVersion}. Align both package.json versions before packaging.`);
}
if (!license || license !== extensionPackage.license) {
  throw new Error('CLI and extension license declarations must match before packaging.');
}
// Keep release assets in sync from the repository root, including in the VSIX.
const releaseAssets = Object.fromEntries(['LICENSE', 'CHANGELOG.md'].map(name => [name, fs.readFileSync(path.join(root, name))]));
const paths = ['LICENSE', 'package.json', 'bin/gl-dev.js', ...fs.readdirSync(path.join(root, 'src')).filter(name => name.endsWith('.js')).map(name => 'src/' + name)].sort();
fs.rmSync(destination, { recursive: true, force: true });
const hashes = {};
for (const name of paths) {
  const bytes = name === 'package.json'
    ? Buffer.from(JSON.stringify({ name: 'easy-greatlakes-cli', version, license, private: true, type: 'module', engines: { node: '>=20' } }) + '\n')
    : fs.readFileSync(path.join(root, name));
  fs.mkdirSync(path.dirname(path.join(destination, name)), { recursive: true });
  fs.writeFileSync(path.join(destination, name), bytes);
  hashes[name] = createHash('sha256').update(bytes).digest('hex');
}
const digest = createHash('sha256').update(JSON.stringify(hashes)).digest('hex');
fs.writeFileSync(path.join(destination, 'manifest.json'), JSON.stringify({ version, digest, files: hashes }, null, 2) + '\n');
for (const [name, bytes] of Object.entries(releaseAssets)) {
  fs.writeFileSync(path.join(root, 'vscode-extension', name), bytes);
}
console.log(`Bundled CLI ${version}: ${paths.length} files (${digest.slice(0, 12)})`);
