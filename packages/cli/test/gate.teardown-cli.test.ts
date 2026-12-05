import { spawn } from 'node:child_process';
import {
  cpSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';

/**
 * `tacendum teardown` through the real binary: argument handling, the
 * confirmation rule, a host-file run and a server that cannot be reached.
 *
 * Every child runs with HOME, TACENDUM_HOME and the working directory set to
 * temporary directories, so it can only ever see files these tests wrote. No
 * fixture here holds a service file, and with HOME a temporary directory the
 * command would not touch a service manager even if one did. The API points
 * at a closed port.
 */

const repoRoot = fileURLToPath(new URL('../../..', import.meta.url));
const MAIN = join(repoRoot, 'packages', 'cli', 'src', 'main.ts');
const TSX = pathToFileURL(join(repoRoot, 'node_modules', 'tsx', 'dist', 'loader.mjs')).href;
const FIXTURES = fileURLToPath(new URL('./fixtures/teardown/', import.meta.url));
const DEAD_API = 'http://127.0.0.1:9';
// Set before this worker imports any CLI module, so the endpoint it resolves
// is the closed port too, never a live server.
process.env.TACENDUM_API = DEAD_API;

const ARGUMENT_REFUSAL =
  'teardown takes no account name: it retires every agent install in this home. ' +
  'Extra arguments are project directories, written as paths.';

/** An integration account with a real identity, generated once and copied
 * into each test's TACENDUM_HOME. */
const SEED = mkdtempSync(join(tmpdir(), 'tacendum-teardown-cli-seed-'));
const SEEDED_ID = '01HXAAAAAAAAAAAAAAAAAAAAA1';

beforeAll(async () => {
  process.env.TACENDUM_HOME = SEED;
  const { FileStores } = await import('../src/stores.js');
  const { generateAndStoreKeys } = await import('../src/messaging.js');
  const { saveProfile } = await import('../src/profile.js');
  const upload = await generateAndStoreKeys(new FileStores('fixture-one'));
  saveProfile({
    name: 'fixture-one',
    identityKey: upload.identityKey,
    userId: SEEDED_ID,
    authToken: 'stored-bearer-value-a',
    registrationId: upload.registrationId,
    deviceId: 1,
    accountClass: 'integration',
  });
}, 60_000);

afterAll(() => rmSync(SEED, { recursive: true, force: true }));

let root: string;
let home: string;
let tac: string;
let cwd: string;

beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), 'tacendum-teardown-cli-'));
  home = join(root, 'home');
  tac = join(root, 'tacendum');
  cwd = join(root, 'work');
  for (const dir of [home, tac, cwd]) mkdirSync(dir);
});

afterEach(() => rmSync(root, { recursive: true, force: true }));

function teardown(
  args: string[],
): Promise<{ code: number | null; stdout: string; stderr: string }> {
  return new Promise((resolve, reject) => {
    const child = spawn(process.execPath, ['--import', TSX, MAIN, 'teardown', ...args], {
      cwd,
      env: {
        ...process.env,
        HOME: home,
        TACENDUM_HOME: tac,
        TACENDUM_API: DEAD_API,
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

function fixture(name: string): string {
  return readFileSync(join(FIXTURES, name), 'utf8')
    .split('@@NODE@@')
    .join('/usr/local/bin/node')
    .split('@@ENTRY@@')
    .join('/opt/tacendum/packages/cli/dist/main.js')
    .split('@@HOME@@')
    .join(home);
}

function put(path: string, text: string): void {
  mkdirSync(dirname(path), { recursive: true });
  writeFileSync(path, text);
}

function installHostFiles(): { settings: string; cursor: string } {
  const settings = join(home, '.claude', 'settings.json');
  const cursor = join(home, '.cursor', 'hooks.json');
  put(settings, fixture('claude-settings.permission.installed.json'));
  put(cursor, fixture('cursor-hooks.installed.json'));
  return { settings, cursor };
}

function tree(dir: string): string[] {
  const out: string[] = [];
  const walk = (path: string): void => {
    for (const name of readdirSync(path, { withFileTypes: true })) {
      const full = join(path, name.name);
      if (name.isDirectory()) walk(full);
      else out.push(`${full} ${readFileSync(full).toString('base64')}`);
    }
  };
  walk(dir);
  return out.sort();
}

describe('tacendum teardown, run as a program', () => {
  it('--help prints its own help and exits 0', async () => {
    const r = await teardown(['--help']);
    expect(r.code).toBe(0);
    expect(r.stdout).toContain(
      'tacendum teardown [--dry-run] [--yes] [--purge-local] [<project-dir>...]',
    );
    expect(r.stdout).toContain('It takes no account name');
  }, 60_000);

  it('--dry-run --json prints one plan record and exits 0, changing nothing', async () => {
    installHostFiles();
    const before = tree(root);
    const r = await teardown(['--dry-run', '--json']);
    expect(r.code, r.stderr).toBe(0);
    const lines = r.stdout.trim().split('\n');
    expect(lines).toHaveLength(1);
    const plan = JSON.parse(lines[0] as string) as {
      record: string;
      ok: boolean;
      dryRun: boolean;
      notice: string;
      hosts: {
        path: string;
        change: string;
        entries: { kind: string; account: string | null }[];
      }[];
      units: unknown[];
      accounts: unknown[];
      purge: unknown[];
      reportOnly: unknown[];
      staleBackups: unknown[];
      nextSteps: unknown[];
    };
    expect(plan).toMatchObject({
      record: 'plan',
      ok: true,
      dryRun: true,
      units: [],
      accounts: [],
      purge: [],
    });
    expect(plan.notice).toMatch(/^Quit Claude Code, Claude desktop, Codex, Cursor and Gemini/);
    expect(plan.hosts.map((h) => [h.path, h.change, h.entries.length])).toEqual([
      [join(home, '.claude', 'settings.json'), 'rewrite', 3],
      [join(home, '.cursor', 'hooks.json'), 'rewrite', 2],
    ]);
    expect(tree(root)).toEqual(before);
  }, 60_000);

  it('an unknown flag exits 9', async () => {
    const r = await teardown(['--frobnicate']);
    expect(r.code).toBe(9);
  }, 60_000);

  it('an account name exits 9 with the fixed text and is not repeated', async () => {
    installHostFiles();
    const before = tree(root);
    const r = await teardown(['fixture-one']);
    expect(r.code).toBe(9);
    expect(r.stderr).toContain(`error: ${ARGUMENT_REFUSAL}`);
    expect(r.stdout).toBe('');
    expect(r.stderr.replace(ARGUMENT_REFUSAL, '')).not.toContain('fixture-one');
    expect(tree(root)).toEqual(before);
  }, 60_000);

  it('without --yes and without a terminal it prints the plan, exits 9 and changes nothing', async () => {
    installHostFiles();
    const before = tree(root);
    const r = await teardown([]);
    expect(r.code).toBe(9);
    expect(r.stdout.split('\n')[0]).toMatch(/^Quit Claude Code/);
    expect(r.stderr).toContain('run it again with --yes to confirm — nothing changed');
    expect(tree(root)).toEqual(before);
  }, 60_000);

  it('--yes with host files and no profiles removes the entries, keeps a backup, and exits 0', async () => {
    const { settings, cursor } = installHostFiles();
    const r = await teardown(['--yes']);
    expect(r.code, r.stderr).toBe(0);
    expect(readFileSync(settings, 'utf8')).toBe(fixture('claude-settings.pristine.json'));
    expect(readFileSync(cursor, 'utf8')).toBe(fixture('cursor-hooks.pristine.json'));
    const backups = readdirSync(join(home, '.claude')).filter((n) =>
      n.includes('.tacendum-teardown-'),
    );
    expect(backups).toHaveLength(1);
  }, 60_000);

  it('an integration account with the server unreachable exits 4, leaves its profile byte-identical and writes no marker', async () => {
    cpSync(join(SEED, 'fixture-one'), join(tac, 'fixture-one'), { recursive: true });
    const profile = readFileSync(join(tac, 'fixture-one', 'profile.json'));
    const r = await teardown(['--yes']);
    expect(r.code, r.stderr).toBe(4);
    expect(readFileSync(join(tac, 'fixture-one', 'profile.json')).equals(profile)).toBe(true);
    expect(existsSync(join(tac, 'fixture-one', 'teardown.json'))).toBe(false);
    expect(r.stdout).toContain('could not reach the server for fixture-one; nothing was deleted');
  }, 60_000);
});
