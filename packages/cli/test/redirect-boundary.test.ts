import { afterAll, beforeEach, describe, expect, it } from 'vitest';
import { createServer, type IncomingMessage, type Server, type ServerResponse } from 'node:http';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

/**
 * Where this client's HTTP requests may go: the configured API, and the
 * object-storage URLs the API hands out for one attachment. A redirect from
 * either is never followed, so no request — and no credential, and no
 * attachment bytes — reaches an address nobody configured or issued.
 *
 * Three local servers stand in for the three parties: the configured API,
 * the storage origin its presigned URLs name, and a SECOND origin every
 * redirect points at. The second origin must see nothing. No request leaves
 * this machine.
 */

interface Hit {
  method: string;
  url: string;
  authorization: string | null;
  body: string;
}

function recorder(
  hits: Hit[],
  answer: (req: IncomingMessage, res: ServerResponse, body: string) => void,
): Server {
  return createServer((req, res) => {
    let body = '';
    req.on('data', (chunk: Buffer) => {
      body += chunk.toString('utf8');
    });
    req.on('end', () => {
      hits.push({
        method: req.method ?? '',
        url: req.url ?? '',
        authorization: req.headers.authorization ?? null,
        body,
      });
      answer(req, res, body);
    });
  });
}

async function listen(server: Server): Promise<string> {
  await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve));
  const address = server.address();
  if (address === null || typeof address === 'string') throw new Error('no port');
  return `http://127.0.0.1:${address.port}`;
}

const secondHits: Hit[] = [];
const apiHits: Hit[] = [];
const storageHits: Hit[] = [];

const second = recorder(secondHits, (_req, res) => {
  res.writeHead(200, { 'content-type': 'application/json' });
  res.end('{"ticket":"from-the-second-origin","expiresAt":1}');
});
const secondOrigin = await listen(second);

/** Whether the API answers every route with a redirect to the second origin. */
let apiRedirects = true;

const api = recorder(apiHits, (req, res) => {
  if (apiRedirects) {
    res.writeHead(307, { location: `${secondOrigin}${req.url ?? '/'}` });
    res.end();
    return;
  }
  if (req.url === '/v1/ws-ticket') {
    res.writeHead(200, { 'content-type': 'application/json' });
    res.end('{"ticket":"example-ticket","expiresAt":1}');
    return;
  }
  res.writeHead(404, { 'content-type': 'application/json' });
  res.end('{"error":{"code":"not_found","detail":"no such route"}}');
});
const apiOrigin = await listen(api);

const BLOB = 'QUJDREVGR0g='; // base64 text, the shape the attachment store holds

const storage = recorder(storageHits, (req, res) => {
  switch (req.url) {
    case '/put-direct':
      res.writeHead(200);
      res.end();
      return;
    case '/get-direct':
      res.writeHead(200, { 'content-type': 'application/octet-stream' });
      res.end(BLOB);
      return;
    case '/put-redirect':
      res.writeHead(307, { location: `${secondOrigin}/put-elsewhere` });
      res.end();
      return;
    case '/get-redirect':
      res.writeHead(302, { location: `${secondOrigin}/get-elsewhere` });
      res.end();
      return;
    default:
      res.writeHead(404);
      res.end();
  }
});
const storageOrigin = await listen(storage);

// Set BEFORE the src imports: config.ts reads the environment once, at load.
const previous = {
  home: process.env.TACENDUM_HOME,
  api: process.env.TACENDUM_API,
  ws: process.env.TACENDUM_WS,
  store: process.env.TACENDUM_CREDENTIAL_STORE,
};
process.env.TACENDUM_HOME = mkdtempSync(join(tmpdir(), 'tacendum-redirects-'));
process.env.TACENDUM_API = apiOrigin;
// The socket is never reached in these tests; a closed local port keeps any
// attempt on this machine.
process.env.TACENDUM_WS = 'ws://127.0.0.1:9';
// The file backend, so doctor's credential check never runs the system
// keychain tool.
process.env.TACENDUM_CREDENTIAL_STORE = 'file';

const { apiWsTicket, downloadBlob, uploadBlob } = await import('../src/api.js');
const { runDoctor } = await import('../src/doctor.js');
const { CliError } = await import('../src/exit.js');
const { FileStores } = await import('../src/stores.js');
const { generateAndStoreKeys } = await import('../src/messaging.js');
const { saveProfile } = await import('../src/profile.js');

const ACCOUNT = 'redirect-probe';
const upload = await generateAndStoreKeys(new FileStores(ACCOUNT));
saveProfile({
  name: ACCOUNT,
  identityKey: upload.identityKey,
  userId: '01ARZ3NDEKTSV4RRFFQ69G5FAV',
  authToken: 'example-session-token',
  registrationId: upload.registrationId,
  deviceId: 1,
});

beforeEach(() => {
  secondHits.length = 0;
  apiHits.length = 0;
  storageHits.length = 0;
  apiRedirects = true;
});

afterAll(async () => {
  await Promise.all(
    [second, api, storage].map(s => new Promise<void>(resolve => s.close(() => resolve()))),
  );
  for (const [key, value] of [
    ['TACENDUM_HOME', previous.home],
    ['TACENDUM_API', previous.api],
    ['TACENDUM_WS', previous.ws],
    ['TACENDUM_CREDENTIAL_STORE', previous.store],
  ] as const) {
    if (value === undefined) delete process.env[key];
    else process.env[key] = value;
  }
});

async function failure(promise: Promise<unknown>): Promise<unknown> {
  return promise.then(
    () => null,
    (err: unknown) => err,
  );
}

describe('an API redirect is not followed', () => {
  it('an authenticated request stops at the configured API, bearer and all', async () => {
    const err = await failure(apiWsTicket('example-session-token'));
    expect(err).toBeInstanceOf(CliError);
    expect((err as Error).message).toContain('redirect');
    expect(apiHits.map(h => [h.method, h.url, h.authorization])).toEqual([
      ['POST', '/v1/ws-ticket', 'Bearer example-session-token'],
    ]);
    expect(secondHits).toEqual([]);
  });

  it("doctor's probes stop at the configured API too", async () => {
    const results = await runDoctor(ACCOUNT);
    expect(secondHits).toEqual([]);
    // It did ask the configured API — the probes ran, they just went no further.
    expect(apiHits.map(h => h.url)).toEqual(
      expect.arrayContaining(['/health', '/v1/me']),
    );
    const session = results.find(r => r.check === 'session');
    expect(session?.ok).toBe(false);
    expect(session?.detail).toContain('redirect');
  });

  it('a direct answer from the configured API still works, and only it saw the bearer', async () => {
    apiRedirects = false;
    expect(await apiWsTicket('example-session-token')).toBe('example-ticket');
    expect(apiHits.map(h => [h.url, h.authorization])).toEqual([
      ['/v1/ws-ticket', 'Bearer example-session-token'],
    ]);
    expect(secondHits).toEqual([]);
  });
});

describe('a storage redirect is not followed', () => {
  it('an upload sends its bytes to the issued URL and nowhere else', async () => {
    const err = await failure(uploadBlob(`${storageOrigin}/put-redirect`, BLOB));
    expect(err).toBeInstanceOf(CliError);
    expect((err as Error).message).toContain('redirect');
    expect(storageHits.map(h => [h.method, h.url, h.body])).toEqual([
      ['PUT', '/put-redirect', BLOB],
    ]);
    expect(secondHits).toEqual([]);
  });

  it('a download asks the issued URL and nowhere else', async () => {
    const err = await failure(downloadBlob(`${storageOrigin}/get-redirect`));
    expect(err).toBeInstanceOf(CliError);
    expect((err as Error).message).toContain('redirect');
    expect(storageHits.map(h => [h.method, h.url])).toEqual([['GET', '/get-redirect']]);
    expect(secondHits).toEqual([]);
  });

  it('a direct upload and download still work, and storage never sees an API bearer', async () => {
    await uploadBlob(`${storageOrigin}/put-direct`, BLOB);
    expect(await downloadBlob(`${storageOrigin}/get-direct`)).toBe(BLOB);
    expect(storageHits.map(h => [h.method, h.url, h.authorization])).toEqual([
      ['PUT', '/put-direct', null],
      ['GET', '/get-direct', null],
    ]);
    expect(storageHits[0]?.body).toBe(BLOB);
    expect(secondHits).toEqual([]);
    expect(apiHits).toEqual([]);
  });
});
