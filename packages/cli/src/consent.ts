import { apiConsentDelete } from './api.js';
import { CliError, EXIT } from './exit.js';
import { isUserId, loadProfile, normalizeUserId } from './profile.js';
import { type Reporter } from './output.js';
import { sanitizeServerField } from './render.js';
import { AuthSession } from './session.js';
import { FileStores } from './stores.js';

/**
 * `tacendum consent revoke <account> <agent-id>` and `tacendum consent list
 * <account>` — the human's side of a pairwise consent edge. This command
 * withdraws a consent edge this machine granted with an earlier build;
 * granting is no longer offered. A revoke deletes the directed
 * (you -> agent) edge the server's send, inbox and typing predicates
 * enforce, so the frames that only the edge admitted are refused from then
 * on. A frame the server admits on another ground — the agent's owner, or an
 * account linked with that owner — still passes.
 *
 * The command PRESERVES the route's deliberate silence rather than
 * flattening it:
 *
 *  - 204 means ACCEPTED, indistinguishably: an edge was deleted, or there was
 *    none to delete. So the output states that ambiguity instead of claiming
 *    an edge existed.
 *  - There is deliberately no SERVER `consent list`: the server refuses
 *    consent enumeration to EVERYONE, the edge's own writer included
 *    — and the CLI never asks it to. What `consent list` prints is
 *    the CLIENT'S OWN MEMORY of the grants THIS CLIENT made
 *    (`FileStores.loadConsentGrants`), kept so a human can find a stale edge
 *    to revoke. No-enumeration is untouched: no route is asked, nothing is
 *    verified, and the copy says exactly whose record it is.
 */

/** What `consent grant` answers: nothing is read, written or sent. */
export const CONSENT_GRANT_REMOVED =
  'consent grant was removed; consent revoke and consent list remain';

/**
 * `tacendum consent grant …`, refused before any account, credential or
 * network is touched. The arguments are not read, so none can be echoed.
 */
export function refuseConsentGrant(): never {
  throw new CliError(EXIT.USAGE, CONSENT_GRANT_REMOVED);
}

export function cmdConsentList(name: string, report: Reporter): void {
  loadProfile(name);
  const grants = new FileStores(name).loadConsentGrants();
  const rows = Object.entries(grants).sort(([, a], [, b]) => a - b);
  report.emit(
    {
      ok: true,
      action: 'consent-list',
      account: name,
      grants: rows.map(([agent, at]) => ({ agent: sanitizeServerField(agent), grantedAt: at })),
    },
    rows.length === 0
      ? `${name}: no consent grants recorded on this machine. This is this client's own ` +
          'record of what IT granted — the server keeps no readable list, deliberately, ' +
          'and grants made elsewhere do not appear here.'
      : `${name}: consent grants recorded on this machine (this client's own record — ` +
          'the server keeps no readable list, and grants made elsewhere do not appear):\n' +
          rows
            .map(
              ([agent, at]) =>
                `  ${sanitizeServerField(agent)}  (granted ${new Date(at).toISOString().slice(0, 10)})`,
            )
            .join('\n') +
          '\nRevoke any with: tacendum consent revoke ' + name + ' <agent-id>',
  );
}

export async function cmdConsent(
  action: 'revoke',
  name: string,
  rawAgent: string,
  report: Reporter,
): Promise<void> {
  // An integration account is refused here, before any request
  // (profile.ts, `RetiredIntegrationError`).
  const profile = loadProfile(name);

  if (!isUserId(rawAgent)) {
    // The VALUE is not echoed: a misconfigured variable puts a secret in
    // this argument, and this error reaches stderr and --json.
    throw new CliError(
      EXIT.USAGE,
      'that is not a user id — an agent id is the 26 characters of Crockford base32 ' +
        '`tacendum consent list` shows',
    );
  }
  const agent = normalizeUserId(rawAgent);
  if (agent === profile.userId) {
    throw new CliError(EXIT.USAGE, 'you cannot consent to yourself');
  }

  const stores = new FileStores(name);
  const auth = new AuthSession(name, stores);
  report.status('revoking consent…');
  await apiConsentDelete(auth, agent);
  // The revoke stands on the server either way. A record this machine could
  // not remove keeps this CLI refusing to send to that account, so the output
  // says so rather than leaving the next refusal unexplained.
  let recordKept = false;
  try {
    stores.removeConsentGrant(agent);
  } catch {
    recordKept = true;
  }
  const shown = sanitizeServerField(agent);
  report.emit(
    { ok: true, action: 'revoked', account: name, agent: shown, ...(recordKept ? { recordKept } : {}) },
    `${name}: consent revoked for ${shown} — the server refuses new messages between you and it ` +
      "that only this consent allowed; if you own it, or your account is linked with its owner's, " +
      'those messages still go through (a revoke of an id you never consented to answers the ' +
      'same). Messages already queued before the revoke can still arrive until the ' +
      "queue's 30-day expiry setting lets them go." +
      (recordKept
        ? " This machine's record of the consent could not be removed, so this CLI still does " +
          'not send to that account: run the revoke again.'
        : ''),
  );
}
