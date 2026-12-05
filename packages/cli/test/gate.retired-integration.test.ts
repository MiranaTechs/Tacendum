import { spawn } from 'node:child_process';
import { mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

/**
 * Through the real binary: an integration account stored on this machine is
 * refused by every account command, and an ordinary account's message or
 * call to an agent this machine records is refused, each with exit 10.
 *
 * The API points at a closed port. A command that reached the network would
 * fail to connect and exit 4, so an exit of 10 proves the refusal came from
 * this client, before any request. Every child runs with HOME, TACENDUM_HOME
 * and the working directory in temporary directories.
 */

const repoRoot = fileURLToPath(new URL('../../..', import.meta.url));
const MAIN = join(repoRoot, 'packages', 'cli', 'src', 'main.ts');
const TSX = pathToFileURL(join(repoRoot, 'node_modules', 'tsx', 'dist', 'loader.mjs')).href;
const DEAD_API = 'http://127.0.0.1:9';
process.env.TACENDUM_API = DEAD_API;

const RETIRED =
  'this account is an AI integration, and this CLI no longer operates integrations. Run ' +
  '"tacendum teardown" to remove it from this machine and delete it from the server.';
const TO_AGENT =
  'that recipient is an AI agent account; this CLI no longer sends to agents — nothing was sent';
const TO_GRANTED =
  'this account granted that recipient AI-agent consent with an earlier build, so this CLI ' +
  'does not send to it — nothing was sent. If it is a person, withdraw the grant first: ' +
  'tacendum consent revoke <account> <agent-id>';

const AGENT_ID = '01HXGGGGGGGGGGGGGGGGGGGGG1';
const PERSON_ID = '01HXGGGGGGGGGGGGGGGGGGGGG2';
const ADOPTED_ID = '01HXGGGGGGGGGGGGGGGGGGGGG3';
const STRANGER_ID = '01HXGGGGGGGGGGGGGGGGGGGGG4';
const ROOM_ID = '01HXGGGGGGGGGGGGGGGGGGGGG5';
const GRANTED_ID = '01HXGGGGGGGGGGGGGGGGGGGGG6';
const LINKED_ID = '01HXGGGGGGGGGGGGGGGGGGGGG7';

const root = mkdtempSync(join(tmpdir(), 'tacendum-retired-gate-'));
const home = join(root, 'home');
const tac = join(root, 'tacendum');
const cwd = join(root, 'work');
const elsewhere = join(root, 'elsewhere');

beforeAll(async () => {
  for (const dir of [home, tac, cwd]) mkdirSync(dir, { recursive: true });
  process.env.TACENDUM_HOME = tac;
  // An integration account whose directory in this home is a link to one
  // kept elsewhere; its profile is written through the link below.
  mkdirSync(join(elsewhere, 'linked-agent'), { recursive: true, mode: 0o700 });
  symlinkSync(join(elsewhere, 'linked-agent'), join(tac, 'linked-agent'));
  const { FileStores } = await import('../src/stores.js');
  const { generateAndStoreKeys } = await import('../src/messaging.js');
  const { saveProfile } = await import('../src/profile.js');
  for (const [name, userId, integration] of [
    ['agent-one', AGENT_ID, true],
    ['person-one', PERSON_ID, false],
    ['linked-agent', LINKED_ID, true],
  ] as const) {
    const upload = await generateAndStoreKeys(new FileStores(name));
    saveProfile({
      name,
      identityKey: upload.identityKey,
      userId,
      authToken: `stored-bearer-value-${name}`,
      registrationId: upload.registrationId,
      deviceId: 1,
      ...(integration ? { accountClass: 'integration' as const } : {}),
    });
  }
  // A machine the ordinary account adopted with a build up to 34.
  writeFileSync(
    join(tac, 'person-one', 'machine-peers.json'),
    JSON.stringify({ [ADOPTED_ID]: 1_700_000_000_000 }),
  );
  // An account the ordinary account granted AI-agent consent to with a build
  // up to 34.
  writeFileSync(
    join(tac, 'person-one', 'consent-grants.json'),
    JSON.stringify({ [GRANTED_ID]: 1_700_000_000_000 }),
  );
}, 120_000);

afterAll(() => rmSync(root, { recursive: true, force: true }));

function cli(args: string[]): Promise<{ code: number | null; stdout: string; stderr: string }> {
  return new Promise((resolve, reject) => {
    const child = spawn(process.execPath, ['--import', TSX, MAIN, ...args], {
      cwd,
      env: {
        ...process.env,
        HOME: home,
        TACENDUM_HOME: tac,
        TACENDUM_API: DEAD_API,
        TACENDUM_WS: 'ws://127.0.0.1:9/ws',
        TACENDUM_CREDENTIAL_STORE: 'file',
        NODE_USE_SYSTEM_CA: '0',
      },
      stdio: ['pipe', 'pipe', 'pipe'],
    });
    child.stdin.end();
    let stdout = '';
    let stderr = '';
    child.stdout.on('data', (d: Buffer) => (stdout += d.toString()));
    child.stderr.on('data', (d: Buffer) => (stderr += d.toString()));
    child.on('error', reject);
    child.on('close', (code) => resolve({ code, stdout, stderr }));
  });
}

describe('an integration account is refused by every command that acts as it', () => {
  const commands: string[][] = [
    ['whoami', 'agent-one'],
    ['send', 'agent-one', PERSON_ID, 'hello'],
    ['listen', 'agent-one', '--seconds', '1'],
    ['listen', 'agent-one', '--calls', '--seconds', '1'],
    ['sync', 'agent-one'],
    ['inbox', 'agent-one'],
    ['contacts', 'agent-one'],
    ['calllog', 'agent-one'],
    ['gcall', 'agent-one'],
    ['safety', 'agent-one', PERSON_ID],
    ['trust', 'agent-one', PERSON_ID],
    ['credential', 'agent-one'],
    ['room', 'list', 'agent-one'],
    ['room', 'send', 'agent-one', ROOM_ID, 'hello'],
    ['call', 'agent-one', PERSON_ID],
    ['call', 'agent-one', '--group', PERSON_ID],
    ['consent', 'list', 'agent-one'],
    ['register', 'agent-one'],
  ];
  for (const argv of commands) {
    it(`${argv.slice(0, argv[0] === 'room' || argv[0] === 'consent' ? 2 : 1).join(' ')}${argv.includes('--calls') ? ' --calls' : ''}${argv.includes('--group') ? ' --group' : ''} exits 10, not 4`, async () => {
      const r = await cli(argv);
      expect(r.code, r.stderr).toBe(10);
      expect(r.stderr).toContain(RETIRED);
    }, 60_000);
  }

  it('doctor reports the one failed check and exits non-zero without a request', async () => {
    const r = await cli(['doctor', 'agent-one']);
    expect(r.code).toBe(1);
    expect(r.stdout).toContain('FAIL account — retired AI integration: run tacendum teardown');
    expect(r.stdout + r.stderr).not.toMatch(/ECONNREFUSED|unreachable/);
  }, 60_000);

  it('register --integration is an unknown option', async () => {
    const r = await cli(['register', 'new-agent', '--integration']);
    expect(r.code).toBe(9);
    expect(r.stderr).toContain('unknown option');
  }, 60_000);
});

describe('an ordinary account may not message or call an agent this machine records', () => {
  for (const argv of [
    ['send', 'person-one', ADOPTED_ID, 'hello'],
    ['send', 'person-one', 'agent-one', 'hello'],
    ['call', 'person-one', ADOPTED_ID],
    ['call', 'person-one', '--group', AGENT_ID],
    ['call', 'person-one', '--group', STRANGER_ID, '--add', ADOPTED_ID],
  ]) {
    it(`${argv.join(' ').replace(/01HXG+\d/g, '<id>')} exits 10, not 4`, async () => {
      const r = await cli(argv);
      expect(r.code, r.stderr).toBe(10);
      expect(r.stderr).toContain(TO_AGENT);
    }, 60_000);
  }

  it('a message to anyone else still goes to the network (the control)', async () => {
    const r = await cli(['send', 'person-one', STRANGER_ID, 'hello']);
    expect(r.code).toBe(4);
  }, 60_000);
});

describe('nor message or call a linked agent profile, or an account it granted consent to', () => {
  for (const [argv, refusal] of [
    [['send', 'person-one', 'linked-agent', 'hello'], TO_AGENT],
    [['call', 'person-one', 'linked-agent'], TO_AGENT],
    [['call', 'person-one', '--group', 'linked-agent'], TO_AGENT],
    [['call', 'person-one', '--group', STRANGER_ID, '--add', 'linked-agent'], TO_AGENT],
    [['send', 'person-one', GRANTED_ID, 'hello'], TO_GRANTED],
    [['call', 'person-one', GRANTED_ID], TO_GRANTED],
    [['call', 'person-one', '--group', GRANTED_ID], TO_GRANTED],
    [['call', 'person-one', '--group', STRANGER_ID, '--add', GRANTED_ID], TO_GRANTED],
  ] as const) {
    it(`${argv.join(' ').replace(/01HXG+\d/g, '<id>')} exits 10, not 4`, async () => {
      const r = await cli([...argv]);
      expect(r.code, r.stderr).toBe(10);
      expect(r.stderr).toContain(refusal);
    }, 60_000);
  }
});
