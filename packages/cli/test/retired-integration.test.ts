import { afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { lstatSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

/**
 * An integration account stored on this machine is refused by every command
 * except `teardown`, in this process and before any request.
 *
 * Every test runs with a `fetch` that fails the test if it is called, so a
 * refusal that came from the network instead of from this client would be
 * red here. Each refusal is the same fixed sentence, exit 10, and leaves the
 * account directory exactly as it was.
 */

const API = 'http://retired.test';
process.env.TACENDUM_API = API;
const home = mkdtempSync(join(tmpdir(), 'tacendum-retired-'));
process.env.TACENDUM_HOME = home;

const { FileStores } = await import('../src/stores.js');
const { generateAndStoreKeys } = await import('../src/messaging.js');
const {
  loadProfile,
  readProfile,
  saveProfile,
  tryLoadProfile,
  RetiredIntegrationError,
  RETIRED_INTEGRATION_MESSAGE,
} = await import('../src/profile.js');
const { AuthSession } = await import('../src/session.js');
const { EXIT } = await import('../src/exit.js');
type CliError = import('../src/exit.js').CliError;
const { cmdSend } = await import('../src/send.js');
const { cmdRoom } = await import('../src/room-commands.js');
const { cmdConsent, cmdConsentList } = await import('../src/consent.js');
const { runDoctor } = await import('../src/doctor.js');
const { runTeardown } = await import('../src/teardown.js');
const { Reporter } = await import('../src/output.js');

const AGENT = 'agent-one';
const AGENT_ID = '01HXRRRRRRRRRRRRRRRRRRRRR1';
const PEER_ID = '01HXRRRRRRRRRRRRRRRRRRRRR2';
const ROOM_ID = '01HXRRRRRRRRRRRRRRRRRRRRR3';

beforeAll(async () => {
  const upload = await generateAndStoreKeys(new FileStores(AGENT));
  saveProfile({
    name: AGENT,
    identityKey: upload.identityKey,
    userId: AGENT_ID,
    authToken: 'stored-bearer-value',
    registrationId: upload.registrationId,
    deviceId: 1,
    accountClass: 'integration',
  });
}, 60_000);

const realFetch = globalThis.fetch;
let requests: string[] = [];

beforeEach(() => {
  requests = [];
  globalThis.fetch = (async (input: string | URL | Request, init?: RequestInit) => {
    requests.push(`${init?.method ?? 'GET'} ${String(input).replace(API, '')}`);
    throw new Error('no request may be made for a retired integration account');
  }) as typeof fetch;
});

afterEach(() => {
  globalThis.fetch = realFetch;
});

/** Every path, mode and byte under the account's directory. */
function snapshot(): Map<string, string> {
  const out = new Map<string, string>();
  const walk = (path: string): void => {
    const st = lstatSync(path);
    if (st.isDirectory()) {
      out.set(path, `dir ${st.mode}`);
      for (const name of readdirSync(path)) walk(join(path, name));
    } else {
      out.set(path, `${st.mode} ${readFileSync(path).toString('base64')}`);
    }
  };
  walk(join(home, AGENT));
  return out;
}

const quiet = (): InstanceType<typeof Reporter> => new Reporter({ json: true, plain: true });

async function refused(run: () => unknown): Promise<void> {
  const before = snapshot();
  const err = await Promise.resolve()
    .then(run)
    .then(
      () => null,
      (e: unknown) => e,
    );
  expect(err).toBeInstanceOf(RetiredIntegrationError);
  expect((err as CliError).exitCode).toBe(EXIT.REFUSED);
  expect((err as CliError).code).toBe('integration_retired');
  expect((err as Error).message).toBe(RETIRED_INTEGRATION_MESSAGE);
  // The sentence names no account.
  expect((err as Error).message).not.toContain(AGENT);
  expect(requests).toEqual([]);
  expect(snapshot()).toEqual(before);
}

describe('the refusal', () => {
  it('is one fixed sentence that points at teardown', () => {
    expect(RETIRED_INTEGRATION_MESSAGE).toBe(
      'this account is an AI integration, and this CLI no longer operates integrations. Run ' +
        '"tacendum teardown" to remove it from this machine and delete it from the server.',
    );
  });

  it('loading the profile to act on it refuses; reading its facts does not', async () => {
    await refused(() => loadProfile(AGENT));
    const read = readProfile(AGENT);
    expect(read.kind).toBe('ok');
    expect(read.kind === 'ok' && read.profile.accountClass).toBe('integration');
    expect(tryLoadProfile(AGENT)?.userId).toBe(AGENT_ID);
  });

  it('a session refuses it unless it is built to retire the account', async () => {
    await refused(() => new AuthSession(AGENT, new FileStores(AGENT)));
    expect(new AuthSession(AGENT, new FileStores(AGENT), { allowIntegration: true }).userId).toBe(
      AGENT_ID,
    );
  });
});

describe('every command that acts as the account refuses it before any request', () => {
  it('send', async () => {
    await refused(() =>
      cmdSend(AGENT, PEER_ID, 'hello', { title: undefined, attach: undefined, drain: false }, quiet()),
    );
  });

  for (const argv of [
    ['list', AGENT],
    ['show', AGENT, ROOM_ID],
    ['send', AGENT, ROOM_ID, 'hello'],
    ['create', AGENT, 'Kitchen', PEER_ID],
    ['add', AGENT, ROOM_ID, PEER_ID],
    ['accept', AGENT, ROOM_ID],
    ['leave', AGENT, ROOM_ID],
    ['delete', AGENT, ROOM_ID],
  ]) {
    it(`room ${argv[0]}`, async () => {
      await refused(() => cmdRoom(argv, quiet()));
    });
  }

  it('consent revoke and consent list', async () => {
    await refused(() => cmdConsent('revoke', AGENT, PEER_ID, quiet()));
    await refused(() => cmdConsentList(AGENT, quiet()));
  });
});

describe('doctor observes it and reports it', () => {
  it('reports one failed check that names teardown, and makes no request', async () => {
    const before = snapshot();
    const results = await runDoctor(AGENT);
    expect(results).toEqual([
      expect.objectContaining({
        check: 'account',
        ok: false,
        detail: 'retired AI integration: run tacendum teardown',
      }),
    ]);
    expect(requests).toEqual([]);
    expect(snapshot()).toEqual(before);
  });
});

describe('teardown is the one command that still acts on it', () => {
  it('signs in fresh, and deletes it once the server confirms it is an integration', async () => {
    let token = '';
    globalThis.fetch = (async (input: string | URL | Request, init?: RequestInit) => {
      const method = init?.method ?? 'GET';
      const path = String(input).replace(API, '');
      requests.push(`${method} ${path}`);
      const json = (status: number, body: unknown): Response =>
        new Response(JSON.stringify(body), {
          status,
          headers: { 'content-type': 'application/json' },
        });
      if (method === 'POST' && path === '/v1/auth/challenge') {
        return json(200, {
          challenge: Buffer.from('retire').toString('base64'),
          expiresAt: 4_000_000_000,
        });
      }
      if (method === 'POST' && path === '/v1/auth') {
        token = 'fresh-bearer-value';
        return json(200, { userId: AGENT_ID, authToken: token, accountClass: 'integration' });
      }
      if (method === 'DELETE' && path === '/v1/account') return json(200, {});
      throw new Error(`unexpected request ${method} ${path}`);
    }) as typeof fetch;
    const world = mkdtempSync(join(tmpdir(), 'tacendum-retired-world-'));
    mkdirSync(join(world, 'home'));
    try {
      const code = await runTeardown(
        { dryRun: false, yes: true, purgeLocal: false, projectDirs: [] },
        { json: true, emit: () => {}, note: () => {} },
        {
          home: join(world, 'home'),
          realHome: join(world, 'home'),
          platform: 'darwin',
          uid: 501,
          cwd: world,
          exec: () => {
            throw new Error('no service command expected');
          },
          now: () => Date.UTC(2026, 0, 2),
          sleep: async () => {},
          isInteractive: false,
          ask: async () => 'no',
        },
      );
      expect(code).toBe(EXIT.OK);
      expect(requests).toEqual([
        'POST /v1/auth/challenge',
        'POST /v1/auth',
        'DELETE /v1/account',
      ]);
    } finally {
      rmSync(world, { recursive: true, force: true });
    }
  });
});
