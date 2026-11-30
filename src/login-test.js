import { runRemote, QueryError } from './ssh.js';
import { validateOptions } from './status.js';

// Authentication only: no Slurm commands, allocation state, or SSH config edits.
export function testLogin(options, { remote = runRemote } = {}) {
  validateOptions({ ...options, jobId: '1' });
  if (!/^[a-zA-Z0-9][a-zA-Z0-9_.-]*$/.test(options.loginUser ?? '')) throw new Error('Expected Great Lakes login username is required.');
  let body;
  try { ({ body } = remote(options, 'id -un')); }
  catch (error) {
    if (error.code === 'TIMEOUT') error.message = 'Login test timed out. Complete SSH/Okta authentication in the terminal and retry Configure. No job was requested.';
    throw error;
  }
  if (body !== options.loginUser) throw new QueryError('SSH_USER_MISMATCH', `Expected login as ${options.loginUser}, but authenticated as ${JSON.stringify(body)}.`);
  return { host: options.host, user: body, authenticated: true };
}
