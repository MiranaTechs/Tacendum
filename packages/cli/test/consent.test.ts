import { afterAll, beforeEach, describe, expect, it } from 'vitest';
import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import { chmodSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

/**
 * `tacendum consent revoke|list` against a scripted server, and the refusal
 * of `consent grant`.
 *
 * What is pinned: granting is refused before anything is read or sent; the
 * caller-side refusals of revoke fire BEFORE any credential or network is
 * touched (an integration account, malformed id — value never echoed —
 * self-consent); revoke sends exactly the documented request and clears the
 * CLIENT'S OWN local record of the grant, the record an earlier build wrote
 * when it granted; and `list` is LOCAL ONLY — no request leaves, because the
 * server refuses consent enumeration to everyone and the CLI must not ask.
 */

const home = mkdtempSync(join(tmpdir(), 'tacendum-consent-'));
process.env.TACENDUM_HOME = home;
process.env.TACENDUM_WS = 'ws://consent.test';

interface Scripted {
  status: number;
  body?: unknown;
  headers?: Record<string, string>;
}
let script: Scripted[] = [];
let seen: { method: string | undefined; path: string; auth: string | undefined; body: unknown }[] =
  [];

const server = createServer((req, res) => {
  let raw = '';
  req.on('data', (d) => (raw += String(d)));
  req.on('end', () => {
    seen.push({
      method: req.method,
      path: req.url ?? '',
      auth: req.headers.authorization,
      body: raw ? JSON.parse(raw) : undefined,
    });
    const next = script.shift() ?? { status: 204 };
    res.writeHead(next.status, { 'content-type': 'application/json', ...(next.headers ?? {}) });
    res.end(next.body === undefined ? '' : JSON.stringify(next.body));
  });
});
await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
process.env.TACENDUM_API = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;

const { CONSENT_GRANT_REMOVED, cmdConsent, cmdConsentList, refuseConsentGrant } = await import(
  '../src/consent.js'
);
const { RETIRED_INTEGRATION_MESSAGE, saveProfile } = await import('../src/profile.js');
const { FileStores } = await import('../src/stores.js');
const { CliError, EXIT } = await import('../src/exit.js');
const { Reporter } = await import('../src/output.js');

const HUMAN_ID = '01ARZ3NDEKTSV4RRFFQ69G5FAV';
const AGENT_ID = '01HQXW0000000000000000TEST';
/** When an earlier build recorded the grant: any fixed past instant. */
const GRANTED_AT = Date.UTC(2026, 0, 2);

/** The record an earlier build wrote when it granted consent to `agent`. */
function seedGrantRecord(account: string, agent: string): void {
  const stores = new FileStores(account);
  writeFileSync(
    join(stores.root, 'consent-grants.json'),
    JSON.stringify({ [agent]: GRANTED_AT }),
  );
}

const lines: string[] = [];
function report(): InstanceType<typeof Reporter> {
  const r = new Reporter({ json: false, plain: true });
  const orig = r.emit.bind(r);
  r.emit = (data, text) => {
    lines.push(text);
    return orig(data, text);
  };
  return r;
}

beforeEach(() => {
  rmSync(join(home, 'alice'), { recursive: true, force: true });
  rmSync(join(home, 'bot'), { recursive: true, force: true });
  script = [];
  seen = [];
  lines.length = 0;
  saveProfile({
    name: 'alice', identityKey: 'AAAA', userId: HUMAN_ID,
    deviceId: 1, authToken: 'tok-alice', registrationId: 1,
  });
  saveProfile({
    name: 'bot', identityKey: 'BBBB', userId: AGENT_ID,
    deviceId: 1, authToken: 'tok-bot', registrationId: 1,
    accountClass: 'integration',
  });
});

afterAll(() => {
  server.close();
});

describe('consent grant is refused', () => {
  it('exits 9 with the removal sentence, before any account, credential or request', () => {
    let err: unknown;
    try {
      refuseConsentGrant();
    } catch (e) {
      err = e;
    }
    expect(err).toBeInstanceOf(CliError);
    expect((err as CliError).exitCode).toBe(EXIT.USAGE);
    expect((err as CliError).message).toBe(CONSENT_GRANT_REMOVED);
    expect(CONSENT_GRANT_REMOVED).toBe(
      'consent grant was removed; consent revoke and consent list remain',
    );
    expect(seen).toHaveLength(0);
  });
});

describe('caller-side refusals — before any credential or network', () => {
  it('an integration account is refused, and the refusal points at teardown', async () => {
    let err: unknown;
    try {
      await cmdConsent('revoke', 'bot', AGENT_ID, report());
    } catch (e) {
      err = e;
    }
    expect(err).toBeInstanceOf(CliError);
    expect((err as CliError).exitCode).toBe(EXIT.REFUSED);
    expect((err as CliError).message).toBe(RETIRED_INTEGRATION_MESSAGE);
    expect(seen).toHaveLength(0);
  });

  it('a malformed agent id is refused and the value is NOT echoed', async () => {
    let err: unknown;
    try {
      await cmdConsent('revoke', 'alice', 'hunter2-the-secret', report());
    } catch (e) {
      err = e;
    }
    expect(err).toBeInstanceOf(CliError);
    expect((err as CliError).exitCode).toBe(EXIT.USAGE);
    expect(String((err as CliError).message)).not.toContain('hunter2-the-secret');
    expect(seen).toHaveLength(0);
  });

  it('self-consent is refused client-side', async () => {
    await expect(cmdConsent('revoke', 'alice', HUMAN_ID, report())).rejects.toThrowError(CliError);
    expect(seen).toHaveLength(0);
  });
});

describe('revoke — the api client and the local record', () => {
  it('revoke DELETEs /v1/consent/{agent} with the bearer, states the drain residue honestly, and clears the local record', async () => {
    seedGrantRecord('alice', AGENT_ID);
    script = [{ status: 204 }];
    await cmdConsent('revoke', 'alice', AGENT_ID, report());
    expect(seen).toHaveLength(1);
    expect(seen[0]).toMatchObject({ method: 'DELETE', path: `/v1/consent/${AGENT_ID}` });
    expect(seen[0]!.auth).toContain('tok-alice');
    expect(lines[0]).toContain('consent revoked');
    // Only what the consent alone allowed is refused: the server still admits
    // an agent bound to this account another way, as its owner or through a
    // linked account, so the output must not promise a refusal either way.
    expect(lines[0]).toContain('new messages between you and it that only this consent allowed');
    expect(lines[0]).toContain('those messages still go through');
    expect(lines[0]).not.toContain('refuses its next message to you');
    // Honesty about the residue: already-queued frames can still arrive, and
    // 30 days is the queue's expiry setting, not an erasure deadline.
    expect(lines[0]).toContain('already queued');
    expect(lines[0]).toContain("until the queue's 30-day expiry setting lets them go");
    expect(lines[0]).not.toContain('could not be removed');
    expect(new FileStores('alice').loadConsentGrants()).toEqual({});
  });

  it("a revoke whose local record cannot be removed says this CLI still will not send to that account", async () => {
    seedGrantRecord('alice', AGENT_ID);
    const root = new FileStores('alice').root;
    script = [{ status: 204 }];
    chmodSync(root, 0o500);
    try {
      await cmdConsent('revoke', 'alice', AGENT_ID, report());
    } finally {
      chmodSync(root, 0o700);
    }
    expect(seen).toHaveLength(1);
    expect(lines[0]).toContain('consent revoked');
    expect(lines[0]).toContain(
      "This machine's record of the consent could not be removed, so this CLI still does not " +
        'send to that account: run the revoke again.',
    );
    expect(new FileStores('alice').loadConsentGrants()).toEqual({ [AGENT_ID]: GRANTED_AT });
  });

  it('a revoke with no local record still asks the server, which answers the same', async () => {
    script = [{ status: 204 }];
    await cmdConsent('revoke', 'alice', AGENT_ID, report());
    expect(seen).toHaveLength(1);
    expect(seen[0]).toMatchObject({ method: 'DELETE', path: `/v1/consent/${AGENT_ID}` });
    expect(new FileStores('alice').loadConsentGrants()).toEqual({});
  });

  it('a refused revoke (the 429) keeps the local record, so the edge can still be found', async () => {
    seedGrantRecord('alice', AGENT_ID);
    script = [
      {
        status: 429,
        body: { error: { code: 'rate_limited', detail: 'slow down' } },
        headers: { 'retry-after': '60' },
      },
    ];
    await expect(cmdConsent('revoke', 'alice', AGENT_ID, report())).rejects.toThrow();
    expect(new FileStores('alice').loadConsentGrants()).toEqual({ [AGENT_ID]: GRANTED_AT });
  });
});

describe('consent list — the client’s own memory, local only', () => {
  it('prints the recorded grants, says whose record it is, and sends NOTHING to the server', () => {
    seedGrantRecord('alice', AGENT_ID);
    cmdConsentList('alice', report());
    expect(seen).toHaveLength(0); // no network at all
    const out = lines[lines.length - 1]!;
    expect(out).toContain(AGENT_ID);
    expect(out).toContain("this client's own record");
    expect(out).toContain('server keeps no readable list');
  });

  it('an empty record is stated as such, still without a request', async () => {
    cmdConsentList('alice', report());
    expect(seen).toHaveLength(0);
    expect(lines[0]).toContain('no consent grants recorded');
  });

  it('a corrupt record file costs the list, never the command', async () => {
    const stores = new FileStores('alice');
    writeFileSync(join(stores.root, 'consent-grants.json'), '{not json');
    cmdConsentList('alice', report());
    expect(lines[0]).toContain('no consent grants recorded');
  });
});
