import { isAbsolute, join } from 'node:path';

// One opt-in root isolates configuration AND job state, without changing HOME.
export function dataDirectory(env = process.env) {
  const directory = env.EASY_GREATLAKES_DATA_DIR;
  if (!directory) return null;
  if (!isAbsolute(directory)) throw new Error('EASY_GREATLAKES_DATA_DIR must be an absolute Linux directory.');
  return directory;
}

export function defaultStateDirectory(home) {
  const directory = dataDirectory();
  return directory ? join(directory, 'state') : join(home, '.local/state/easy-greatlakes');
}
