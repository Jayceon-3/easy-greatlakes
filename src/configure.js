import { createInterface } from 'node:readline/promises';
import { stdin, stderr } from 'node:process';
import { readFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { resolve } from 'node:path';
import { DEFAULT_RESOURCES, loadConfiguration, saveConfiguration, inspectConfiguration, resolveConnectConfig, resolveProjectPath, userConfigPath, configurationRevision, validateSavedConfiguration } from './config.js';

const FIELDS = [
  ['account', 'Slurm account (not SSH username)'], ['partition', 'Partition'],
  ['gpus', 'GPU count'], ['cpus', 'CPU cores per task'], ['memory', 'CPU memory (e.g. 24G)'],
  ['time', 'Allocation runtime (HH:MM:SS)'], ['projectPath', 'Remote project directory (optional)'],
];

function terminalPrompts() {
  if (!stdin.isTTY) throw new Error('Interactive configure requires a terminal. Use configure --show to inspect configuration.');
  const rl = createInterface({ input: stdin, output: stderr, terminal: !!stderr.isTTY });
  const controller = new AbortController();
  rl.on('SIGINT', () => controller.abort());
  rl.on('close', () => controller.abort());
  return { ask: text => rl.question(text, { signal: controller.signal }), close: () => rl.close() };
}

function readTarget(path) {
  try { return readFileSync(path, 'utf8'); } catch (error) { if (error.code === 'ENOENT') return null; throw error; }
}

export async function configure({ configPath, show = false, snapshot = false, applyFile, validateFile, home = homedir(), cwd = process.cwd() } = {}, {
  prompts = terminalPrompts, print = text => stderr.write(text + '\n'), save = saveConfiguration,
} = {}) {
  const path = configPath === undefined ? userConfigPath(home) : resolve(cwd, configPath);
  if (show) return { ...inspectConfiguration({ configPath, home, cwd }), savePath: path };
  if (applyFile !== undefined || validateFile !== undefined) {
    const input = JSON.parse(readFileSync(applyFile ?? validateFile, 'utf8'));
    if (!input || !/^sha256-[a-f0-9]{64}$/.test(input.revision ?? '')) throw new Error('Configuration input requires a valid editing revision.');
    const config = validateSavedConfiguration(input.config);
    if (validateFile !== undefined) return { config, savePath: path, revision: input.revision };
    return { saved: true, ...save(config, { configPath: path, expectedRevision: input.revision, home, cwd }) };
  }
  let loaded;
  try { loaded = loadConfiguration({ configPath, home, cwd }); }
  catch (error) {
    // An explicitly chosen new file starts with built-ins, not unrelated files.
    if (configPath !== undefined && error.code === 'ENOENT') {
      loaded = { values: {}, source: { kind: 'explicit', path }, text: null };
    } else throw error;
  }
  const original = readTarget(path);
  const values = Object.fromEntries(FIELDS.map(([key]) => [key, loaded.values[key] ?? DEFAULT_RESOURCES[key] ?? '']));
  if (snapshot) return { config: values, source: loaded.source, savePath: path, revision: configurationRevision(original) };
  const cancelled = () => ({ saved: false, cancelled: true, path });
  const io = prompts();
  try {
    print(`Great Lakes configuration\nSource: ${loaded.source.kind} (${loaded.source.path ?? 'built-in defaults'})\nSave destination: ${path}`);
    print('Choose a field to edit. Enter keeps its value; /cancel cancels without saving. Project path also accepts /clear. No SSH or jobs are changed.');
    for (;;) {
      print('\n' + FIELDS.map(([key, label], index) => `${index + 1}. ${label}: ${values[key] === '' ? '(not set)' : values[key]}`).join('\n'));
      const choice = (await io.ask('Field 1-7, [s]ave, or [q]uit: ')).trim().toLowerCase();
      if (['q', 'quit', '/cancel'].includes(choice)) return cancelled();
      if (choice === 's' || choice === 'save') {
        let normalized;
        try {
          normalized = resolveConnectConfig(values);
          const project = resolveProjectPath(values);
          if (project) normalized.projectPath = project;
        } catch (error) { print(`Invalid configuration: ${error.message}`); continue; }
        print(`\nConfiguration to save:\n${JSON.stringify(normalized, null, 2)}\nDestination: ${path}`);
        const confirmation = (await io.ask('Save these defaults? [y/N]: ')).trim().toLowerCase();
        if (confirmation === '/cancel') return cancelled();
        if (!['y', 'yes'].includes(confirmation)) continue;
        const saved = save(normalized, { configPath: path, expectedText: original, home, cwd });
        return { saved: true, cancelled: false, ...saved };
      }
      if (!/^[1-7]$/.test(choice)) { print('Choose 1-7, s to save, or q to cancel.'); continue; }
      const [key, label] = FIELDS[Number(choice) - 1];
      for (;;) {
        const input = await io.ask(`${label} [${values[key]}]: `);
        if (input === '/cancel') return cancelled();
        if (input === '') break;
        try {
          let value = input;
          if (key === 'projectPath') {
            value = input === '/clear' ? '' : resolveProjectPath({ projectPath: input });
          } else {
            if (key === 'gpus' || key === 'cpus') {
              if (!/^[1-9]\d*$/.test(input)) throw new Error(`${key} must be a positive integer.`);
              value = Number(input);
            }
            resolveConnectConfig({ ...DEFAULT_RESOURCES, account: 'validation', [key]: value });
          }
          values[key] = value;
          break;
        } catch (error) { print(`Invalid value: ${error.message}`); }
      }
    }
  } catch (error) {
    if (error.name === 'AbortError' || error.code === 'ERR_USE_AFTER_CLOSE') {
      throw Object.assign(new Error('Configuration cancelled; no configuration was saved.'), { code: 'INTERRUPTED' });
    }
    throw error;
  } finally { io.close(); }
}
