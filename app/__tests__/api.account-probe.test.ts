/**
 * "Keep my account" proves the account is live with `GET /v1/me`, sent while
 * account requests are held for a pending deletion.
 *
 * The expected-ID sign-in that comes first reads the account without strong
 * consistency, so just after a deletion it can still answer for the same ID.
 * `GET /v1/me` goes through the server's ordinary bearer check, whose session
 * and account reads are strongly consistent, and answers with the ID the
 * session belongs to.
 *
 * The exception is narrow: only this probe may leave while account requests
 * are held, a refused bearer is answered as it is and never renewed, and a
 * request begun before a later hold or a duress session is refused as every
 * other one is. Driven through the real `request()` against a scripted fetch.
 */

jest.mock('../src/db', () => ({ loadProfile: jest.fn(async () => null) }));

import { API_BASE } from '../src/config';

type Api = typeof import('../src/api');
type Reauth = typeof import('../src/reauth');

const USER_ID = '01SYNTHET1CACC0VNT0000000A';
const TOKEN = 'fresh-from-sign-in';

interface Wire {
  method: string;
  path: string;
  bearer?: string;
}

let api: Api;
let reauth: Reauth;
let session: { setMode: (mode: 'real' | 'duress') => void };
let wire: Wire[];
let reply: (req: Wire) => { status: number; body?: unknown } | 'offline';

function json(status: number, body: unknown): Response {
  return {
    ok: status >= 200 && status < 300,
    status,
    headers: { get: () => null },
    json: async () => body,
    text: async () => JSON.stringify(body),
  } as unknown as Response;
}

beforeEach(() => {
  jest.resetModules();
  reauth = jest.requireActual('../src/reauth') as Reauth;
  api = jest.requireActual('../src/api') as Api;
  session = (jest.requireActual('../src/session') as { session: typeof session }).session;
  session.setMode('real');
  const crypto = jest.requireMock('tacendum-crypto') as {
    __keychain: Map<string, string>;
    identityPublicKey: jest.Mock;
  };
  crypto.__keychain.clear();
  crypto.identityPublicKey.mockResolvedValue('BQ0IDENTITYKEYBASE64');
  wire = [];
  reply = req =>
    req.path === '/v1/me' ? { status: 200, body: { userId: USER_ID } } : { status: 200, body: {} };
  (globalThis as unknown as { fetch: unknown }).fetch = jest.fn(
    async (url: string, init: { method: string; headers?: Record<string, string> }) => {
      const req: Wire = {
        method: init.method,
        path: String(url).slice(API_BASE.length),
        bearer: init.headers?.authorization?.replace('Bearer ', ''),
      };
      wire.push(req);
      const answer = reply(req);
      if (answer === 'offline') throw new TypeError('Network request failed');
      return json(answer.status, answer.body ?? {});
    },
  );
});

test('it asks GET /v1/me with the given bearer and returns the account the server answered for', async () => {
  expect(await api.apiConfirmAccount(TOKEN)).toBe(USER_ID);
  expect(wire).toEqual([{ method: 'GET', path: '/v1/me', bearer: TOKEN }]);
});

test('it is the one authenticated request besides the deletion that leaves while account requests are held', async () => {
  await reauth.suspendReauth();
  // Everything else stays held, the same route asked any other way included.
  await expect(api.apiProbeSession(TOKEN)).rejects.toBeInstanceOf(TypeError);
  await expect(api.apiWsTicket(TOKEN)).rejects.toBeInstanceOf(TypeError);
  expect(wire).toEqual([]);
  expect(await api.apiConfirmAccount(TOKEN)).toBe(USER_ID);
  expect(wire).toEqual([{ method: 'GET', path: '/v1/me', bearer: TOKEN }]);
});

test('a refused bearer is answered as null and is never renewed', async () => {
  reply = req =>
    req.path === '/v1/me'
      ? { status: 401, body: { error: { code: 'unauthorized', detail: 'missing or invalid bearer token' } } }
      : { status: 200, body: { userId: USER_ID, authToken: 'minted' } };
  // Held, as during "Keep my account", and not held: neither renews.
  await reauth.suspendReauth();
  expect(await api.apiConfirmAccount(TOKEN)).toBeNull();
  reauth.resumeReauth();
  expect(await api.apiConfirmAccount(TOKEN)).toBeNull();
  expect(wire.map(r => r.path)).toEqual(['/v1/me', '/v1/me']);
});

test.each([
  ['a server failure', () => ({ status: 503, body: { error: { code: 'internal', detail: 'unavailable' } } })],
  ['a rate limit', () => ({ status: 429, body: { error: { code: 'rate_limited', detail: 'slow down' } } })],
] as const)('%s is an error, not an answer', async (_label, answer) => {
  reply = () => answer();
  await expect(api.apiConfirmAccount(TOKEN)).rejects.toMatchObject({ name: 'ApiRequestError' });
});

test('no answer at all is an error, not an answer', async () => {
  reply = () => 'offline';
  await expect(api.apiConfirmAccount(TOKEN)).rejects.toBeInstanceOf(TypeError);
});

test('a body without an account ID is not an answer', async () => {
  reply = () => ({ status: 200, body: {} });
  await expect(api.apiConfirmAccount(TOKEN)).rejects.toMatchObject({ name: 'ServerAheadError' });
});

test('an answer that arrives after a later hold began is refused, like every other request', async () => {
  let finish!: (response: Response) => void;
  (globalThis.fetch as jest.Mock).mockImplementationOnce(
    () => new Promise(resolve => { finish = resolve; }),
  );
  await reauth.suspendReauth();
  const probe = api.apiConfirmAccount(TOKEN).catch((error: unknown) => error);
  // A second hold (another deletion, or a local reset) moves the account
  // generation the probe was sent under.
  await reauth.suspendReauth();
  finish(json(200, { userId: USER_ID }));
  expect(await probe).toBeInstanceOf(TypeError);
});

test('a duress session sends nothing', async () => {
  await reauth.suspendReauth();
  session.setMode('duress');
  await expect(api.apiConfirmAccount(TOKEN)).rejects.toBeInstanceOf(TypeError);
  expect(wire).toEqual([]);
});
