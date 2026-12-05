import { spawn } from 'node:child_process';
import { createServer, type IncomingMessage, type ServerResponse } from 'node:http';
import type { AddressInfo } from 'node:net';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterAll, beforeEach, describe, expect, it } from 'vitest';

/**
 * A returning `register` names the account it expects.
 *
 * `register` on a machine that already holds this name's identity is a
 * sign-in, and the server resolves the account from the identity key. If that
 * account was deleted, a sign-in that names no account would be answered by
 * creating a NEW one for the same key, and this client would quietly carry on
 * as a stranger. So a returning register sends the user id its profile
 * records, the server reads exactly that row, and an account that is gone is
 * refused here with nothing written and nothing uploaded. A first
 * registration, or a profile recorded for a different identity, sends no id
 * and keeps the ordinary path.
 *
 * Real child process against a local stand-in server: `main.ts` runs on
 * import, so the register command cannot be driven in-process.
 */

const home = mkdtempSync(join(tmpdir(), 'tacendum-register-expected-'));
const USER_ID = '01JREGEXPECTEDREGEXPECTED0';

const server = {
  gone: false,
  bodies: [] as Record<string, unknown>[],
  keys: 0,
};

function handle(req: IncomingMessage, res: ServerResponse, body: string): void {
  const json = (status: number, payload: unknown): void => {
    res.writeHead(status, { 'content-type': 'application/json' });
    res.end(JSON.stringify(payload));
  };
  if (req.method === 'POST' && req.url === '/v1/auth/challenge') {
    json(200, {
      challenge: Buffer.from('register-expected-challenge').toString('base64'),
      expiresAt: Math.floor(Date.now() / 1000) + 120,
    });
    return;
  }
  if (req.method === 'POST' && req.url === '/v1/auth') {
    server.bodies.push(JSON.parse(body) as Record<string, unknown>);
    if (server.gone) {
      json(409, { error: { code: 'account_gone', detail: 'this device account no longer exists' } });
      return;
    }
    json(200, { userId: USER_ID, authToken: `tok-${server.bodies.length}` });
    return;
  }
  if (req.method === 'PUT' && req.url === '/v1/keys') {
    server.keys += 1;
    json(200, {});
    return;
  }
  json(404, { error: { code: 'not_found', detail: 'no route' } });
}

const http = createServer((req, res) => {
  let body = '';
  req.on('data', (chunk: Buffer) => (body += chunk.toString()));
  req.on('end', () => handle(req, res, body));
});
await new Promise<void>((resolve) => http.listen(0, '127.0.0.1', () => resolve()));
const apiBase = `http://127.0.0.1:${(http.address() as AddressInfo).port}`;

afterAll(() => {
  http.close();
  rmSync(home, { recursive: true, force: true });
});

const repoRoot = fileURLToPath(new URL('../../..', import.meta.url));

function register(name: string): Promise<{ code: number | null; stderr: string }> {
  return new Promise((resolve, reject) => {
    const child = spawn(
      process.execPath,
      ['--import', 'tsx', 'packages/cli/src/main.ts', 'register', name],
      {
        cwd: repoRoot,
        env: { ...process.env, TACENDUM_HOME: home, TACENDUM_API: apiBase, NODE_USE_SYSTEM_CA: '0' },
      },
    );
    child.stdin.end();
    let stderr = '';
    child.stderr.on('data', (d: Buffer) => (stderr += d.toString()));
    child.on('error', reject);
    child.on('close', (code) => resolve({ code, stderr }));
  });
}

function profileBytes(name: string): Buffer {
  return readFileSync(join(home, name, 'profile.json'));
}

beforeEach(() => {
  server.gone = false;
  server.bodies = [];
  server.keys = 0;
});

describe('register names the account it expects when it is a sign-in', () => {
  it('a first registration sends no expected user id', async () => {
    const result = await register('regfirst');
    expect(result.code, `stderr was:\n${result.stderr}`).toBe(0);
    expect(server.bodies).toHaveLength(1);
    expect(server.bodies[0]).not.toHaveProperty('expectedUserId');
  }, 60_000);

  it('a returning register sends the user id its profile records', async () => {
    expect((await register('regback')).code).toBe(0);
    const second = await register('regback');
    expect(second.code, `stderr was:\n${second.stderr}`).toBe(0);
    expect(server.bodies).toHaveLength(2);
    expect(server.bodies[0]).not.toHaveProperty('expectedUserId');
    expect(server.bodies[1]?.expectedUserId).toBe(USER_ID);
  }, 60_000);

  it('an account the server no longer has is refused: exit 3, nothing written, nothing uploaded', async () => {
    expect((await register('reggone')).code).toBe(0);
    const before = profileBytes('reggone');
    const keysBefore = server.keys;

    server.gone = true;
    const result = await register('reggone');

    expect(result.code).toBe(3);
    expect(result.stderr).toContain('no longer exists on the server; nothing was created');
    expect(server.bodies.at(-1)?.expectedUserId).toBe(USER_ID);
    expect(profileBytes('reggone').equals(before)).toBe(true);
    expect(server.keys).toBe(keysBefore);
  }, 60_000);

  it('a profile recorded for a different identity keeps the first-registration path', async () => {
    expect((await register('regother')).code).toBe(0);
    const path = join(home, 'regother', 'profile.json');
    const profile = JSON.parse(readFileSync(path, 'utf8')) as Record<string, unknown>;
    const key = String(profile.identityKey);
    // Same length and alphabet, different bytes: an identity this machine
    // does not hold.
    profile.identityKey = `${key.slice(0, 4)}${key[4] === 'A' ? 'B' : 'A'}${key.slice(5)}`;
    writeFileSync(path, JSON.stringify(profile), { mode: 0o600 });

    const result = await register('regother');
    expect(result.code, `stderr was:\n${result.stderr}`).toBe(0);
    expect(server.bodies.at(-1)).not.toHaveProperty('expectedUserId');
  }, 60_000);
});
