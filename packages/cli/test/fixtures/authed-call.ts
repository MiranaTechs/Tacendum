/**
 * One authenticated request through the account's renewable credential, run
 * as its own process by the renewal fleet in harness.concurrency.test.ts:
 * `node --import tsx authed-call.ts <account>`, with TACENDUM_HOME and
 * TACENDUM_API pointing at the test's home and mock server.
 *
 * It builds an `AuthSession` exactly as every command does and asks for a
 * socket ticket. A stale stored token gets one 401, one renewal and one
 * retry — the path many processes take together on the day a session
 * expires. Exit 0 on success; otherwise the CLI's own exit code and message.
 */
import { apiWsTicket } from '../../src/api.js';
import { CliError } from '../../src/exit.js';
import { AuthSession } from '../../src/session.js';
import { FileStores } from '../../src/stores.js';

const name = process.argv[2];
if (name === undefined) {
  process.stderr.write('usage: authed-call.ts <account>\n');
  process.exit(9);
}

try {
  await apiWsTicket(new AuthSession(name, new FileStores(name)), 'send');
} catch (err) {
  process.stderr.write(`${err instanceof Error ? err.message : String(err)}\n`);
  process.exit(err instanceof CliError ? err.exitCode : 1);
}
