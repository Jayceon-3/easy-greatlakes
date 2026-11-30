const fs = require('node:fs');
const path = require('node:path');
const { createHash } = require('node:crypto');
const root = path.resolve(__dirname, '..');
const destination = path.join(root, 'vscode-extension/cli-bundle');
const version = require('../vscode-extension/package.json').version;
const paths = ['package.json', 'bin/gl-dev.js', ...fs.readdirSync(path.join(root, 'src')).filter(name => name.endsWith('.js')).map(name => 'src/' + name)].sort();
fs.rmSync(destination, { recursive: true, force: true });
const hashes = {};
for (const name of paths) {
  const bytes = name === 'package.json'
    ? Buffer.from(JSON.stringify({ name: 'easy-greatlakes-cli', version, private: true, type: 'module', engines: { node: '>=20' } }) + '\n')
    : fs.readFileSync(path.join(root, name));
  fs.mkdirSync(path.dirname(path.join(destination, name)), { recursive: true });
  fs.writeFileSync(path.join(destination, name), bytes);
  hashes[name] = createHash('sha256').update(bytes).digest('hex');
}
const digest = createHash('sha256').update(JSON.stringify(hashes)).digest('hex');
fs.writeFileSync(path.join(destination, 'manifest.json'), JSON.stringify({ version, digest, files: hashes }, null, 2) + '\n');
console.log(`Bundled CLI ${version}: ${paths.length} files (${digest.slice(0, 12)})`);
