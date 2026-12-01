import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, writeFileSync, mkdtempSync, rmSync, mkdirSync, copyFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { spawnSync } from 'node:child_process';
import { main } from '../src/cli.js';

const readJson = relative => JSON.parse(readFileSync(new URL(relative, import.meta.url), 'utf8'));
const version = readJson('../package.json').version;
const operations = Object.fromEntries(['query', 'managedQuery', 'runConnect', 'runStop', 'updateSsh', 'prepareSsh', 'openWindow', 'runConfigure', 'runLoginTest', 'loadConfig'].map(key => [key, () => assert.fail(`--version must not invoke ${key}`)]));

test('version is available without configuration, prompts, or remote/job operations', () => {
  const output = [];
  assert.equal(main(['--version'], { ...operations, out: text => output.push(text), err: text => assert.fail(text) }), 0);
  assert.deepEqual(output, [version]);
});

test('version combined with an action or another flag fails before executing anything', () => {
  for (const argv of [['connect', '--version'], ['stop', '--version'], ['--version', '--json'], ['--version', '--config', 'missing.json']]) {
    const errors = [];
    assert.equal(main(argv, { ...operations, out: () => assert.fail('must not emit success'), err: text => errors.push(text) }), 2);
    assert.match(errors[0], /--version must be used on its own/);
  }
});

test('standalone and packaged entrypoints report the same version outside the checkout', t => {
  const directory = mkdtempSync(join(tmpdir(), 'gl-version-'));
  t.after(() => rmSync(directory, { recursive: true, force: true }));
  writeFileSync(join(directory, 'gl-dev.config.json'), '{invalid json');
  const output = join(directory, 'version.txt');
  for (const relative of ['../bin/gl-dev.js', '../vscode-extension/cli-bundle/bin/gl-dev.js']) {
    const result = spawnSync('/bin/bash', ['-c', 'node "$1" --version > "$2"', 'bash', fileURLToPath(new URL(relative, import.meta.url)), output], {
      cwd: directory, encoding: 'utf8', timeout: 5000,
    });
    assert.equal(result.status, 0, result.stderr);
    assert.equal(readFileSync(output, 'utf8'), version + '\n');
  }
  assert.equal(readJson('../vscode-extension/package.json').version, version);
  assert.equal(readJson('../vscode-extension/cli-bundle/package.json').version, version);
  assert.equal(readJson('../vscode-extension/cli-bundle/manifest.json').version, version);
});

test('version mismatch stops bundling before replacing an existing bundle', t => {
  const root = mkdtempSync(join(tmpdir(), 'gl-version-mismatch-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  mkdirSync(join(root, 'scripts'));
  mkdirSync(join(root, 'vscode-extension/cli-bundle'), { recursive: true });
  copyFileSync(new URL('../scripts/bundle-cli.cjs', import.meta.url), join(root, 'scripts/bundle-cli.cjs'));
  writeFileSync(join(root, 'package.json'), JSON.stringify({ version }));
  writeFileSync(join(root, 'vscode-extension/package.json'), JSON.stringify({ version: '0.0.0' }));
  const marker = join(root, 'vscode-extension/cli-bundle/preserve.txt');
  writeFileSync(marker, 'Existing bundle');
  const errors = join(root, 'stderr');
  const result = spawnSync('/bin/bash', ['-c', 'node scripts/bundle-cli.cjs > stdout 2> stderr'], { cwd: root, encoding: 'utf8', timeout: 5000 });
  assert.notEqual(result.status, 0);
  assert.match(readFileSync(errors, 'utf8'), /does not match extension version/);
  assert.equal(readFileSync(marker, 'utf8'), 'Existing bundle');
});
