import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  chmodSync,
  cpSync,
  existsSync,
  lstatSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  statSync,
  symlinkSync,
  unlinkSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

/**
 * `tacendum teardown`, driven in-process against temporary homes.
 *
 * Every run here uses a complete injected io: a temporary HOME, a fake
 * service manager that only records what it is asked, a clock that advances
 * only when teardown sleeps, and no terminal unless a test supplies one. The
 * server is a stub `fetch`. Accounts are named `fixture-one`, `fixture-two`
 * (integration accounts) and `fixture-human` (an ordinary account), and the
 * host files are the frozen build-34 installer outputs under
 * `fixtures/teardown/`.
 */

const API = 'http://teardown.test';
process.env.TACENDUM_API = API;
const SEED = mkdtempSync(join(tmpdir(), 'tacendum-teardown-seed-'));
process.env.TACENDUM_HOME = SEED;

const seams = vi.hoisted(() => ({
  /** Make the Cursor planner return a result with one byte too many. */
  corruptCursorPlan: false,
  /** The digest of the synthetic notifier script in fixtures/teardown. */
  dispatcherSha256: '33fdb06e783951f28fdf399f6035efa3182c48a0f383477690ad30664055c373',
  deletedCredentials: [] as string[],
  /** When set, reading an account's credential fails with this fixed text,
   * as a locked keychain does. */
  credentialError: null as string | null,
  /** When set, the password database has no entry for this user. */
  noPasswdEntry: false,
}));

vi.mock('node:os', async (importOriginal) => {
  const real = await importOriginal<typeof import('node:os')>();
  return {
    ...real,
    userInfo: (...args: Parameters<typeof real.userInfo>) => {
      if (seams.noPasswdEntry) throw new Error('no password-database entry for this user');
      return real.userInfo(...args);
    },
  };
});

vi.mock('../src/teardown-hosts.js', async (importOriginal) => {
  const real = await importOriginal<typeof import('../src/teardown-hosts.js')>();
  return {
    ...real,
    planCursorHooks: (text: string, path?: string) => {
      const plan = real.planCursorHooks(text, path);
      return seams.corruptCursorPlan && plan.next !== undefined
        ? { ...plan, next: `${plan.next} ` }
        : plan;
    },
    isLegacyDispatcher: (bytes: Buffer) => real.isLegacyDispatcher(bytes, seams.dispatcherSha256),
  };
});

vi.mock('../src/keychain.js', async (importOriginal) => {
  const real = await importOriginal<typeof import('../src/keychain.js')>();
  const exit = await import('../src/exit.js');
  return {
    ...real,
    deleteCredential: (name: string) => {
      seams.deletedCredentials.push(name);
      return real.deleteCredential(name);
    },
    readCredential: (name: string) => {
      if (seams.credentialError !== null) {
        throw new exit.CliError(exit.EXIT.ERROR, seams.credentialError);
      }
      return real.readCredential(name);
    },
  };
});

const {
  ARGUMENT_REFUSAL,
  CONFIRM_QUESTION,
  NEEDS_YES,
  NOT_CONFIRMED,
  QUIT_NOTICE,
  ROOT_REFUSAL,
  ServiceGuardError,
  checkServiceCommand,
  productionIo,
  runTeardown,
} = await import('../src/teardown.js');
const { FileStores } = await import('../src/stores.js');
const { generateAndStoreKeys } = await import('../src/messaging.js');
const { saveProfile } = await import('../src/profile.js');
const { CliError, EXIT } = await import('../src/exit.js');
const { tryFileLockAsync } = await import('../src/lock.js');
const { migrateCredential } = await import('../src/keychain.js');

type Io = import('../src/teardown.js').TeardownIo;
type Options = import('../src/teardown.js').TeardownOptions;

const FIXTURES = fileURLToPath(new URL('./fixtures/teardown/', import.meta.url));
const NODE = '/usr/local/bin/node';
const ENTRY = '/opt/tacendum/packages/cli/dist/main.js';

const SEEDED = {
  'fixture-one': { userId: '01HXAAAAAAAAAAAAAAAAAAAAA1', integration: true },
  'fixture-two': { userId: '01HXAAAAAAAAAAAAAAAAAAAAA2', integration: true },
  'fixture-human': { userId: '01HXAAAAAAAAAAAAAAAAAAAAA3', integration: false },
} as const;
type Name = keyof typeof SEEDED;

beforeAll(async () => {
  for (const [name, account] of Object.entries(SEEDED)) {
    const upload = await generateAndStoreKeys(new FileStores(name));
    saveProfile({
      name,
      identityKey: upload.identityKey,
      userId: account.userId,
      // A stored token shares no text with anything teardown prints: the
      // credential redactor withholds any run of it that appears in output.
      authToken: `stored-bearer-value-${account.userId.slice(-1)}`,
      registrationId: upload.registrationId,
      deviceId: 1,
      ...(account.integration ? { accountClass: 'integration' as const } : {}),
    });
  }
}, 60_000);

// ---------------------------------------------------------------------------
// The world: a temporary HOME, TACENDUM_HOME and working directory
// ---------------------------------------------------------------------------

interface World {
  root: string;
  home: string;
  tac: string;
  cwd: string;
}

let w: World;

function makeWorld(
  accounts: readonly Name[] = ['fixture-one', 'fixture-two', 'fixture-human'],
): World {
  const root = mkdtempSync(join(tmpdir(), 'tacendum-teardown-'));
  const world = {
    root,
    home: join(root, 'home'),
    tac: join(root, 'tacendum'),
    cwd: join(root, 'work'),
  };
  mkdirSync(world.home);
  mkdirSync(world.cwd);
  mkdirSync(world.tac);
  for (const name of accounts) cpSync(join(SEED, name), join(world.tac, name), { recursive: true });
  process.env.TACENDUM_HOME = world.tac;
  return world;
}

function fixture(name: string, home = w.home): string {
  return readFileSync(join(FIXTURES, name), 'utf8')
    .split('@@NODE@@')
    .join(NODE)
    .split('@@ENTRY@@')
    .join(ENTRY)
    .split('@@HOME@@')
    .join(home);
}

function put(path: string, text: string): void {
  mkdirSync(dirname(path), { recursive: true });
  writeFileSync(path, text);
}

const H = {
  claude: () => join(w.home, '.claude', 'settings.json'),
  gemini: () => join(w.home, '.gemini', 'settings.json'),
  cursor: () => join(w.home, '.cursor', 'hooks.json'),
  codex: () => join(w.home, '.codex', 'config.toml'),
  desktop: () =>
    join(w.home, 'Library', 'Application Support', 'Claude', 'claude_desktop_config.json'),
  project: () => join(w.cwd, '.mcp.json'),
  skill: () => join(w.home, '.claude', 'skills', 'crew-chat', 'SKILL.md'),
  agents: () => join(w.home, '.codex', 'AGENTS.md'),
  geminiMd: () => join(w.home, '.gemini', 'GEMINI.md'),
  claudeJson: () => join(w.home, '.claude.json'),
  launchAgents: () => join(w.home, 'Library', 'LaunchAgents'),
  systemd: () => join(w.home, '.config', 'systemd', 'user'),
};

/** Every host file an install could write, as build 34 wrote it. */
function installHosts(): void {
  put(H.claude(), fixture('claude-settings.permission.installed.json'));
  put(H.gemini(), fixture('gemini-settings.installed.json'));
  put(H.cursor(), fixture('cursor-hooks.installed.json'));
  put(H.codex(), fixture('codex-config.mcp.installed.toml'));
  put(H.desktop(), fixture('claude-desktop-config.installed.json'));
  put(H.project(), fixture('project-mcp.installed.json'));
  put(H.skill(), fixture('skill-crew-chat.installed.md'));
  put(H.agents(), fixture('agents.installed.md'));
  put(H.geminiMd(), fixture('gemini-md.fresh.installed.md'));
}

/** What the host files hold after a successful teardown (null: deleted). */
function expectedHosts(): Map<string, string | null> {
  return new Map<string, string | null>([
    [H.claude(), fixture('claude-settings.pristine.json')],
    [H.gemini(), fixture('gemini-settings.pristine.json')],
    [H.cursor(), fixture('cursor-hooks.pristine.json')],
    // Removing the notify line leaves the blank line the installer added.
    [
      H.codex(),
      fixture('codex-config.pristine.toml').replace(
        '\n\n[profiles.fixture]',
        '\n\n\n[profiles.fixture]',
      ),
    ],
    [H.desktop(), fixture('claude-desktop-config.pristine.json')],
    [H.project(), null],
    [H.skill(), null],
    [H.agents(), fixture('agents.pristine.md')],
    [H.geminiMd(), null],
  ]);
}

function hostsMatch(expected: Map<string, string | null>): boolean {
  for (const [path, text] of expected) {
    if (text === null ? existsSync(path) : !existsSync(path) || readFileSync(path, 'utf8') !== text)
      return false;
  }
  return true;
}

const DARWIN_UNITS = [
  'com.miranatechnologies.tacendum.attend.fixture-one.plist',
  'com.miranatechnologies.tacendum.attend.fixture-two.plist',
  'com.miranatechnologies.tacendum.listen.fixture-human.plist',
  'com.miranatechnologies.tacendum.listen.fixture-one.plist',
  'com.miranatechnologies.tacendum.listen.fixture-two.plist',
];
const LINUX_UNITS = [
  'tacendum-attend-fixture-one.service',
  'tacendum-listen-fixture-human.service',
  'tacendum-listen-fixture-one.service',
];

function installUnits(
  platform: 'darwin' | 'linux',
  names = platform === 'darwin' ? DARWIN_UNITS : LINUX_UNITS,
): string[] {
  const dir = platform === 'darwin' ? H.launchAgents() : H.systemd();
  for (const name of names)
    put(join(dir, name), fixture(`${platform === 'darwin' ? 'launchd' : 'systemd'}/${name}`));
  return names.map((n) => join(dir, n));
}

const label = (plist: string): string => plist.replace(/\.plist$/, '');

/** Every path, mode, mtime and byte under the given roots. */
function snapshot(...roots: string[]): Map<string, string> {
  const out = new Map<string, string>();
  const walk = (path: string): void => {
    const st = lstatSync(path);
    if (st.isSymbolicLink()) {
      out.set(path, 'link');
    } else if (st.isDirectory()) {
      out.set(path, `dir ${st.mode}`);
      for (const name of readdirSync(path)) walk(join(path, name));
    } else {
      out.set(path, `${st.mode} ${st.mtimeMs} ${readFileSync(path).toString('base64')}`);
    }
  };
  for (const root of roots) walk(root);
  return out;
}

const everything = (): Map<string, string> => snapshot(w.home, w.tac, w.cwd);

// ---------------------------------------------------------------------------
// The fake io and the recording reporter
// ---------------------------------------------------------------------------

interface FakeIo {
  io: Io;
  execs: string[][];
  sleeps: number[];
  asked: string[];
  /** Labels `launchctl print` / `systemctl is-active` still report as up. */
  loaded: Set<string>;
  /** How many more times `print` succeeds after a bootout (per label). */
  stubborn: Map<string, number>;
  onExec: (() => void) | null;
}

function fakeIo(over: Partial<Io> = {}): FakeIo {
  let t = Date.UTC(2026, 0, 2, 3, 4, 5, 678);
  const fake: FakeIo = {
    io: undefined as unknown as Io,
    execs: [],
    sleeps: [],
    asked: [],
    loaded: new Set(),
    stubborn: new Map(),
    onExec: null,
  };
  fake.io = {
    home: w.home,
    realHome: w.home,
    platform: 'darwin',
    uid: 501,
    cwd: w.cwd,
    exec: (file, args) => {
      fake.onExec?.();
      fake.onExec = null;
      fake.execs.push([file, ...args]);
      events.push(`exec ${[file, ...args].join(' ')}`);
      const target = args[args.length - 1] ?? '';
      if (file === '/bin/launchctl') {
        const lbl = target.replace(/^gui\/\d+\//, '');
        if (args[0] === 'bootout') return '';
        const left = fake.stubborn.get(lbl) ?? 0;
        if (left > 0) {
          fake.stubborn.set(lbl, left === Infinity ? Infinity : left - 1);
          return 'state = running\n';
        }
        throw new Error('Could not find service');
      }
      if (file === 'systemctl') {
        if (args[1] === 'disable') {
          fake.loaded.delete(target);
          return '';
        }
        if (args[1] === 'is-active') {
          if (fake.loaded.has(target)) return 'active\n';
          throw new Error('inactive');
        }
        return '';
      }
      throw new Error(`unexpected command ${file}`);
    },
    now: () => t,
    sleep: async (ms) => {
      fake.sleeps.push(ms);
      t += ms;
    },
    isInteractive: false,
    ask: async (question) => {
      fake.asked.push(question);
      return 'no';
    },
    ...over,
  };
  return fake;
}

interface Recorder {
  report: {
    json: boolean;
    emit: (record: Record<string, unknown>, human: string) => void;
    note: (text: string) => void;
  };
  records: Record<string, unknown>[];
  human: string[];
  all: () => string;
}

function recorder(json = false): Recorder {
  const rec: Recorder = {
    report: {
      json,
      emit: (record, human) => {
        rec.records.push(record);
        rec.human.push(human);
        events.push('emit');
      },
      note: (text) => rec.human.push(text),
    },
    records: [],
    human: [],
    all: () => `${rec.human.join('\n')}\n${JSON.stringify(rec.records)}`,
  };
  return rec;
}

const opts = (over: Partial<Options> = {}): Options => ({
  dryRun: false,
  yes: true,
  purgeLocal: false,
  projectDirs: [],
  ...over,
});

// ---------------------------------------------------------------------------
// The server
// ---------------------------------------------------------------------------

interface Refusal {
  status: number;
  code: string;
  retryAfter?: string;
}

interface FakeAccount {
  integration: boolean;
  signIn?: Refusal;
  remove?: Refusal;
  /** The identity key the account's row holds; another key signing in is
   * answered `account_gone`, as build 34 answers a key that is not the
   * row's. Unset: any key is the row's. */
  key?: string;
  /** Answer a sign-in for this account with another user id. */
  answerAs?: string;
}

/** How the next DELETE goes wrong, once. */
type DeleteFault =
  /** The deletion happens; its answer never reaches the client. */
  | 'lost-after-apply'
  /** The request never reaches the server. */
  | 'lost-before-apply'
  /** The server answers 500 before it changes anything: the account is still
   * there and signs in. */
  | 'error-before-apply';

interface FakeServer {
  accounts: Map<string, FakeAccount>;
  tokens: Map<string, string>;
  authBodies: Record<string, unknown>[];
  deleted: string[];
  /** Each completed deletion releases the account's place with its owner
   * once. */
  slotReleases: string[];
  /** Requests that never answer. */
  hang: boolean;
  /** Requests that fail before reaching any server. */
  unreachable: boolean;
  minted: number;
  deleteFault: DeleteFault | null;
}

function freshServer(): FakeServer {
  return {
    accounts: new Map(
      Object.values(SEEDED).map((a) => [a.userId, { integration: a.integration }] as const),
    ),
    tokens: new Map(),
    authBodies: [],
    deleted: [],
    slotReleases: [],
    hang: false,
    unreachable: false,
    minted: 0,
    deleteFault: null,
  };
}

/** The server at API, and any other server a test starts. */
let server: FakeServer = freshServer();
let otherServers = new Map<string, FakeServer>();

/** Another reachable server, at `base`, holding no accounts. */
function startServer(base: string): FakeServer {
  const s = freshServer();
  s.accounts = new Map();
  otherServers.set(base, s);
  return s;
}

/** Everything that happened, in order: emits, execs and requests. */
let events: string[] = [];
let onFetch: (() => void) | null = null;
const realFetch = globalThis.fetch;

function answer(status: number, body: unknown, headers: Record<string, string> = {}): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'content-type': 'application/json', ...headers },
  });
}

function refusal(r: Refusal): Response {
  return answer(
    r.status,
    { error: { code: r.code, detail: 'refused' } },
    r.retryAfter === undefined ? {} : { 'retry-after': r.retryAfter },
  );
}

function installServer(): void {
  server = freshServer();
  otherServers = new Map();
  globalThis.fetch = (async (input: string | URL | Request, init?: RequestInit) => {
    onFetch?.();
    onFetch = null;
    const method = init?.method ?? 'GET';
    const url = String(input);
    // The longest base that holds this URL is the server that answers it.
    const base = [API, ...otherServers.keys()]
      .filter((b) => url.startsWith(`${b}/`))
      .sort((a, b) => b.length - a.length)[0];
    const s = base === API ? server : base === undefined ? undefined : otherServers.get(base);
    const path = base === undefined ? url : url.slice(base.length);
    events.push(`fetch ${method} ${base === API ? '' : (base ?? '')}${path}`);
    if (s === undefined || s.unreachable) throw new TypeError('fetch failed');
    if (s.hang) {
      return new Promise((_resolve, reject) => {
        init?.signal?.addEventListener('abort', () =>
          reject(init.signal?.reason ?? new Error('aborted')),
        );
      });
    }
    if (method === 'POST' && path === '/v1/auth/challenge') {
      return answer(200, {
        challenge: Buffer.from('teardown-challenge').toString('base64'),
        expiresAt: 4_000_000_000,
      });
    }
    if (method === 'POST' && path === '/v1/auth') {
      const body = JSON.parse(String(init?.body)) as Record<string, unknown>;
      s.authBodies.push(body);
      const userId = String(body.expectedUserId);
      const account = s.accounts.get(userId);
      if (account === undefined) return refusal({ status: 409, code: 'account_gone' });
      if (account.key !== undefined && account.key !== body.identityKey) {
        return refusal({ status: 409, code: 'account_gone' });
      }
      if (account.signIn !== undefined) return refusal(account.signIn);
      s.minted += 1;
      const token = `fresh-token-${s.minted}`;
      s.tokens.set(token, userId);
      return answer(200, {
        userId: account.answerAs ?? userId,
        authToken: token,
        ...(account.integration ? { accountClass: 'integration' } : {}),
      });
    }
    if (method === 'DELETE' && path === '/v1/account') {
      const fault = s.deleteFault;
      s.deleteFault = null;
      if (fault === 'lost-before-apply') throw new TypeError('fetch failed');
      const bearer = String((init?.headers as Record<string, string>).authorization ?? '').replace(
        'Bearer ',
        '',
      );
      const userId = s.tokens.get(bearer);
      if (userId === undefined) return refusal({ status: 401, code: 'unauthorized' });
      const account = s.accounts.get(userId) as FakeAccount;
      if (account.remove !== undefined) return refusal(account.remove);
      if (fault === 'error-before-apply') return refusal({ status: 500, code: 'internal' });
      // The row, its place with its owner, then every session of it.
      s.accounts.delete(userId);
      s.deleted.push(userId);
      s.slotReleases.push(userId);
      for (const [token, owner] of [...s.tokens]) if (owner === userId) s.tokens.delete(token);
      if (fault === 'lost-after-apply') throw new TypeError('fetch failed');
      return answer(200, {});
    }
    throw new Error(`unexpected request ${method} ${path}`);
  }) as typeof fetch;
}

const requests = (): string[] => events.filter((e) => e.startsWith('fetch '));
const authFor = (name: Name): Record<string, unknown>[] =>
  server.authBodies.filter((b) => b.expectedUserId === SEEDED[name].userId);

function marker(name: Name): Record<string, unknown> | null {
  const path = join(w.tac, name, 'teardown.json');
  return existsSync(path)
    ? (JSON.parse(readFileSync(path, 'utf8')) as Record<string, unknown>)
    : null;
}

/** The records teardown keeps of what servers confirmed for an account. */
function receipts(name: Name): Record<string, unknown>[] {
  const doc = marker(name);
  return Array.isArray(doc?.receipts) ? (doc.receipts as Record<string, unknown>[]) : [];
}

beforeEach(() => {
  w = makeWorld();
  events = [];
  onFetch = null;
  seams.corruptCursorPlan = false;
  seams.deletedCredentials = [];
  seams.credentialError = null;
  seams.noPasswdEntry = false;
  installServer();
});

afterEach(() => {
  globalThis.fetch = realFetch;
  vi.useRealTimers();
  rmSync(w.root, { recursive: true, force: true });
});

function backupsOf(path: string): string[] {
  const dir = dirname(path);
  const base = path.slice(dir.length + 1);
  return existsSync(dir)
    ? readdirSync(dir)
        .filter((n) => n.startsWith(`${base}.tacendum-teardown-`) && n.endsWith('.bak'))
        .map((n) => join(dir, n))
    : [];
}

// ---------------------------------------------------------------------------

describe('a full run with --yes on macOS', () => {
  it('unwires every host file, stops and removes the services, and deletes each integration account after the server confirms its class', async () => {
    installHosts();
    const plists = installUnits('darwin');
    const before = new Map(
      [...expectedHosts().keys()].map((p) => [p, readFileSync(p, 'utf8')] as const),
    );
    const humanProfile = readFileSync(join(w.tac, 'fixture-human', 'profile.json'));
    const fake = fakeIo();
    const rec = recorder(true);

    const code = await runTeardown(opts(), rec.report, fake.io);

    expect(code).toBe(EXIT.OK);
    expect(hostsMatch(expectedHosts())).toBe(true);
    expect(existsSync(dirname(H.skill()))).toBe(false);
    // A backup beside every edited or deleted file, holding the original
    // bytes, private to the owner. The skill file is the installer's own and
    // goes without one.
    for (const [path, original] of before) {
      const backups = backupsOf(path);
      if (path === H.skill()) {
        expect(backups).toEqual([]);
        continue;
      }
      expect(backups, path).toHaveLength(1);
      expect(readFileSync(backups[0] as string, 'utf8')).toBe(original);
      expect(statSync(backups[0] as string).mode & 0o077).toBe(0);
    }
    // Each service: bootout, then one print that says it is gone; the files
    // are removed.
    expect(fake.execs).toEqual(
      DARWIN_UNITS.flatMap((p) => [
        ['/bin/launchctl', 'bootout', `gui/501/${label(p)}`],
        ['/bin/launchctl', 'print', `gui/501/${label(p)}`],
      ]),
    );
    for (const plist of plists) expect(existsSync(plist)).toBe(false);
    // One fresh sign-in naming the account, then the deletion, for each
    // integration account; the ordinary account never reaches the server.
    expect(requests()).toEqual([
      'fetch POST /v1/auth/challenge',
      'fetch POST /v1/auth',
      'fetch DELETE /v1/account',
      'fetch POST /v1/auth/challenge',
      'fetch POST /v1/auth',
      'fetch DELETE /v1/account',
    ]);
    expect(authFor('fixture-one')).toHaveLength(1);
    expect(authFor('fixture-two')).toHaveLength(1);
    expect(authFor('fixture-human')).toHaveLength(0);
    expect(server.deleted).toEqual([SEEDED['fixture-one'].userId, SEEDED['fixture-two'].userId]);
    // Each record names the server that confirmed the deletion, the account
    // and the key it confirmed.
    for (const name of ['fixture-one', 'fixture-two'] as const) {
      expect(receipts(name)).toEqual([
        expect.objectContaining({
          api: API,
          userId: SEEDED[name].userId,
          identityKey: expect.stringMatching(/^[A-Za-z0-9+/]+=*$/),
          state: 'deleted',
        }),
      ]);
    }
    expect(readFileSync(join(w.tac, 'fixture-human', 'profile.json')).equals(humanProfile)).toBe(
      true,
    );
    // Local state stays without --purge-local.
    for (const name of Object.keys(SEEDED)) expect(existsSync(join(w.tac, name))).toBe(true);

    // The plan record comes first and leads with the notice; the result
    // carries both user ids; the ordinary account's service is labelled.
    expect(rec.records.map((r) => r.record)).toEqual(['plan', 'result']);
    expect(rec.records[0]?.notice).toBe(QUIT_NOTICE);
    const result = rec.records[1] as {
      ok: boolean;
      accounts: { name: string; userId: string; status: string }[];
      units: { label: string; accountKind: string; status: string }[];
    };
    expect(result.ok).toBe(true);
    expect(result.accounts).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          name: 'fixture-one',
          userId: SEEDED['fixture-one'].userId,
          status: 'deleted',
        }),
        expect.objectContaining({
          name: 'fixture-two',
          userId: SEEDED['fixture-two'].userId,
          status: 'deleted',
        }),
        expect.objectContaining({ name: 'fixture-human', status: 'kept' }),
      ]),
    );
    expect(result.units.find((u) => u.label.endsWith('fixture-human'))).toMatchObject({
      accountKind: 'ordinary',
      status: 'removed',
    });
  });

  it('prints the quit notice first, then the plan, and names each retired account with its user id', async () => {
    installHosts();
    installUnits('darwin');
    const rec = recorder();

    expect(await runTeardown(opts(), rec.report, fakeIo().io)).toBe(EXIT.OK);

    expect(rec.human[0]?.split('\n')[0]).toBe(QUIT_NOTICE);
    const text = rec.human.join('\n');
    expect(text).toContain(`deleted fixture-one (${SEEDED['fixture-one'].userId})`);
    expect(text).toContain(`deleted fixture-two (${SEEDED['fixture-two'].userId})`);
    expect(text).toContain(
      'com.miranatechnologies.tacendum.listen.fixture-human: stopped and removed — service removed; account kept',
    );
    expect(text).toContain('fixture-human (01HXAAAAAAAAAAAAAAAAAAAAA3) — kept: ordinary account');
  });

  it('does everything in order: the plan, then every host write, then every service command, then every request', async () => {
    installHosts();
    const plists = installUnits('darwin');
    const fake = fakeIo();
    const rec = recorder();
    let hostsDoneAtFirstExec = false;
    let planShownAtFirstExec = false;
    fake.onExec = () => {
      hostsDoneAtFirstExec = hostsMatch(expectedHosts());
      planShownAtFirstExec = rec.records.length === 1;
    };
    let execsAtFirstFetch = -1;
    let unitsGoneAtFirstFetch = false;
    onFetch = () => {
      execsAtFirstFetch = fake.execs.length;
      unitsGoneAtFirstFetch = plists.every((p) => !existsSync(p));
    };

    expect(await runTeardown(opts(), rec.report, fake.io)).toBe(EXIT.OK);

    expect(planShownAtFirstExec).toBe(true);
    expect(hostsDoneAtFirstExec).toBe(true);
    expect(execsAtFirstFetch).toBe(DARWIN_UNITS.length * 2);
    expect(unitsGoneAtFirstFetch).toBe(true);
    expect(events[0]).toBe('emit');
    expect(events.at(-1)).toBe('emit');
  });
});

describe('a full run with --yes on Linux', () => {
  it('disables and stops each unit, waits until it is inactive, removes the files, then reloads once and resets each', async () => {
    const units = installUnits('linux');
    const fake = fakeIo({ platform: 'linux' });
    for (const name of LINUX_UNITS) fake.loaded.add(name);

    expect(await runTeardown(opts(), recorder().report, fake.io)).toBe(EXIT.OK);

    expect(fake.execs).toEqual([
      ...LINUX_UNITS.flatMap((u) => [
        ['systemctl', '--user', 'disable', '--now', u],
        ['systemctl', '--user', 'is-active', u],
      ]),
      ['systemctl', '--user', 'daemon-reload'],
      ...LINUX_UNITS.map((u) => ['systemctl', '--user', 'reset-failed', u]),
    ]);
    for (const unit of units) expect(existsSync(unit)).toBe(false);
    expect(server.deleted).toEqual([SEEDED['fixture-one'].userId, SEEDED['fixture-two'].userId]);
  });
});

describe('--dry-run', () => {
  for (const yes of [false, true]) {
    it(`reads and plans but writes, runs and sends nothing${yes ? ' (with --yes too)' : ''}`, async () => {
      installHosts();
      installUnits('darwin');
      put(
        H.claudeJson(),
        JSON.stringify({
          mcpServers: { tacendum: { command: NODE, args: [ENTRY, 'mcp', '--account', 'fixture-one'] } },
        }),
      );
      const before = everything();
      const fake = fakeIo();
      const rec = recorder(true);

      const code = await runTeardown(opts({ dryRun: true, yes }), rec.report, fake.io);

      expect(code).toBe(EXIT.OK);
      expect(everything()).toEqual(before);
      expect(fake.execs).toEqual([]);
      expect(fake.asked).toEqual([]);
      expect(requests()).toEqual([]);
      expect(rec.records).toHaveLength(1);
      const plan = rec.records[0] as {
        record: string;
        dryRun: boolean;
        hosts: { path: string; entries: unknown[]; backup?: string }[];
        units: unknown[];
        accounts: { name: string; message: string }[];
        reportOnly: { path: string; where: string }[];
      };
      expect(plan.record).toBe('plan');
      expect(plan.dryRun).toBe(true);
      expect(plan.hosts.map((h) => h.path).sort()).toEqual([...expectedHosts().keys()].sort());
      expect(plan.hosts.every((h) => h.entries.length > 0)).toBe(true);
      expect(plan.hosts.find((h) => h.path === H.claude())?.backup).toMatch(
        /settings\.json\.tacendum-teardown-.+\.bak$/,
      );
      expect(plan.units).toHaveLength(DARWIN_UNITS.length);
      expect(plan.accounts.map((a) => [a.name, a.message])).toEqual([
        ['fixture-human', 'kept: ordinary account'],
        ['fixture-one', 'delete after the server confirms its class'],
        ['fixture-two', 'delete after the server confirms its class'],
      ]);
      expect(plan.reportOnly).toEqual([{ path: H.claudeJson(), where: 'top-level' }]);
    });
  }
});

describe('a second run', () => {
  it('finds nothing to do: no write, no service command, no request, exit 0', async () => {
    installHosts();
    installUnits('darwin');
    expect(await runTeardown(opts(), recorder().report, fakeIo().io)).toBe(EXIT.OK);
    events = [];
    const before = everything();
    const fake = fakeIo();
    const rec = recorder();

    expect(await runTeardown(opts(), rec.report, fake.io)).toBe(EXIT.OK);

    expect(everything()).toEqual(before);
    expect(fake.execs).toEqual([]);
    expect(requests()).toEqual([]);
    expect(rec.all()).toContain('nothing to do');
    expect(rec.all()).toContain('fixture-one (01HXAAAAAAAAAAAAAAAAAAAAA1) — already retired');
  });
});

describe('what holds accounts back', () => {
  it('an unparseable ~/.claude/settings.json changes nothing at all and sends no request', async () => {
    installHosts();
    installUnits('darwin');
    put(H.claude(), '{ "hooks": ');
    const before = everything();
    const fake = fakeIo();

    expect(await runTeardown(opts(), recorder().report, fake.io)).toBe(EXIT.ERROR);

    expect(everything()).toEqual(before);
    expect(fake.execs).toEqual([]);
    expect(requests()).toEqual([]);
  });

  it('a permission hook in a form teardown does not recognize changes nothing, prints the remedy and sends no request', async () => {
    installHosts();
    const settings = JSON.parse(fixture('claude-settings.permission.installed.json')) as {
      hooks: { PermissionRequest: { hooks: { command: string }[] }[] };
    };
    (settings.hooks.PermissionRequest[0] as { hooks: { command: string }[] }).hooks[0] = {
      command: `${NODE} ${ENTRY} claude-permission --account fixture-one --approvals 35 --verbose`,
    };
    put(H.claude(), JSON.stringify(settings, null, 2));
    const before = everything();
    const rec = recorder();

    expect(await runTeardown(opts(), rec.report, fakeIo().io)).toBe(EXIT.ERROR);

    expect(everything()).toEqual(before);
    expect(requests()).toEqual([]);
    expect(rec.all()).toContain(
      'has a hook that runs claude-permission in a form teardown does not recognize; remove that hook by hand, then run teardown again.',
    );
  });

  it('a permission hook in a symbolically linked settings file holds back only its own account', async () => {
    installHosts();
    const plists = installUnits('darwin');
    const real = join(w.root, 'dotfiles', 'settings.json');
    put(real, fixture('claude-settings.permission.installed.json'));
    unlinkSync(H.claude());
    symlinkSync(real, H.claude());
    const realBefore = readFileSync(real, 'utf8');
    const rec = recorder(true);

    expect(await runTeardown(opts(), rec.report, fakeIo().io)).toBe(EXIT.ERROR);

    expect(readFileSync(real, 'utf8')).toBe(realBefore);
    expect(lstatSync(H.claude()).isSymbolicLink()).toBe(true);
    expect(authFor('fixture-one')).toHaveLength(0);
    expect(server.deleted).toEqual([SEEDED['fixture-two'].userId]);
    // fixture-one's services stay up: its permission hook still waits on one.
    for (const plist of plists) {
      expect(existsSync(plist), plist).toBe(plist.includes('fixture-one'));
    }
    const result = rec.records[1] as { accounts: { name: string; status: string }[] };
    expect(result.accounts.find((a) => a.name === 'fixture-one')?.status).toBe('blocked');
  });

  it('a profile that cannot be read is skipped, says who can disconnect it, and sends nothing for it', async () => {
    writeFileSync(join(w.tac, 'fixture-two', 'profile.json'), '{ not json', { mode: 0o600 });
    const rec = recorder();

    expect(await runTeardown(opts(), rec.report, fakeIo().io)).toBe(EXIT.ERROR);

    expect(authFor('fixture-two')).toHaveLength(0);
    expect(server.deleted).toEqual([SEEDED['fixture-one'].userId]);
    expect(rec.all()).toContain(
      "fixture-two: its profile could not be read; skipped — if it is a machine account, its owner's phone can disconnect it",
    );
  });
});

describe('symbolically linked host files', () => {
  it('a link to a file with no Tacendum entry is not refused: a dry run exits 0 and lists neither file', async () => {
    const dotfiles = join(w.root, 'dotfiles');
    put(join(dotfiles, 'AGENTS.md'), '# my own notes\n');
    put(join(dotfiles, 'gemini.json'), fixture('gemini-settings.pristine.json'));
    mkdirSync(dirname(H.agents()), { recursive: true });
    mkdirSync(dirname(H.gemini()), { recursive: true });
    symlinkSync(join(dotfiles, 'AGENTS.md'), H.agents());
    symlinkSync(join(dotfiles, 'gemini.json'), H.gemini());
    const before = everything();
    const rec = recorder(true);

    expect(await runTeardown(opts({ dryRun: true }), rec.report, fakeIo().io)).toBe(EXIT.OK);

    const plan = rec.records[0] as { hosts: { path: string }[] };
    expect(plan.hosts.map((h) => h.path)).not.toContain(H.agents());
    expect(plan.hosts.map((h) => h.path)).not.toContain(H.gemini());
    expect(everything()).toEqual(before);
  });

  it('a link at the Claude Code settings path that points nowhere holds nothing back: the integration accounts are deleted', async () => {
    mkdirSync(dirname(H.claude()), { recursive: true });
    symlinkSync(join(w.root, 'nowhere.json'), H.claude());

    expect(await runTeardown(opts(), recorder().report, fakeIo().io)).toBe(EXIT.OK);

    expect(server.deleted).toEqual([SEEDED['fixture-one'].userId, SEEDED['fixture-two'].userId]);
    expect(lstatSync(H.claude()).isSymbolicLink()).toBe(true);
  });

  it('GEMINI.md linked to an AGENTS.md that holds the block: the first run edits AGENTS.md and names the link, the second exits 0', async () => {
    put(H.agents(), fixture('agents.installed.md'));
    mkdirSync(dirname(H.geminiMd()), { recursive: true });
    symlinkSync(H.agents(), H.geminiMd());
    const first = recorder();

    expect(await runTeardown(opts(), first.report, fakeIo().io)).toBe(EXIT.ERROR);

    expect(first.all()).toContain(`${H.geminiMd()} is a symbolic link`);
    expect(readFileSync(H.agents(), 'utf8')).toBe(fixture('agents.pristine.md'));
    expect(lstatSync(H.geminiMd()).isSymbolicLink()).toBe(true);

    const second = recorder();
    expect(await runTeardown(opts(), second.report, fakeIo().io)).toBe(EXIT.OK);
    expect(second.all()).not.toContain('is a symbolic link');
  });
});

describe('the login-home guard and the io object', () => {
  it("does not touch services when HOME is not the login user's home, and holds their accounts back", async () => {
    const plists = installUnits('darwin');
    const fake = fakeIo({ realHome: join(w.root, 'someone-else') });
    const rec = recorder();

    expect(await runTeardown(opts(), rec.report, fake.io)).toBe(EXIT.ERROR);

    expect(fake.execs).toEqual([]);
    for (const plist of plists) expect(existsSync(plist)).toBe(true);
    expect(server.deleted).toEqual([]);
    expect(rec.all()).toContain("HOME is not the login user's home — not stopped");
  });

  it('says so in the plan too: a dry run with HOME not the login home lists the services as left and exits 1', async () => {
    installUnits('darwin');
    const fake = fakeIo({ realHome: join(w.root, 'someone-else') });
    const rec = recorder(true);

    expect(await runTeardown(opts({ dryRun: true }), rec.report, fake.io)).toBe(EXIT.ERROR);

    const plan = rec.records[0] as {
      units: { action: string; note?: string }[];
      accounts: { name: string; status: string }[];
    };
    expect(plan.units).toHaveLength(DARWIN_UNITS.length);
    for (const unit of plan.units as { action: string; note?: string; label: string }[]) {
      expect(unit.action).toBe('left');
      // The note says why, and how to finish by hand.
      expect(unit.note).toContain("HOME is not the login user's home — not stopped");
      expect(unit.note).toContain(`launchctl bootout gui/$(id -u)/${unit.label}`);
    }
    expect(plan.accounts.filter((a) => a.status === 'blocked').map((a) => a.name)).toEqual([
      'fixture-one',
      'fixture-two',
    ]);
    expect(fake.execs).toEqual([]);
  });

  it('a login home that cannot be looked up is never taken to be HOME: services are left and their accounts held back', async () => {
    const plists = installUnits('darwin');
    const fake = fakeIo({ realHome: '' });
    const rec = recorder();

    expect(await runTeardown(opts(), rec.report, fake.io)).toBe(EXIT.ERROR);

    expect(fake.execs).toEqual([]);
    for (const plist of plists) expect(existsSync(plist)).toBe(true);
    expect(server.deleted).toEqual([]);
    // Said once, in the next steps: what a service left running does.
    expect(rec.all()).toContain('is restarted every 60 s until teardown can finish');
  });

  it('the production io treats a user with no password-database entry as having no known login home', () => {
    seams.noPasswdEntry = true;
    const witness = join(w.root, 'ran');
    const script = join(w.root, 'would-run.sh');
    writeFileSync(script, `#!/bin/sh\ntouch '${witness}'\n`, { mode: 0o755 });

    const io = productionIo();

    expect(io.realHome).toBe('');
    expect(() => io.exec(script, [])).toThrow(ServiceGuardError);
    expect(existsSync(witness)).toBe(false);
  });

  it("started as root with another user's HOME: exits 9 before anything is read, written, run or sent", async () => {
    installHosts();
    installUnits('darwin');
    const before = everything();
    const fake = fakeIo({ uid: 0, realHome: '/var/root' });
    const rec = recorder();

    const err = await runTeardown(opts(), rec.report, fake.io).then(
      () => null,
      (e: unknown) => e,
    );

    expect(err).toBeInstanceOf(CliError);
    expect((err as InstanceType<typeof CliError>).exitCode).toBe(EXIT.USAGE);
    expect((err as Error).message).toBe(ROOT_REFUSAL);
    expect(rec.records).toEqual([]);
    expect(rec.human).toEqual([]);
    expect(everything()).toEqual(before);
    expect(fake.execs).toEqual([]);
    expect(requests()).toEqual([]);
  });

  const fields: (keyof Io)[] = [
    'home',
    'realHome',
    'platform',
    'uid',
    'cwd',
    'exec',
    'now',
    'sleep',
    'isInteractive',
    'ask',
  ];
  for (const field of fields) {
    it(`refuses an io object without ${field} before reading anything`, async () => {
      installHosts();
      const before = everything();
      const partial: Record<string, unknown> = { ...fakeIo().io };
      delete partial[field];
      const rec = recorder();

      await expect(
        runTeardown(opts(), rec.report, partial as unknown as Io),
      ).rejects.toBeInstanceOf(TypeError);

      expect(rec.records).toEqual([]);
      expect(everything()).toEqual(before);
      expect(requests()).toEqual([]);
    });
  }

  it('refuses an io argument that is present but undefined, rather than using the real one', async () => {
    await expect(
      runTeardown(opts(), recorder().report, undefined as unknown as Io),
    ).rejects.toBeInstanceOf(TypeError);
  });

  it('the production launcher refuses to run anything when HOME is not the login home', () => {
    // Under this test HOME is a temporary directory. The command is a script
    // that would leave a file behind if it ever ran.
    const witness = join(w.root, 'ran');
    const script = join(w.root, 'would-run.sh');
    writeFileSync(script, `#!/bin/sh\ntouch '${witness}'\n`, { mode: 0o755 });

    expect(() => productionIo().exec(script, [])).toThrow(ServiceGuardError);
    expect(() => productionIo().exec(script, [])).toThrow("HOME is not the login user's home");
    expect(existsSync(witness)).toBe(false);
  });

  it("the production launcher runs only teardown's own service commands, addressed to Tacendum services", () => {
    const same = '/home/fixture';
    const ok = (file: string, args: string[]): void => checkServiceCommand(file, args, same, same);
    expect(() =>
      ok('/bin/launchctl', [
        'bootout',
        'gui/501/com.miranatechnologies.tacendum.listen.fixture-one',
      ]),
    ).not.toThrow();
    expect(() =>
      ok('/bin/launchctl', [
        'print',
        'gui/501/com.miranatechnologies.tacendum.review-peer.fixture-two',
      ]),
    ).not.toThrow();
    expect(() =>
      ok('systemctl', ['--user', 'disable', '--now', 'tacendum-calls-fixture-one.service']),
    ).not.toThrow();
    expect(() =>
      ok('systemctl', ['--user', 'is-active', 'tacendum-listen-fixture-one.service']),
    ).not.toThrow();
    expect(() =>
      ok('systemctl', ['--user', 'reset-failed', 'tacendum-listen-fixture-one.service']),
    ).not.toThrow();
    expect(() => ok('systemctl', ['--user', 'daemon-reload'])).not.toThrow();
    for (const [file, args] of [
      ['/bin/sh', ['-c', 'true']],
      ['/bin/launchctl', ['bootstrap', 'gui/501', '/tmp/x.plist']],
      ['/bin/launchctl', ['bootout', 'gui/501/com.example.other']],
      ['/bin/launchctl', ['bootout', 'system/com.miranatechnologies.tacendum.listen.fixture-one']],
      ['launchctl', ['print', 'gui/501/com.miranatechnologies.tacendum.listen.fixture-one']],
      ['systemctl', ['disable', '--now', 'tacendum-listen-fixture-one.service']],
      ['systemctl', ['--user', 'stop', 'tacendum-listen-fixture-one.service']],
      ['systemctl', ['--user', 'disable', '--now', 'sshd.service']],
    ] as const) {
      expect(() => ok(file, [...args]), `${file} ${args.join(' ')}`).toThrow(ServiceGuardError);
    }
    expect(() =>
      checkServiceCommand(
        '/bin/launchctl',
        ['print', 'gui/501/com.miranatechnologies.tacendum.listen.fixture-one'],
        '/tmp/a',
        same,
      ),
    ).toThrow(ServiceGuardError);
  });

  it('every account these tests create or name is a reserved fixture name', () => {
    for (const name of [...Object.keys(SEEDED), ...DARWIN_UNITS, ...LINUX_UNITS]) {
      expect(name).toMatch(/(^|[.-])fixture-(one|two|human)(\.plist|\.service)?$/);
    }
  });
});

describe('what the server says decides', () => {
  beforeEach(() => {
    rmSync(w.root, { recursive: true, force: true });
    w = makeWorld(['fixture-one']);
  });

  const run = async (json = false): Promise<{ code: number; rec: Recorder }> => {
    const rec = recorder(json);
    const code = await runTeardown(opts(), rec.report, fakeIo().io);
    return { code, rec };
  };

  it('deletes after a fresh sign-in reports the account as an integration', async () => {
    const { code } = await run();
    expect(code).toBe(EXIT.OK);
    expect(requests()).toEqual([
      'fetch POST /v1/auth/challenge',
      'fetch POST /v1/auth',
      'fetch DELETE /v1/account',
    ]);
    expect(server.authBodies[0]?.expectedUserId).toBe(SEEDED['fixture-one'].userId);
    expect(server.deleted).toEqual([SEEDED['fixture-one'].userId]);
  });

  it('does not delete an account the server holds as ordinary, whatever the profile says, and says how to use it again', async () => {
    (server.accounts.get(SEEDED['fixture-one'].userId) as FakeAccount).integration = false;
    const { code, rec } = await run();
    expect(code).toBe(EXIT.ERROR);
    expect(requests()).not.toContain('fetch DELETE /v1/account');
    expect(marker('fixture-one')).toBeNull();
    expect(rec.all()).toContain(
      'the server holds fixture-one as an ordinary account — not deleted',
    );
    expect(rec.all()).toContain(
      `remove "accountClass" from ${join(w.tac, 'fixture-one', 'profile.json')}`,
    );
  });

  it('a credential this CLI cannot read exits 1, says why, sends nothing and writes no marker', async () => {
    seams.credentialError = 'the keychain is locked; unlock it, then run the command again';
    const { code, rec } = await run();
    expect(code).toBe(EXIT.ERROR);
    expect(requests()).toEqual([]);
    expect(marker('fixture-one')).toBeNull();
    expect(rec.all()).toContain(
      'teardown could not finish fixture-one; nothing was deleted (the keychain is locked; unlock it, then run the command again)',
    );
  });

  it('signs in fresh even when the stored token is still valid', async () => {
    server.tokens.set('stored-bearer-value-1', SEEDED['fixture-one'].userId);
    expect((await run()).code).toBe(EXIT.OK);
    expect(requests()).toEqual([
      'fetch POST /v1/auth/challenge',
      'fetch POST /v1/auth',
      'fetch DELETE /v1/account',
    ]);
  });

  it('an account this server does not accept, with no record of this machine deleting it, is not retired: everything stays', async () => {
    server.accounts.delete(SEEDED['fixture-one'].userId);
    const { code, rec } = await run();
    expect(code).toBe(EXIT.AUTH);
    expect(marker('fixture-one')).toBeNull();
    expect(rec.all()).toContain('This server could not confirm retirement');
    expect(rec.all()).not.toContain('already retired');
  });

  it('a key this server reports revoked, with no record of this machine deleting it, is not retired: everything stays', async () => {
    (server.accounts.get(SEEDED['fixture-one'].userId) as FakeAccount).signIn = {
      status: 403,
      code: 'identity_tombstoned',
    };
    expect((await run()).code).toBe(EXIT.AUTH);
    expect(marker('fixture-one')).toBeNull();
    expect(requests()).not.toContain('fetch DELETE /v1/account');
  });

  it('a rate-limited deletion exits 8, says how long to wait, and writes no marker', async () => {
    (server.accounts.get(SEEDED['fixture-one'].userId) as FakeAccount).remove = {
      status: 429,
      code: 'rate_limited',
      retryAfter: '30',
    };
    const { code, rec } = await run();
    expect(code).toBe(EXIT.RATELIMIT);
    expect(rec.all()).toContain('retry after 30 s');
    expect(marker('fixture-one')).toBeNull();
  });

  it('a server error exits 4 and writes no marker', async () => {
    (server.accounts.get(SEEDED['fixture-one'].userId) as FakeAccount).signIn = {
      status: 500,
      code: 'internal',
    };
    expect((await run()).code).toBe(EXIT.NETWORK);
    expect(marker('fixture-one')).toBeNull();
  });

  it('an unreachable server exits 4 and keeps local state', async () => {
    server.unreachable = true;
    const profile = readFileSync(join(w.tac, 'fixture-one', 'profile.json'));
    expect((await run()).code).toBe(EXIT.NETWORK);
    expect(marker('fixture-one')).toBeNull();
    expect(readFileSync(join(w.tac, 'fixture-one', 'profile.json')).equals(profile)).toBe(true);
  });

  it('a request that never answers is abandoned after its budget and exits 7', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    server.hang = true;
    let settled: unknown = 'PENDING';
    const started = new Promise<void>((resolve) => {
      onFetch = resolve;
    });
    const call = runTeardown(opts(), recorder().report, fakeIo().io).then(
      (value) => (settled = value),
      (err: unknown) => (settled = err),
    );
    await started;
    await vi.advanceTimersByTimeAsync(9_000);
    expect(settled).toBe('PENDING');
    await vi.advanceTimersByTimeAsync(2_000);
    await call;
    expect(settled).toBe(EXIT.TIMEOUT);
    expect(marker('fixture-one')).toBeNull();
  });

  it('retires an account whose stored token cannot be presented: it signs in fresh, then deletes', async () => {
    const path = join(w.tac, 'fixture-one', 'profile.json');
    const profile = JSON.parse(readFileSync(path, 'utf8')) as Record<string, unknown>;
    writeFileSync(path, JSON.stringify({ ...profile, authToken: 'unusable\ntoken' }), {
      mode: 0o600,
    });
    expect((await run()).code).toBe(EXIT.OK);
    expect(server.deleted).toEqual([SEEDED['fixture-one'].userId]);
  });

  it('an identity key that is gone exits 3, sends nothing, and keeps local state', async () => {
    unlinkSync(join(w.tac, 'fixture-one', 'identity.json'));
    const { code, rec } = await run();
    expect(code).toBe(EXIT.AUTH);
    expect(requests()).toEqual([]);
    expect(marker('fixture-one')).toBeNull();
    expect(existsSync(join(w.tac, 'fixture-one', 'profile.json'))).toBe(true);
    expect(rec.all()).toContain(
      "cannot sign in as this machine for fixture-one; nothing was deleted — its owner's phone can disconnect it",
    );
  });

  it('a deletion the server refuses exits 1 and writes no marker', async () => {
    (server.accounts.get(SEEDED['fixture-one'].userId) as FakeAccount).remove = {
      status: 409,
      code: 'crew_not_empty',
    };
    const { code, rec } = await run();
    expect(code).toBe(EXIT.ERROR);
    expect(marker('fixture-one')).toBeNull();
    expect(rec.all()).toContain('the server refused to delete fixture-one; nothing was deleted');
  });
});

describe('the record of a retired account names its server', () => {
  beforeEach(() => {
    rmSync(w.root, { recursive: true, force: true });
    w = makeWorld(['fixture-one']);
  });

  const plant = (api: string | undefined): void => {
    const record = {
      v: 1,
      server: 'retired',
      ...(api === undefined ? {} : { api }),
      userId: SEEDED['fixture-one'].userId,
      at: '2026-01-01T00:00:00.000Z',
    };
    writeFileSync(join(w.tac, 'fixture-one', 'teardown.json'), `${JSON.stringify(record)}\n`, {
      mode: 0o600,
    });
  };

  it('the plan names the server, in its text and in its JSON record', async () => {
    const text = recorder();
    await runTeardown(opts({ dryRun: true }), text.report, fakeIo().io);
    expect(text.all()).toContain(`accounts (on ${API}):`);

    const json = recorder(true);
    await runTeardown(opts({ dryRun: true }), json.report, fakeIo().io);
    expect(json.records[0]?.api).toBe(API);
  });

  for (const api of ['https://elsewhere.example', undefined]) {
    it(`a record ${api === undefined ? 'that names no server' : 'for another server'} is not believed: the account is signed in again, and --purge-local removes nothing on its strength`, async () => {
      plant(api);
      server.unreachable = true;
      const rec = recorder();

      expect(await runTeardown(opts({ purgeLocal: true }), rec.report, fakeIo().io)).toBe(
        EXIT.NETWORK,
      );

      expect(requests()).toContain('fetch POST /v1/auth/challenge');
      expect(rec.all()).not.toContain('already retired');
      expect(existsSync(join(w.tac, 'fixture-one', 'profile.json'))).toBe(true);
      expect(seams.deletedCredentials).toEqual([]);
    });
  }

  it('an older record that names only this server’s origin is not believed either: with the account gone, --purge-local removes nothing on its strength', async () => {
    plant(API);
    server.accounts.delete(SEEDED['fixture-one'].userId);
    const rec = recorder();

    expect(await runTeardown(opts({ purgeLocal: true }), rec.report, fakeIo().io)).toBe(EXIT.AUTH);

    expect(requests()).toContain('fetch POST /v1/auth');
    expect(rec.all()).toContain('This server could not confirm retirement');
    expect(existsSync(join(w.tac, 'fixture-one', 'profile.json'))).toBe(true);
    expect(existsSync(join(w.tac, 'fixture-one', 'identity.json'))).toBe(true);
    expect(seams.deletedCredentials).toEqual([]);
  });

  it('the record this server confirmed, for this account and this key, is believed on a later run: no request, and --purge-local removes the local files', async () => {
    expect(await runTeardown(opts(), recorder().report, fakeIo().io)).toBe(EXIT.OK);
    events = [];
    const rec = recorder();

    expect(await runTeardown(opts({ purgeLocal: true }), rec.report, fakeIo().io)).toBe(EXIT.OK);

    expect(requests()).toEqual([]);
    expect(rec.all()).toContain('fixture-one (01HXAAAAAAAAAAAAAAAAAAAAA1) — already retired');
    expect(rec.all()).toContain(`already retired: the record this machine keeps for ${API} marks the account deleted`);
    expect(existsSync(join(w.tac, 'fixture-one'))).toBe(false);
    expect(seams.deletedCredentials).toEqual(['fixture-one']);
  });

  it('a record of a deletion of this account with another key is not believed', async () => {
    const record = {
      v: 2,
      receipts: [
        {
          api: API,
          userId: SEEDED['fixture-one'].userId,
          identityKey: 'another-machine-public-key',
          state: 'deleted',
          at: '2026-01-01T00:00:00.000Z',
        },
      ],
    };
    writeFileSync(join(w.tac, 'fixture-one', 'teardown.json'), `${JSON.stringify(record)}\n`, { mode: 0o600 });
    server.accounts.delete(SEEDED['fixture-one'].userId);
    const rec = recorder();

    expect(await runTeardown(opts({ purgeLocal: true }), rec.report, fakeIo().io)).toBe(EXIT.AUTH);

    expect(rec.all()).not.toContain('already retired');
    expect(existsSync(join(w.tac, 'fixture-one', 'identity.json'))).toBe(true);
    expect(seams.deletedCredentials).toEqual([]);
  });
});

describe('retirement is proven before anything local is removed', () => {
  beforeEach(() => {
    rmSync(w.root, { recursive: true, force: true });
    w = makeWorld(['fixture-one']);
    put(join(w.tac, 'state', 'fixture-one', 'messages.jsonl'), '{}\n');
  });

  /** teardown, built against the server at `base`. */
  async function teardownAt(base: string): Promise<typeof runTeardown> {
    vi.resetModules();
    process.env.TACENDUM_API = base;
    try {
      return (await import('../src/teardown.js')).runTeardown;
    } finally {
      process.env.TACENDUM_API = API;
    }
  }

  const id = SEEDED['fixture-one'].userId;
  const kept = (): void => {
    expect(existsSync(join(w.tac, 'fixture-one', 'profile.json'))).toBe(true);
    expect(existsSync(join(w.tac, 'fixture-one', 'identity.json'))).toBe(true);
    expect(existsSync(join(w.tac, 'state', 'fixture-one', 'messages.jsonl'))).toBe(true);
    expect(seams.deletedCredentials).toEqual([]);
  };
  const purged = (): void => {
    expect(existsSync(join(w.tac, 'fixture-one'))).toBe(false);
    expect(existsSync(join(w.tac, 'state', 'fixture-one'))).toBe(false);
    expect(seams.deletedCredentials).toEqual(['fixture-one']);
  };

  it('a second server that answers and does not know the account: nothing is retired or purged; the account’s own server then retires it and the purge follows', async () => {
    const other = startServer('http://other.test');
    const atOther = await teardownAt('http://other.test');
    const rec = recorder(true);

    expect(await atOther(opts({ purgeLocal: true }), rec.report, fakeIo().io)).toBe(EXIT.AUTH);

    expect(other.authBodies).toHaveLength(1);
    expect(other.deleted).toEqual([]);
    expect(server.authBodies).toHaveLength(0);
    kept();
    expect(receipts('fixture-one').filter((r) => r.state === 'deleted')).toEqual([]);
    expect(rec.all()).toContain('This server could not confirm retirement');
    expect(rec.all()).toContain('accounts (on http://other.test)');
    const result = rec.records[1] as { accounts: { status: string }[]; purge: { status: string }[] };
    expect(result.accounts[0]?.status).not.toMatch(/deleted|retired/);
    expect(result.purge[0]?.status).not.toBe('removed');

    const atHome = await teardownAt(API);
    expect(await atHome(opts({ purgeLocal: true }), recorder().report, fakeIo().io)).toBe(EXIT.OK);

    expect(server.deleted).toEqual([id]);
    expect(server.slotReleases).toEqual([id]);
    purged();
  });

  it('two base paths on one host: a deletion confirmed under one never purges under the other', async () => {
    const atA = startServer(`${API}/a`);
    startServer(`${API}/b`);
    atA.accounts.set(id, { integration: true });
    const onB = await teardownAt(`${API}/b`);
    const onA = await teardownAt(`${API}/a`);

    expect(await onB(opts({ purgeLocal: true }), recorder().report, fakeIo().io)).toBe(EXIT.AUTH);
    kept();

    expect(await onA(opts(), recorder().report, fakeIo().io)).toBe(EXIT.OK);
    expect(atA.deleted).toEqual([id]);
    expect(receipts('fixture-one')).toEqual([
      expect.objectContaining({ api: `${API}/a`, userId: id, state: 'deleted' }),
    ]);

    // Later, under the other base path: the record is not this server's.
    expect(await onB(opts({ purgeLocal: true }), recorder().report, fakeIo().io)).toBe(EXIT.AUTH);
    kept();

    // Under its own: purged.
    events = [];
    expect(await onA(opts({ purgeLocal: true }), recorder().report, fakeIo().io)).toBe(EXIT.OK);
    expect(requests()).toEqual([]);
    purged();
  });

  it('a key that is not the account’s: the server does not accept it, and nothing is retired or purged', async () => {
    (server.accounts.get(id) as FakeAccount).key = 'another-machine-public-key';
    const rec = recorder();

    expect(await runTeardown(opts({ purgeLocal: true }), rec.report, fakeIo().io)).toBe(EXIT.AUTH);

    expect(server.deleted).toEqual([]);
    kept();
    expect(rec.all()).toContain('This server could not confirm retirement');
  });

  it('a server that answers for another account: nothing is retired or purged', async () => {
    (server.accounts.get(id) as FakeAccount).answerAs = '01HXAAAAAAAAAAAAAAAAAAAAA9';
    const rec = recorder();

    expect(await runTeardown(opts({ purgeLocal: true }), rec.report, fakeIo().io)).toBe(EXIT.AUTH);

    expect(requests()).not.toContain('fetch DELETE /v1/account');
    kept();
    expect(rec.all()).toContain('This server could not confirm retirement');
  });

  it('an ordinary account is never deleted or purged, and no record is written for it', async () => {
    (server.accounts.get(id) as FakeAccount).integration = false;

    expect(await runTeardown(opts({ purgeLocal: true }), recorder().report, fakeIo().io)).toBe(
      EXIT.ERROR,
    );

    expect(requests()).not.toContain('fetch DELETE /v1/account');
    kept();
    expect(marker('fixture-one')).toBeNull();
  });

  it('a deletion whose answer is lost after it happened: reported as unconfirmed, nothing purged; the next run confirms it and purges', async () => {
    server.deleteFault = 'lost-after-apply';
    const rec = recorder(true);

    expect(await runTeardown(opts({ purgeLocal: true }), rec.report, fakeIo().io)).toBe(
      EXIT.NETWORK,
    );

    expect(server.deleted).toEqual([id]);
    kept();
    const text = rec.all();
    expect(text).toContain(
      'Retirement could not be confirmed. Local account files were kept. Retry on the same server.',
    );
    expect(text).not.toContain('nothing was deleted');
    expect(text).not.toContain('already retired');
    expect(receipts('fixture-one')).toEqual([
      expect.objectContaining({ api: API, userId: id, state: 'pending' }),
    ]);
    const result = rec.records[1] as { accounts: { status: string }[]; purge: { status: string }[] };
    expect(result.accounts[0]?.status).toBe('unconfirmed');
    expect(result.purge[0]?.status).not.toBe('removed');

    // The retry: the credential it was sent with no longer works, and the
    // server no longer has the account it confirmed this machine held.
    events = [];
    const retry = recorder();
    expect(await runTeardown(opts({ purgeLocal: true }), retry.report, fakeIo().io)).toBe(EXIT.OK);

    expect(requests()).toEqual([
      'fetch DELETE /v1/account',
      'fetch POST /v1/auth/challenge',
      'fetch POST /v1/auth',
    ]);
    // The client cannot tell whose request removed the account, or whether
    // its key was revoked instead, so the line says what this machine had
    // recorded and what the server answered, not that the server confirmed
    // this deletion.
    expect(retry.all()).toContain(
      `deleted fixture-one (${id}) — counted as deleted: this machine had set out to delete it on this server, and the server no longer accepts its key for the account`,
    );
    expect(server.slotReleases).toEqual([id]);
    purged();
  });

  it('what already changed on this machine is reported on its own, in the text and the JSON, beside an unconfirmed deletion', async () => {
    installHosts();
    const [plist] = installUnits('darwin', ['com.miranatechnologies.tacendum.listen.fixture-one.plist']) as [string];
    server.deleteFault = 'lost-after-apply';
    const json = recorder(true);

    expect(await runTeardown(opts(), json.report, fakeIo().io)).toBe(EXIT.NETWORK);

    const result = json.records[1] as {
      completed: { hostFiles: { path: string; status: string }[]; services: { path: string }[] };
      accounts: { status: string; message: string }[];
    };
    expect(result.completed.hostFiles.map((h) => h.path).sort()).toEqual([...expectedHosts().keys()].sort());
    expect(result.completed.services).toEqual([expect.objectContaining({ path: plist })]);
    expect(result.accounts[0]).toMatchObject({
      status: 'unconfirmed',
      message: 'Retirement could not be confirmed. Local account files were kept. Retry on the same server.',
    });

    // The same, as text, on a fresh home.
    rmSync(w.root, { recursive: true, force: true });
    w = makeWorld(['fixture-one']);
    installServer();
    installHosts();
    server.deleteFault = 'lost-after-apply';
    const text = recorder();
    expect(await runTeardown(opts(), text.report, fakeIo().io)).toBe(EXIT.NETWORK);
    const report = text.human.at(-1) as string;
    const changedAt = report.indexOf('changed on this machine:');
    const accountsAt = report.indexOf(`accounts (on ${API}):`);
    expect(changedAt).toBeGreaterThan(-1);
    expect(accountsAt).toBeGreaterThan(changedAt);
    expect(report.slice(changedAt, accountsAt)).toContain(`${H.claude()}: removed`);
    expect(report.slice(accountsAt)).toContain(
      'fixture-one: Retirement could not be confirmed. Local account files were kept. Retry on the same server.',
    );
    expect(report).not.toContain('nothing was changed');
  });

  it('a deletion that never reached the server: the next run sends it again with the same credential, and the purge follows', async () => {
    server.deleteFault = 'lost-before-apply';

    expect(await runTeardown(opts({ purgeLocal: true }), recorder().report, fakeIo().io)).toBe(
      EXIT.NETWORK,
    );
    expect(server.deleted).toEqual([]);
    kept();

    events = [];
    expect(await runTeardown(opts({ purgeLocal: true }), recorder().report, fakeIo().io)).toBe(
      EXIT.OK,
    );

    expect(requests()).toEqual(['fetch DELETE /v1/account']);
    expect(server.deleted).toEqual([id]);
    expect(server.slotReleases).toEqual([id]);
    purged();
  });

  it('a deletion the server answers with a 500 and does not apply: unconfirmed, then finished by the retry, which releases the owner’s place once', async () => {
    server.deleteFault = 'error-before-apply';
    const rec = recorder();

    expect(await runTeardown(opts({ purgeLocal: true }), rec.report, fakeIo().io)).toBe(
      EXIT.NETWORK,
    );
    expect(rec.all()).toContain('Retirement could not be confirmed.');
    kept();

    expect(await runTeardown(opts({ purgeLocal: true }), recorder().report, fakeIo().io)).toBe(
      EXIT.OK,
    );
    expect(server.deleted).toEqual([id]);
    expect(server.slotReleases).toEqual([id]);
    purged();
  });

  it('a pre-deletion copy of the home reports absence on the server and gains no purge', async () => {
    const copy = join(w.root, 'copy');
    cpSync(w.tac, copy, { recursive: true });
    expect(await runTeardown(opts(), recorder().report, fakeIo().io)).toBe(EXIT.OK);
    expect(server.deleted).toEqual([id]);

    process.env.TACENDUM_HOME = copy;
    seams.deletedCredentials = [];
    const rec = recorder();
    expect(await runTeardown(opts({ purgeLocal: true }), rec.report, fakeIo().io)).toBe(EXIT.AUTH);

    expect(rec.all()).toContain('This server could not confirm retirement');
    expect(existsSync(join(copy, 'fixture-one', 'identity.json'))).toBe(true);
    expect(existsSync(join(copy, 'state', 'fixture-one', 'messages.jsonl'))).toBe(true);
    expect(seams.deletedCredentials).toEqual([]);
  });
});

describe('waiting for a stopped service', () => {
  it('polls until launchd no longer knows the service, on the injected clock', async () => {
    const plist = installUnits('darwin', [
      'com.miranatechnologies.tacendum.listen.fixture-one.plist',
    ])[0] as string;
    const fake = fakeIo();
    fake.stubborn.set('com.miranatechnologies.tacendum.listen.fixture-one', 3);

    expect(await runTeardown(opts(), recorder().report, fake.io)).toBe(EXIT.OK);

    expect(fake.sleeps).toEqual([250, 250, 250]);
    expect(existsSync(plist)).toBe(false);
    expect(server.deleted).toContain(SEEDED['fixture-one'].userId);
  });

  it('gives up after five seconds, leaves the service file and holds its account back', async () => {
    const plist = installUnits('darwin', [
      'com.miranatechnologies.tacendum.listen.fixture-one.plist',
    ])[0] as string;
    const fake = fakeIo();
    fake.stubborn.set('com.miranatechnologies.tacendum.listen.fixture-one', Infinity);

    expect(await runTeardown(opts(), recorder().report, fake.io)).toBe(EXIT.ERROR);

    expect(fake.sleeps).toHaveLength(20);
    expect(fake.sleeps.reduce((a, b) => a + b, 0)).toBe(5_000);
    expect(existsSync(plist)).toBe(true);
    expect(authFor('fixture-one')).toHaveLength(0);
    expect(server.deleted).toEqual([SEEDED['fixture-two'].userId]);
  });

  for (const platform of ['darwin', 'linux'] as const) {
    it(`on ${platform === 'darwin' ? 'macOS' : 'Linux'}, a status query the service manager cannot answer does not count as stopped`, async () => {
      const name =
        platform === 'darwin'
          ? 'com.miranatechnologies.tacendum.listen.fixture-one.plist'
          : 'tacendum-listen-fixture-one.service';
      const unit = installUnits(platform, [name])[0] as string;
      const fake = fakeIo({ platform });
      const answer = fake.io.exec;
      fake.io.exec = (file, args) => {
        if (args.includes('print') || args.includes('is-active')) {
          fake.execs.push([file, ...args]);
          throw new Error('Failed to connect to the user service manager');
        }
        return answer(file, args);
      };
      const rec = recorder();

      expect(await runTeardown(opts(), rec.report, fake.io)).toBe(EXIT.ERROR);

      expect(existsSync(unit)).toBe(true);
      expect(fake.sleeps.reduce((a, b) => a + b, 0)).toBe(5_000);
      expect(authFor('fixture-one')).toHaveLength(0);
      expect(server.deleted).toEqual([SEEDED['fixture-two'].userId]);
      expect(rec.all()).toContain('still running after it was asked to stop');
    });
  }
});

describe('a file with a Tacendum service name that an install did not write', () => {
  const cases = [
    {
      platform: 'darwin' as const,
      dir: () => H.launchAgents(),
      name: 'com.miranatechnologies.tacendum.listen.fixture-one.plist',
      text: '<plist><dict><key>Label</key><string>com.example.mine</string></dict></plist>\n',
    },
    {
      platform: 'linux' as const,
      dir: () => H.systemd(),
      name: 'tacendum-listen-fixture-one.service',
      text: '[Unit]\nDescription=my own wrapper\n\n[Service]\nExecStart=/usr/bin/true\n',
    },
  ];
  for (const c of cases) {
    it(`on ${c.platform === 'darwin' ? 'macOS' : 'Linux'}: it gets no service command, stays as it is, is listed, holds nothing back, and the run exits 0`, async () => {
      const path = join(c.dir(), c.name);
      put(path, c.text);
      const before = readFileSync(path);
      const fake = fakeIo({ platform: c.platform });
      const rec = recorder(true);

      expect(await runTeardown(opts(), rec.report, fake.io)).toBe(EXIT.OK);

      expect(fake.execs).toEqual([]);
      expect(readFileSync(path).equals(before)).toBe(true);
      const result = rec.records[1] as { units: { path: string; action: string; note?: string }[] };
      expect(result.units).toEqual([
        expect.objectContaining({
          path,
          action: 'left',
          note: 'a file with a Tacendum service name that an install did not write',
        }),
      ]);
      expect(server.deleted).toEqual([SEEDED['fixture-one'].userId, SEEDED['fixture-two'].userId]);
    });
  }
});

describe('only a proven absence is absence', () => {
  /** Run with `dir` unreadable, putting its mode back before anything else
   * looks at it. */
  async function withLocked<T>(dir: string, mode: number, fn: () => Promise<T>): Promise<T> {
    chmodSync(dir, mode);
    try {
      return await fn();
    } finally {
      chmodSync(dir, 0o700);
    }
  }

  it('a Claude Code settings directory teardown cannot search changes nothing at all: no service stops, no account is deleted', async () => {
    installHosts();
    const plists = installUnits('darwin');
    const settings = readFileSync(H.claude(), 'utf8');
    const fake = fakeIo();
    const rec = recorder();

    const code = await withLocked(dirname(H.claude()), 0o000, () => runTeardown(opts(), rec.report, fake.io));

    expect(code).toBe(EXIT.ERROR);
    expect(readFileSync(H.claude(), 'utf8')).toBe(settings);
    expect(readFileSync(H.cursor(), 'utf8')).toBe(fixture('cursor-hooks.installed.json'));
    expect(fake.execs).toEqual([]);
    for (const plist of plists) expect(existsSync(plist)).toBe(true);
    expect(requests()).toEqual([]);
    expect(server.deleted).toEqual([]);
  });

  it('a link at the Claude Code settings path whose target teardown cannot reach changes nothing at all', async () => {
    const locked = join(w.root, 'locked');
    put(join(locked, 'settings.json'), fixture('claude-settings.permission.installed.json'));
    mkdirSync(dirname(H.claude()), { recursive: true });
    symlinkSync(join(locked, 'settings.json'), H.claude());
    const plists = installUnits('darwin');
    const fake = fakeIo();

    const code = await withLocked(locked, 0o000, () => runTeardown(opts(), recorder().report, fake.io));

    expect(code).toBe(EXIT.ERROR);
    expect(readFileSync(join(locked, 'settings.json'), 'utf8')).toBe(
      fixture('claude-settings.permission.installed.json'),
    );
    expect(fake.execs).toEqual([]);
    for (const plist of plists) expect(existsSync(plist)).toBe(true);
    expect(server.deleted).toEqual([]);
  });

  it('a link loop at the Claude Code settings path changes nothing at all', async () => {
    mkdirSync(dirname(H.claude()), { recursive: true });
    const other = join(dirname(H.claude()), 'loop.json');
    symlinkSync(other, H.claude());
    symlinkSync(H.claude(), other);
    const plists = installUnits('darwin');
    const fake = fakeIo();
    const rec = recorder();

    expect(await runTeardown(opts(), rec.report, fake.io)).toBe(EXIT.ERROR);

    expect(fake.execs).toEqual([]);
    for (const plist of plists) expect(existsSync(plist)).toBe(true);
    expect(server.deleted).toEqual([]);
    expect(lstatSync(H.claude()).isSymbolicLink()).toBe(true);
  });

  it('a link that genuinely points nowhere is absence: the run goes ahead', async () => {
    mkdirSync(dirname(H.claude()), { recursive: true });
    symlinkSync(join(w.root, 'no-such-dir', 'settings.json'), H.claude());
    installUnits('darwin');

    expect(await runTeardown(opts(), recorder().report, fakeIo().io)).toBe(EXIT.OK);

    expect(server.deleted).toEqual([SEEDED['fixture-one'].userId, SEEDED['fixture-two'].userId]);
  });

  it('a login-service directory teardown cannot list changes nothing at all', async () => {
    const plists = installUnits('darwin');
    const fake = fakeIo();
    const rec = recorder();

    const code = await withLocked(H.launchAgents(), 0o300, () => runTeardown(opts(), rec.report, fake.io));

    expect(code).toBe(EXIT.ERROR);
    expect(fake.execs).toEqual([]);
    for (const plist of plists) expect(existsSync(plist)).toBe(true);
    expect(requests()).toEqual([]);
    expect(rec.all()).toContain(`${H.launchAgents()} could not be listed`);
  });

  it('an account home teardown cannot list changes nothing at all', async () => {
    installHosts();
    const fake = fakeIo();
    const rec = recorder();

    const code = await withLocked(w.tac, 0o300, () => runTeardown(opts(), rec.report, fake.io));

    expect(code).toBe(EXIT.ERROR);
    expect(readFileSync(H.claude(), 'utf8')).toBe(fixture('claude-settings.permission.installed.json'));
    expect(requests()).toEqual([]);
    expect(rec.all()).toContain(`${w.tac} could not be listed`);
  });

  it('an account whose profile cannot be checked is reported, not skipped as absent', async () => {
    const rec = recorder();

    const code = await withLocked(join(w.tac, 'fixture-two'), 0o600, () =>
      runTeardown(opts(), rec.report, fakeIo().io),
    );

    expect(code).toBe(EXIT.ERROR);
    expect(authFor('fixture-two')).toHaveLength(0);
    expect(rec.all()).toContain("fixture-two: its profile could not be read");
  });
});

describe('the permission settings are checked again after the confirmation', () => {
  it('a permission hook added while the question was open: nothing changes, no service stops, no account is deleted', async () => {
    installHosts();
    put(H.claude(), fixture('claude-settings.pristine.json'));
    const plists = installUnits('darwin');
    const hooked = fixture('claude-settings.permission.installed.json');
    const fake = fakeIo({
      isInteractive: true,
      ask: async () => {
        writeFileSync(H.claude(), hooked);
        return 'yes';
      },
    });
    const rec = recorder(true);

    expect(await runTeardown(opts({ yes: false }), rec.report, fake.io)).toBe(EXIT.ERROR);

    expect(readFileSync(H.claude(), 'utf8')).toBe(hooked);
    expect(readFileSync(H.cursor(), 'utf8')).toBe(fixture('cursor-hooks.installed.json'));
    expect(fake.execs).toEqual([]);
    for (const plist of plists) expect(existsSync(plist)).toBe(true);
    expect(requests()).toEqual([]);
    expect(server.deleted).toEqual([]);
    const result = rec.records[1] as { stopped?: string };
    expect(result.stopped).toContain('changed after the plan was made');
  });

  it('a settings file created while the question was open: nothing changes', async () => {
    installUnits('darwin');
    const fake = fakeIo({
      isInteractive: true,
      ask: async () => {
        put(H.claude(), fixture('claude-settings.permission.installed.json'));
        return 'yes';
      },
    });

    expect(await runTeardown(opts({ yes: false }), recorder().report, fake.io)).toBe(EXIT.ERROR);

    expect(fake.execs).toEqual([]);
    expect(server.deleted).toEqual([]);
  });

  it('a settings link pointed at another file while the question was open: nothing changes', async () => {
    const dotfiles = join(w.root, 'dotfiles');
    put(join(dotfiles, 'plain.json'), fixture('claude-settings.pristine.json'));
    put(join(dotfiles, 'hooked.json'), fixture('claude-settings.permission.installed.json'));
    mkdirSync(dirname(H.claude()), { recursive: true });
    symlinkSync(join(dotfiles, 'plain.json'), H.claude());
    installUnits('darwin');
    const fake = fakeIo({
      isInteractive: true,
      ask: async () => {
        unlinkSync(H.claude());
        symlinkSync(join(dotfiles, 'hooked.json'), H.claude());
        return 'yes';
      },
    });

    expect(await runTeardown(opts({ yes: false }), recorder().report, fake.io)).toBe(EXIT.ERROR);

    expect(fake.execs).toEqual([]);
    expect(server.deleted).toEqual([]);
    expect(readFileSync(join(dotfiles, 'hooked.json'), 'utf8')).toBe(
      fixture('claude-settings.permission.installed.json'),
    );
  });

  it('a permission hook added after teardown edited the file and before any account is deleted holds every account back', async () => {
    installHosts();
    installUnits('darwin');
    const fake = fakeIo();
    // The first service command runs after the host files are edited.
    fake.onExec = () => {
      writeFileSync(H.claude(), fixture('claude-settings.permission.installed.json'));
    };
    const rec = recorder();

    expect(await runTeardown(opts(), rec.report, fake.io)).toBe(EXIT.ERROR);

    expect(requests()).toEqual([]);
    expect(server.deleted).toEqual([]);
    expect(rec.all()).toContain('changed while teardown ran');
  });
});

describe('only what an install wrote is removed; what a person owns survives', () => {
  const plistName = 'com.miranatechnologies.tacendum.listen.fixture-one.plist';
  const unitName = 'tacendum-listen-fixture-one.service';

  it('an MCP entry named tacendum that runs another program survives byte for byte in both JSON files, and holds nothing back', async () => {
    const desktop = JSON.stringify(
      { mcpServers: { tacendum: { command: '/usr/local/bin/other-server', args: ['serve'] } } },
      null,
      2,
    );
    const project = JSON.stringify({
      mcpServers: { tacendum: { command: NODE, args: ['/opt/other/main.js', 'mcp', '--account', 'fixture-one'] } },
    });
    put(H.desktop(), desktop);
    put(H.project(), project);
    const rec = recorder();

    expect(await runTeardown(opts(), rec.report, fakeIo().io)).toBe(EXIT.OK);

    expect(readFileSync(H.desktop(), 'utf8')).toBe(desktop);
    expect(readFileSync(H.project(), 'utf8')).toBe(project);
    expect(backupsOf(H.desktop())).toEqual([]);
    expect(backupsOf(H.project())).toEqual([]);
    expect(server.deleted).toEqual([SEEDED['fixture-one'].userId, SEEDED['fixture-two'].userId]);
  });

  it('an MCP entry with the installer’s command and arguments and a field someone added is left, and its account is held back', async () => {
    const desktop = JSON.stringify({
      mcpServers: {
        tacendum: { command: NODE, args: [ENTRY, 'mcp', '--account', 'fixture-one'], env: { NOTE: 'mine' } },
      },
    });
    put(H.desktop(), desktop);
    const rec = recorder();

    expect(await runTeardown(opts(), rec.report, fakeIo().io)).toBe(EXIT.ERROR);

    expect(readFileSync(H.desktop(), 'utf8')).toBe(desktop);
    expect(authFor('fixture-one')).toHaveLength(0);
    expect(server.deleted).toEqual([SEEDED['fixture-two'].userId]);
    expect(rec.all()).toContain('changed after it was installed');
  });

  it('a hook someone changed after it was installed is left in place, and its account is held back', async () => {
    const settings = JSON.parse(fixture('claude-settings.pristine.json')) as Record<string, unknown>;
    const edited = {
      ...settings,
      hooks: {
        Stop: [
          {
            hooks: [
              { type: 'command', command: `${NODE} ${ENTRY} notify --hook claude --account fixture-one`, async: true, timeout: 30 },
            ],
          },
        ],
      },
    };
    const text = JSON.stringify(edited, null, 2);
    put(H.claude(), text);
    const rec = recorder();

    expect(await runTeardown(opts(), rec.report, fakeIo().io)).toBe(EXIT.ERROR);

    expect(readFileSync(H.claude(), 'utf8')).toBe(text);
    expect(authFor('fixture-one')).toHaveLength(0);
    expect(server.deleted).toEqual([SEEDED['fixture-two'].userId]);
  });

  for (const platform of ['darwin', 'linux'] as const) {
    it(`on ${platform === 'darwin' ? 'macOS' : 'Linux'}, a service pointed at another executable is not stopped or removed, and its account is held back`, async () => {
      const name = platform === 'darwin' ? plistName : unitName;
      const [path] = installUnits(platform, [name]) as [string];
      const redirected = readFileSync(path, 'utf8').split(ENTRY).join('/usr/local/bin/other-agent');
      writeFileSync(path, redirected);
      const fake = fakeIo({ platform });
      const rec = recorder(true);

      expect(await runTeardown(opts(), rec.report, fake.io)).toBe(EXIT.ERROR);

      expect(fake.execs).toEqual([]);
      expect(readFileSync(path, 'utf8')).toBe(redirected);
      expect(authFor('fixture-one')).toHaveLength(0);
      expect(server.deleted).toEqual([SEEDED['fixture-two'].userId]);
      const plan = rec.records[0] as { units: { path: string; action: string; note?: string }[] };
      expect(plan.units).toEqual([
        expect.objectContaining({ path, action: 'left', note: expect.stringContaining('runs a different program') }),
      ]);
    });
  }

  it('a skill directory with a file someone added: the skill file goes, the directory and that file stay', async () => {
    put(H.skill(), fixture('skill-crew-chat.installed.md'));
    const mine = join(dirname(H.skill()), 'my-notes.md');
    put(mine, '# mine\n');

    expect(await runTeardown(opts(), recorder().report, fakeIo().io)).toBe(EXIT.OK);

    expect(existsSync(H.skill())).toBe(false);
    expect(readFileSync(mine, 'utf8')).toBe('# mine\n');
  });

  it('a skill file someone edited is left as it is, and the plan says so', async () => {
    const edited = `${fixture('skill-crew-chat.installed.md')}\n## My own rules\n\nCite the ticket.\n`;
    put(H.skill(), edited);
    const rec = recorder();

    expect(await runTeardown(opts(), rec.report, fakeIo().io)).toBe(EXIT.OK);

    expect(readFileSync(H.skill(), 'utf8')).toBe(edited);
    expect(rec.all()).toContain('the skill file has the line an install wrote');
  });

  it('a wrapped notifier: the previous notifier comes back with its environment, exactly', async () => {
    const plan = {
      v: 1,
      account: 'fixture-one',
      previous: [{ argv: ['/usr/local/bin/notifier', '--from', 'codex'], env: { NOTIFIER_CHANNEL: 'fixture' } }],
    };
    const encoded = Buffer.from(JSON.stringify(plan), 'utf8').toString('base64url');
    put(
      H.codex(),
      `model = "fixture-model"\nnotify = ${JSON.stringify([NODE, ENTRY, 'codex-notify-dispatch', '--plan-v1', encoded])} # tacendum: E2EE notify-on-finish (tacendum setup codex)\n\n[profiles.fixture]\nmodel = "x"\n`,
    );

    expect(await runTeardown(opts(), recorder().report, fakeIo().io)).toBe(EXIT.OK);

    expect(readFileSync(H.codex(), 'utf8')).toBe(
      'model = "fixture-model"\n' +
        'notify = ["/usr/bin/env", "NOTIFIER_CHANNEL=fixture", "/usr/local/bin/notifier", "--from", "codex"]\n' +
        '\n[profiles.fixture]\nmodel = "x"\n',
    );
  });

  it('a service file swapped while the question was open is not stopped or removed', async () => {
    const [path] = installUnits('darwin', [plistName]) as [string];
    const swapped = readFileSync(path, 'utf8').replace('<string>--plain</string>', '<string>--plain</string>\n');
    const fake = fakeIo({
      isInteractive: true,
      ask: async () => {
        unlinkSync(path);
        writeFileSync(path, swapped);
        return 'yes';
      },
    });
    const rec = recorder();

    expect(await runTeardown(opts({ yes: false }), rec.report, fake.io)).toBe(EXIT.ERROR);

    expect(fake.execs).toEqual([]);
    expect(readFileSync(path, 'utf8')).toBe(swapped);
    expect(authFor('fixture-one')).toHaveLength(0);
    expect(rec.all()).toContain('changed while teardown ran');
  });

  it('a service file swapped while teardown waited for it to stop is not removed', async () => {
    const [path] = installUnits('darwin', [plistName]) as [string];
    const fake = fakeIo();
    fake.stubborn.set(label(plistName), 1);
    const swapped = '<plist><dict><key>Label</key><string>com.example.mine</string></dict></plist>\n';
    const sleep = fake.io.sleep;
    fake.io.sleep = async (ms) => {
      unlinkSync(path);
      writeFileSync(path, swapped);
      await sleep(ms);
    };
    const rec = recorder();

    expect(await runTeardown(opts(), rec.report, fake.io)).toBe(EXIT.ERROR);

    expect(fake.execs[0]).toEqual(['/bin/launchctl', 'bootout', `gui/501/${label(plistName)}`]);
    expect(readFileSync(path, 'utf8')).toBe(swapped);
    expect(authFor('fixture-one')).toHaveLength(0);
    expect(rec.all()).toContain('changed while teardown ran');
  });
});

describe('--purge-local', () => {
  it('removes the local files and keychain items of the accounts the server retired, and nothing else', async () => {
    put(join(w.tac, 'state', 'fixture-one', 'messages.jsonl'), '{}\n');
    put(join(w.tac, 'state', 'fixture-human', 'messages.jsonl'), '{}\n');
    (server.accounts.get(SEEDED['fixture-two'].userId) as FakeAccount).remove = {
      status: 429,
      code: 'rate_limited',
      retryAfter: '5',
    };

    expect(await runTeardown(opts({ purgeLocal: true }), recorder().report, fakeIo().io)).toBe(
      EXIT.RATELIMIT,
    );

    expect(existsSync(join(w.tac, 'fixture-one'))).toBe(false);
    expect(existsSync(join(w.tac, 'state', 'fixture-one'))).toBe(false);
    expect(seams.deletedCredentials).toEqual(['fixture-one']);
    // Rate-limited: not retired, so kept. Ordinary: never purged.
    expect(existsSync(join(w.tac, 'fixture-two', 'profile.json'))).toBe(true);
    expect(existsSync(join(w.tac, 'fixture-human', 'profile.json'))).toBe(true);
    expect(existsSync(join(w.tac, 'state', 'fixture-human', 'messages.jsonl'))).toBe(true);
  });

  it('an account directory that is a symbolic link is not acted on: not signed in, not deleted, not purged', async () => {
    const elsewhere = join(w.root, 'elsewhere', 'fixture-two');
    mkdirSync(dirname(elsewhere), { recursive: true });
    cpSync(join(w.tac, 'fixture-two'), elsewhere, { recursive: true });
    rmSync(join(w.tac, 'fixture-two'), { recursive: true });
    symlinkSync(elsewhere, join(w.tac, 'fixture-two'));
    const rec = recorder(true);

    expect(await runTeardown(opts({ purgeLocal: true }), rec.report, fakeIo().io)).toBe(EXIT.ERROR);

    expect(authFor('fixture-two')).toHaveLength(0);
    expect(server.deleted).toEqual([SEEDED['fixture-one'].userId]);
    expect(lstatSync(join(w.tac, 'fixture-two')).isSymbolicLink()).toBe(true);
    expect(existsSync(join(elsewhere, 'profile.json'))).toBe(true);
    expect(existsSync(join(elsewhere, 'identity.json'))).toBe(true);
    expect(seams.deletedCredentials).not.toContain('fixture-two');
    const result = rec.records[1] as {
      accounts: { name: string; status: string }[];
      purge: { name: string; status: string }[];
    };
    expect(result.accounts.find((a) => a.name === 'fixture-two')?.status).toBe('linked');
    expect(result.purge.find((p) => p.name === 'fixture-two')).toBeUndefined();
    expect(result.purge.find((p) => p.name === 'fixture-one')?.status).toBe('removed');
  });
});

describe('local removal stays inside this home, and an interrupted one can be finished', () => {
  const id = SEEDED['fixture-one'].userId;
  const accountDir = (): string => join(w.tac, 'fixture-one');
  const stateOf = (): string => join(w.tac, 'state', 'fixture-one');

  beforeEach(() => {
    rmSync(w.root, { recursive: true, force: true });
    w = makeWorld(['fixture-one', 'fixture-human']);
    put(join(stateOf(), 'messages.jsonl'), '{}\n');
    put(join(w.tac, 'state', 'fixture-human', 'messages.jsonl'), '{}\n');
  });

  /** A first run that deletes fixture-one on the server and removes nothing
   * local; the next run is the one under test. */
  async function retireFirst(): Promise<void> {
    expect(await runTeardown(opts(), recorder().report, fakeIo().io)).toBe(EXIT.OK);
    expect(server.deleted).toEqual([id]);
    events = [];
    seams.deletedCredentials = [];
  }

  it('started as root for its own home with another user’s TACENDUM_HOME: exits 9 before anything is read, written, run or sent', async () => {
    installHosts();
    const before = everything();
    const fake = fakeIo({ uid: 0, home: w.home, realHome: w.home });
    const rec = recorder();

    const err = await runTeardown(opts({ purgeLocal: true }), rec.report, fake.io).then(
      () => null,
      (e: unknown) => e,
    );

    expect((err as InstanceType<typeof CliError>).exitCode).toBe(EXIT.USAGE);
    expect((err as Error).message).toBe(ROOT_REFUSAL);
    expect(rec.records).toEqual([]);
    expect(everything()).toEqual(before);
    expect(requests()).toEqual([]);
  });

  it('a link where the shared state directory should be: nothing is removed through it, and the account keeps its key', async () => {
    await retireFirst();
    const outside = join(w.root, 'outside');
    put(join(outside, 'fixture-one', 'sentinel.txt'), 'not teardown’s\n');
    rmSync(join(w.tac, 'state'), { recursive: true });
    symlinkSync(outside, join(w.tac, 'state'));
    const rec = recorder(true);

    expect(await runTeardown(opts({ purgeLocal: true }), rec.report, fakeIo().io)).toBe(EXIT.ERROR);

    expect(readFileSync(join(outside, 'fixture-one', 'sentinel.txt'), 'utf8')).toBe('not teardown’s\n');
    expect(existsSync(join(accountDir(), 'identity.json'))).toBe(true);
    expect(existsSync(join(accountDir(), 'profile.json'))).toBe(true);
    expect(seams.deletedCredentials).toEqual([]);
    const result = rec.records[1] as { purge: { name: string; status: string; message: string }[] };
    expect(result.purge[0]).toMatchObject({ name: 'fixture-one', status: 'refused' });
    expect(result.purge[0]?.message).toContain('symbolic link');
  });

  it('an account directory replaced while the question was open is not purged', async () => {
    await retireFirst();
    const moved = join(w.root, 'moved-away');
    const fake = fakeIo({
      isInteractive: true,
      ask: async () => {
        cpSync(accountDir(), moved, { recursive: true });
        rmSync(accountDir(), { recursive: true });
        cpSync(moved, accountDir(), { recursive: true });
        return 'yes';
      },
    });
    const rec = recorder(true);

    expect(await runTeardown(opts({ yes: false, purgeLocal: true }), rec.report, fake.io)).toBe(
      EXIT.ERROR,
    );

    expect(existsSync(join(accountDir(), 'identity.json'))).toBe(true);
    expect(existsSync(join(moved, 'identity.json'))).toBe(true);
    expect(existsSync(join(stateOf(), 'messages.jsonl'))).toBe(true);
    expect(seams.deletedCredentials).toEqual([]);
    const result = rec.records[1] as { purge: { status: string; message: string }[] };
    expect(result.purge[0]?.status).toBe('refused');
    expect(result.purge[0]?.message).toContain('changed while teardown ran');
  });

  it('a profile replaced while the question was open: the retired account is not purged', async () => {
    await retireFirst();
    const path = join(accountDir(), 'profile.json');
    const fake = fakeIo({
      isInteractive: true,
      ask: async () => {
        const profile = JSON.parse(readFileSync(path, 'utf8')) as Record<string, unknown>;
        writeFileSync(path, JSON.stringify({ ...profile, userId: '01HXAAAAAAAAAAAAAAAAAAAAA8' }), { mode: 0o600 });
        return 'yes';
      },
    });

    expect(
      await runTeardown(opts({ yes: false, purgeLocal: true }), recorder().report, fake.io),
    ).toBe(EXIT.ERROR);

    expect(existsSync(join(accountDir(), 'identity.json'))).toBe(true);
    expect(existsSync(join(stateOf(), 'messages.jsonl'))).toBe(true);
    expect(seams.deletedCredentials).toEqual([]);
  });

  for (const reserved of ['State', 'LOCKS', 'locks']) {
    it(`an account whose directory is named ${reserved} is listed for the person to handle, never retired, and its directory never removed`, async () => {
      // Not created by copying: on a filesystem that ignores case, "State"
      // is the shared state directory itself.
      const dir = join(w.tac, reserved);
      mkdirSync(dir, { recursive: true });
      for (const file of ['profile.json', 'identity.json']) {
        writeFileSync(join(dir, file), readFileSync(join(w.tac, 'fixture-one', file)), { mode: 0o600 });
      }
      const rec = recorder(true);

      expect(await runTeardown(opts({ purgeLocal: true }), rec.report, fakeIo().io)).toBe(EXIT.ERROR);

      expect(existsSync(join(dir, 'identity.json'))).toBe(true);
      expect(existsSync(join(w.tac, 'state', 'fixture-human', 'messages.jsonl'))).toBe(true);
      const result = rec.records[1] as {
        accounts: { name: string; status: string; message: string }[];
        purge: { name: string }[];
      };
      const listed = result.accounts.find((a) => a.name.toLowerCase() === reserved.toLowerCase());
      expect(listed?.status).toBe('reserved');
      expect(listed?.message).toContain('never the directory itself');
      expect(result.purge.map((p) => p.name.toLowerCase())).not.toContain(reserved.toLowerCase());
    });
  }

  it('a removal interrupted part way keeps the record and the profile, and the next run finishes it without asking the server', async () => {
    await retireFirst();
    const stuck = join(stateOf(), 'rooms');
    put(join(stuck, 'room.json'), '{}\n');
    chmodSync(stuck, 0o500);
    let first: number;
    try {
      first = await runTeardown(opts({ purgeLocal: true }), recorder().report, fakeIo().io);
    } finally {
      chmodSync(stuck, 0o700);
    }

    expect(first).toBe(EXIT.ERROR);
    expect(existsSync(join(accountDir(), 'profile.json'))).toBe(true);
    expect(existsSync(join(accountDir(), 'teardown.json'))).toBe(true);
    expect(existsSync(join(accountDir(), 'identity.json'))).toBe(true);

    events = [];
    const rec = recorder();
    expect(await runTeardown(opts({ purgeLocal: true }), rec.report, fakeIo().io)).toBe(EXIT.OK);

    expect(requests()).toEqual([]);
    expect(existsSync(accountDir())).toBe(false);
    expect(existsSync(stateOf())).toBe(false);
    expect(seams.deletedCredentials).toContain('fixture-one');
    expect(existsSync(join(w.tac, 'fixture-human', 'profile.json'))).toBe(true);
    expect(existsSync(join(w.tac, 'state', 'fixture-human', 'messages.jsonl'))).toBe(true);
  });

  it('a directory left holding only the record of a removal under way is still found, and the next run finishes it', async () => {
    await retireFirst();
    // As a removal interrupted after the profile went would leave it.
    for (const entry of readdirSync(accountDir())) {
      if (entry !== 'teardown.json') rmSync(join(accountDir(), entry), { recursive: true });
    }
    const doc = JSON.parse(readFileSync(join(accountDir(), 'teardown.json'), 'utf8')) as Record<string, unknown>;
    writeFileSync(join(accountDir(), 'teardown.json'), JSON.stringify({ ...doc, purgeStarted: true }), { mode: 0o600 });

    const plan = recorder(true);
    expect(await runTeardown(opts({ dryRun: true }), plan.report, fakeIo().io)).toBe(EXIT.OK);
    const steps = (plan.records[0] as { nextSteps: string[] }).nextSteps.join('\n');
    expect(steps).toContain('--purge-local');

    expect(await runTeardown(opts({ purgeLocal: true }), recorder().report, fakeIo().io)).toBe(EXIT.OK);
    expect(existsSync(accountDir())).toBe(false);
    expect(existsSync(stateOf())).toBe(false);
  });
});

describe('the result says what happened to the keychain item', () => {
  // A stand-in `secret-tool` on PATH, keeping items as files: the real one,
  // and the person's real keyring, are never reached.
  const SECRET_TOOL = `#!/bin/bash
PATH=/usr/bin:/bin
state="$FAKE_KEYRING"
mode="$FAKE_KEYRING_MODE"
cmd="$1"; shift
acct=""; prev=""
for a in "$@"; do
  if [ "$prev" = "account" ]; then acct="$a"; fi
  prev="$a"
done
f="$state/lin-$acct"
case "$cmd" in
  store) cat > "$f"; exit 0 ;;
  lookup)
    if [ "$mode" = "locked" ]; then echo "secret-tool: Cannot autolaunch D-Bus without X11" >&2; exit 1; fi
    if [ -f "$f" ]; then cat "$f"; exit 0; fi
    exit 1 ;;
  clear)
    if [ "$mode" = "locked" ]; then echo "secret-tool: Cannot autolaunch D-Bus without X11" >&2; exit 1; fi
    rm -f "$f"; exit 0 ;;
esac
exit 2
`;
  const id = SEEDED['fixture-one'].userId;
  let keyring: string;
  let savedPath: string | undefined;

  beforeEach(() => {
    rmSync(w.root, { recursive: true, force: true });
    w = makeWorld(['fixture-one']);
    const bin = join(w.root, 'bin');
    keyring = join(w.root, 'keyring');
    mkdirSync(bin);
    mkdirSync(keyring);
    writeFileSync(join(bin, 'secret-tool'), SECRET_TOOL, { mode: 0o755 });
    savedPath = process.env.PATH;
    process.env.PATH = `${bin}:${savedPath ?? ''}`;
    process.env.FAKE_KEYRING = keyring;
    process.env.FAKE_KEYRING_MODE = '';
    process.env.TACENDUM_CREDENTIAL_STORE = 'linux-libsecret';
  });

  afterEach(() => {
    process.env.PATH = savedPath;
    process.env.TACENDUM_CREDENTIAL_STORE = 'file';
    delete process.env.FAKE_KEYRING;
    delete process.env.FAKE_KEYRING_MODE;
  });

  const items = (): string[] => readdirSync(keyring).filter((f) => f.startsWith('lin-'));
  const purge = async (): Promise<{ code: number; rec: Recorder }> => {
    const rec = recorder(true);
    const code = await runTeardown(opts({ purgeLocal: true }), rec.report, fakeIo().io);
    return { code, rec };
  };
  const purgeLine = (rec: Recorder): { status: string; message: string } =>
    (rec.records[1] as { purge: { status: string; message: string }[] }).purge[0] as {
      status: string;
      message: string;
    };

  it('an item in the keychain: removed, and said', async () => {
    expect(migrateCredential('fixture-one').action).toBe('migrated');
    expect(items()).toHaveLength(1);

    const { code, rec } = await purge();

    expect(code).toBe(EXIT.OK);
    expect(items()).toEqual([]);
    expect(purgeLine(rec)).toMatchObject({ status: 'removed', message: expect.stringContaining('keychain item removed') });
  });

  it('an account kept only in its file: no keychain item is claimed', async () => {
    process.env.TACENDUM_CREDENTIAL_STORE = 'file';
    expect(migrateCredential('fixture-one').action).toBe('file-preferred');
    process.env.TACENDUM_CREDENTIAL_STORE = 'linux-libsecret';

    const { code, rec } = await purge();

    expect(code).toBe(EXIT.OK);
    expect(purgeLine(rec).message).toContain('no keychain item');
    expect(purgeLine(rec).message).not.toContain('keychain item removed');
  });

  it('a locked keychain: the account files stay, the result says why and how to finish, and the next run finishes', async () => {
    expect(migrateCredential('fixture-one').action).toBe('migrated');
    process.env.FAKE_KEYRING_MODE = 'locked';

    const first = await purge();

    expect(first.code).toBe(EXIT.ERROR);
    expect(items()).toHaveLength(1);
    expect(existsSync(join(w.tac, 'fixture-one', 'profile.json'))).toBe(true);
    expect(existsSync(join(w.tac, 'fixture-one', 'teardown.json'))).toBe(true);
    expect(existsSync(join(w.tac, 'fixture-one', 'credential-backend.json'))).toBe(true);
    expect(purgeLine(first.rec)).toMatchObject({ status: 'refused' });
    expect(purgeLine(first.rec).message).toContain('run teardown --purge-local again');
    expect(server.deleted).toEqual([id]);

    process.env.FAKE_KEYRING_MODE = '';
    events = [];
    const second = await purge();

    expect(second.code).toBe(EXIT.OK);
    expect(requests()).toEqual([]);
    expect(items()).toEqual([]);
    expect(existsSync(join(w.tac, 'fixture-one'))).toBe(false);
    expect(purgeLine(second.rec).message).toContain('keychain item removed');
  });

  it('no record of where the item is, and a keychain that cannot be reached: the account files stay', async () => {
    expect(migrateCredential('fixture-one').action).toBe('migrated');
    unlinkSync(join(w.tac, 'fixture-one', 'credential-backend.json'));
    process.env.FAKE_KEYRING_MODE = 'locked';

    const { code, rec } = await purge();

    expect(code).toBe(EXIT.ERROR);
    expect(items()).toHaveLength(1);
    expect(existsSync(join(w.tac, 'fixture-one', 'profile.json'))).toBe(true);
    expect(purgeLine(rec).message).toContain('TACENDUM_CREDENTIAL_STORE=file');
  });

  it('an item under the shared name that another home may own is left and named for inspection; this home’s item goes', async () => {
    expect(migrateCredential('fixture-one').action).toBe('migrated');
    const shared = join(keyring, 'lin-fixture-one');
    writeFileSync(shared, Buffer.from('another home’s credential', 'utf8').toString('hex'));

    const { code, rec } = await purge();

    expect(code).toBe(EXIT.ERROR);
    expect(readFileSync(shared, 'utf8')).toBe(Buffer.from('another home’s credential', 'utf8').toString('hex'));
    expect(items()).toEqual(['lin-fixture-one']);
    expect(existsSync(join(w.tac, 'fixture-one'))).toBe(false);
    expect(purgeLine(rec).message).toContain('inspect it by hand');
    expect(purgeLine(rec).message).toContain('account "fixture-one"');
  });
});

describe('what is never printed', () => {
  function plantCanaries(): void {
    installHosts();
    const desktop = JSON.parse(fixture('claude-desktop-config.installed.json')) as {
      mcpServers: Record<string, Record<string, unknown>>;
    };
    (desktop.mcpServers['fixture-tools'] as Record<string, unknown>).env = {
      CANARY_SETTING: 'teardowncanarygamma',
    };
    put(H.desktop(), JSON.stringify(desktop, null, 2));
    const previous = {
      v: 1,
      account: 'fixture-one',
      previous: [
        {
          argv: ['/usr/local/bin/notifier', 'teardowncanarydelta'],
          env: { teardowncanaryname: 'teardowncanaryvalue' },
        },
      ],
    };
    const encoded = Buffer.from(JSON.stringify(previous), 'utf8').toString('base64url');
    put(
      H.codex(),
      `model = "fixture-model"\nnotify = ${JSON.stringify([NODE, ENTRY, 'codex-notify-dispatch', '--plan-v1', encoded])}\n`,
    );
    const settings = JSON.parse(fixture('claude-settings.permission.installed.json')) as {
      hooks: { Stop: { hooks: { command: string }[] }[] };
    };
    (settings.hooks.Stop[0] as { hooks: { command: string }[] }).hooks[0] = {
      command: '/usr/local/bin/notifier --channel teardowncanaryepsilon',
    };
    put(H.claude(), JSON.stringify(settings, null, 2));
  }

  for (const json of [false, true]) {
    it(`foreign configuration values never reach the ${json ? 'JSON records' : 'printed report'}; the restored setting count does`, async () => {
      plantCanaries();
      const written: string[] = [];
      const out = vi.spyOn(process.stdout, 'write').mockImplementation((chunk) => {
        written.push(String(chunk));
        return true;
      });
      const err = vi.spyOn(process.stderr, 'write').mockImplementation((chunk) => {
        written.push(String(chunk));
        return true;
      });
      const rec = recorder(json);
      let code: number;
      try {
        code = await runTeardown(opts(), rec.report, fakeIo().io);
      } finally {
        out.mockRestore();
        err.mockRestore();
      }
      expect(code).toBe(EXIT.OK);
      const everythingPrinted = `${rec.all()}\n${written.join('')}`;
      for (const canary of [
        'teardowncanarygamma',
        'teardowncanarydelta',
        'teardowncanaryname',
        'teardowncanaryvalue',
        'teardowncanaryepsilon',
      ]) {
        expect(everythingPrinted).not.toContain(canary);
      }
      // The previous notifier is back, and the report counts its settings.
      expect(readFileSync(H.codex(), 'utf8')).toContain('teardowncanaryname=teardowncanaryvalue');
      if (json) {
        const result = rec.records[1] as { hosts: { path: string; restoredEnvCount?: number }[] };
        expect(result.hosts.find((h) => h.path === H.codex())?.restoredEnvCount).toBe(1);
      } else {
        expect(everythingPrinted).toContain(
          'restored the previous Codex notifier with 1 environment settings',
        );
      }
    });
  }
});

describe('found and reported, never changed', () => {
  it('reports an older backup that still holds Tacendum entries and leaves it as it is', async () => {
    installHosts();
    const stale = `${H.claude()}.bak`;
    put(stale, fixture('claude-settings.permission.installed.json'));
    const staleBefore = readFileSync(stale);
    const rec = recorder(true);

    expect(await runTeardown(opts(), rec.report, fakeIo().io)).toBe(EXIT.OK);

    expect(readFileSync(stale).equals(staleBefore)).toBe(true);
    expect((rec.records[0] as { staleBackups: string[] }).staleBackups).toEqual([stale]);
  });

  it('reports an installed mcpServers.tacendum in ~/.claude.json at the top level and under a project, without editing it; another program under that name is not reported', async () => {
    const project = join(w.root, 'project-a');
    const other = join(w.root, 'project-b');
    mkdirSync(project);
    mkdirSync(other);
    const ours = { type: 'stdio', command: NODE, args: [ENTRY, 'mcp', '--account', 'fixture-one'], env: {} };
    const claudeJson = JSON.stringify({
      mcpServers: { tacendum: ours },
      projects: {
        [project]: { mcpServers: { tacendum: ours } },
        [other]: { mcpServers: { tacendum: { command: 'tacendum', args: ['mcp'] } } },
      },
    });
    put(H.claudeJson(), claudeJson);
    const rec = recorder(true);

    expect(await runTeardown(opts(), rec.report, fakeIo().io)).toBe(EXIT.OK);

    expect(readFileSync(H.claudeJson(), 'utf8')).toBe(claudeJson);
    expect((rec.records[0] as { reportOnly: unknown[] }).reportOnly).toEqual([
      { path: H.claudeJson(), where: 'top-level' },
      { path: H.claudeJson(), where: project },
    ]);
    const steps = (rec.records[1] as { nextSteps: string[] }).nextSteps.join('\n');
    expect(steps).toContain("the mcpServers entry \"tacendum\" that runs the Tacendum CLI's mcp command");
    expect(steps).toContain("An entry under that name that runs any other program is not Tacendum's: leave it.");
  });

  it('an unparseable ~/.claude.json is reported as skipped and holds nothing back', async () => {
    put(H.claudeJson(), '{ not json');
    const rec = recorder();

    expect(await runTeardown(opts(), rec.report, fakeIo().io)).toBe(EXIT.OK);

    expect(rec.all()).toContain('.claude.json could not be read; it was not checked');
    expect(server.deleted).toHaveLength(2);
  });
});

describe('project directories', () => {
  it('checks the .mcp.json of the working directory, of each directory given as a path, and of each project Claude Code lists', async () => {
    const sub = join(w.cwd, 'sub');
    const listed = join(w.root, 'listed-project');
    for (const dir of [w.cwd, sub, listed])
      put(join(dir, '.mcp.json'), fixture('project-mcp.installed.json'));
    put(H.claudeJson(), JSON.stringify({ projects: { [listed]: {} } }));

    expect(
      await runTeardown(opts({ projectDirs: ['./sub'] }), recorder().report, fakeIo().io),
    ).toBe(EXIT.OK);

    for (const dir of [w.cwd, sub, listed])
      expect(existsSync(join(dir, '.mcp.json')), dir).toBe(false);
  });
});

describe('the checks just before each write', () => {
  it('a plan that would change a byte outside its own edits is not written, and its accounts are held back', async () => {
    installHosts();
    const cursorBefore = readFileSync(H.cursor(), 'utf8');
    seams.corruptCursorPlan = true;
    const rec = recorder(true);

    expect(await runTeardown(opts(), rec.report, fakeIo().io)).toBe(EXIT.ERROR);

    expect(readFileSync(H.cursor(), 'utf8')).toBe(cursorBefore);
    expect(backupsOf(H.cursor())).toEqual([]);
    expect(readFileSync(H.gemini(), 'utf8')).toBe(fixture('gemini-settings.pristine.json'));
    expect(authFor('fixture-one')).toHaveLength(0);
    expect(server.deleted).toEqual([SEEDED['fixture-two'].userId]);
    const result = rec.records[1] as { hosts: { path: string; refusal?: string }[] };
    expect(result.hosts.find((h) => h.path === H.cursor())?.refusal).toContain(
      "teardown's own check",
    );
  });

  for (const change of ['bytes', 'mode'] as const) {
    it(`a file whose ${change} changed while the question was open is not written, and the rest are`, async () => {
      installHosts();
      let changed = '';
      const fake = fakeIo({
        isInteractive: true,
        ask: async () => {
          if (change === 'bytes')
            writeFileSync(H.gemini(), `${readFileSync(H.gemini(), 'utf8')}\n`);
          else chmodSync(H.gemini(), 0o600);
          changed = readFileSync(H.gemini(), 'utf8');
          return 'yes';
        },
      });
      const rec = recorder();

      expect(await runTeardown(opts({ yes: false }), rec.report, fake.io)).toBe(EXIT.ERROR);

      expect(readFileSync(H.gemini(), 'utf8')).toBe(changed);
      expect(backupsOf(H.gemini())).toEqual([]);
      expect(rec.all()).toContain(
        `${H.gemini()} changed while teardown ran; nothing written; run teardown again`,
      );
      expect(readFileSync(H.cursor(), 'utf8')).toBe(fixture('cursor-hooks.pristine.json'));
      expect(authFor('fixture-one')).toHaveLength(0);
      expect(server.deleted).toEqual([SEEDED['fixture-two'].userId]);
    });
  }
});

describe('backups', () => {
  it('never overwrite an existing file: the edit is refused and the file and its accounts are left', async () => {
    installHosts();
    // The fake clock stands still until teardown sleeps, so this is the
    // exact name the backup of the Gemini settings would take.
    const taken = `${H.gemini()}.tacendum-teardown-2026-01-02T03-04-05-678Z.bak`;
    put(taken, 'an older file the operator keeps');
    const geminiBefore = readFileSync(H.gemini(), 'utf8');
    const rec = recorder();

    expect(await runTeardown(opts(), rec.report, fakeIo().io)).toBe(EXIT.ERROR);

    expect(readFileSync(taken, 'utf8')).toBe('an older file the operator keeps');
    expect(readFileSync(H.gemini(), 'utf8')).toBe(geminiBefore);
    expect(rec.all()).toContain(`a file named ${taken} already exists; nothing written`);
    expect(authFor('fixture-one')).toHaveLength(0);
    expect(server.deleted).toEqual([SEEDED['fixture-two'].userId]);
  });
});

describe('arguments', () => {
  const cases: { name: string; over: Partial<Options> }[] = [
    { name: 'an account name', over: { projectDirs: ['fixture-one'] } },
    {
      name: 'a bare word with --dry-run',
      over: { dryRun: true, projectDirs: ['teardowncanarybeta'] },
    },
    { name: 'a directory that does not exist', over: { projectDirs: ['./missing-dir'] } },
    { name: 'a file', over: { projectDirs: ['/etc/hosts'] } },
  ];
  for (const c of cases) {
    it(`${c.name} is refused with the fixed text before anything is read, written, run or sent`, async () => {
      installHosts();
      installUnits('darwin');
      const before = everything();
      const fake = fakeIo();
      const rec = recorder();

      const err = await runTeardown(opts(c.over), rec.report, fake.io).then(
        () => null,
        (e: unknown) => e,
      );

      expect(err).toBeInstanceOf(CliError);
      expect((err as InstanceType<typeof CliError>).exitCode).toBe(EXIT.USAGE);
      expect((err as Error).message).toBe(ARGUMENT_REFUSAL);
      expect(rec.records).toEqual([]);
      expect(rec.human).toEqual([]);
      expect(everything()).toEqual(before);
      expect(fake.execs).toEqual([]);
      expect(requests()).toEqual([]);
    });
  }

  it('accepts . and an absolute directory', async () => {
    expect(
      await runTeardown(opts({ projectDirs: ['.', w.root] }), recorder().report, fakeIo().io),
    ).toBe(EXIT.OK);
  });
});

describe('confirmation', () => {
  it('without --yes and without a terminal: prints the plan, then exits 9 having changed nothing', async () => {
    installHosts();
    installUnits('darwin');
    const before = everything();
    const fake = fakeIo();
    const rec = recorder();

    await expect(runTeardown(opts({ yes: false }), rec.report, fake.io)).rejects.toMatchObject({
      exitCode: EXIT.USAGE,
      message: NEEDS_YES,
    });

    expect(rec.human).toHaveLength(1);
    expect(rec.human[0]?.split('\n')[0]).toBe(QUIT_NOTICE);
    expect(fake.asked).toEqual([]);
    expect(everything()).toEqual(before);
    expect(fake.execs).toEqual([]);
    expect(requests()).toEqual([]);
  });

  it('on a terminal, any answer but yes exits 9 having changed nothing', async () => {
    installHosts();
    const before = everything();
    const fake = fakeIo({ isInteractive: true });

    await expect(
      runTeardown(opts({ yes: false }), recorder().report, fake.io),
    ).rejects.toMatchObject({
      exitCode: EXIT.USAGE,
      message: NOT_CONFIRMED,
    });

    expect(fake.asked).toEqual([CONFIRM_QUESTION]);
    expect(everything()).toEqual(before);
    expect(requests()).toEqual([]);
  });

  it('on a terminal, the answer yes proceeds', async () => {
    installHosts();
    const fake = fakeIo({ isInteractive: true, ask: async () => ' yes \n' });

    expect(await runTeardown(opts({ yes: false }), recorder().report, fake.io)).toBe(EXIT.OK);

    expect(hostsMatch(expectedHosts())).toBe(true);
    expect(server.deleted).toHaveLength(2);
  });

  it('another teardown holding the lock: exits 1 having changed nothing', async () => {
    installHosts();
    const before = everything();
    mkdirSync(join(w.tac, 'locks'), { recursive: true });

    const outcome = await tryFileLockAsync(join(w.tac, 'locks', 'teardown.lock'), async () => {
      const lockedBefore = everything();
      const err = await runTeardown(opts(), recorder().report, fakeIo().io).then(
        () => null,
        (e: unknown) => e,
      );
      return {
        err,
        unchanged: JSON.stringify([...everything()]) === JSON.stringify([...lockedBefore]),
      };
    });

    expect(outcome.held).toBe(true);
    const value = (outcome as { value: { err: unknown; unchanged: boolean } }).value;
    expect(value.err).toBeInstanceOf(CliError);
    expect((value.err as InstanceType<typeof CliError>).exitCode).toBe(EXIT.ERROR);
    expect((value.err as Error).message).toContain('another teardown is running');
    expect(value.unchanged).toBe(true);
    expect(requests()).toEqual([]);
    expect(
      hostsMatch(
        new Map(
          [...expectedHosts().keys()].map((k) => [
            k,
            before.has(k) ? readFileSync(k, 'utf8') : null,
          ]),
        ),
      ),
    ).toBe(true);
  });
});

describe('the hand-installed Codex notifier script', () => {
  it('is deleted when it is that script byte for byte and no Codex notifier runs it', async () => {
    const script = join(w.home, '.codex', 'hooks', 'tacendum-notify.py');
    put(script, readFileSync(join(FIXTURES, 'codex-legacy-dispatcher.py'), 'utf8'));
    put(H.codex(), fixture('codex-config.legacy.installed.toml'));

    expect(await runTeardown(opts(), recorder().report, fakeIo().io)).toBe(EXIT.OK);

    expect(existsSync(script)).toBe(false);
    expect(readFileSync(H.codex(), 'utf8')).toContain(
      'notify = ["/usr/bin/env", "NOTIFIER_CHANNEL=fixture"',
    );
  });

  it('while a Codex notifier still runs it, nothing changes and no account is deleted', async () => {
    installHosts();
    const script = join(w.home, '.codex', 'hooks', 'tacendum-notify.py');
    put(script, readFileSync(join(FIXTURES, 'codex-legacy-dispatcher.py'), 'utf8'));
    put(H.codex(), fixture('codex-config.legacy.pristine.toml'));
    const before = everything();
    const rec = recorder();

    expect(await runTeardown(opts(), rec.report, fakeIo().io)).toBe(EXIT.ERROR);

    expect(everything()).toEqual(before);
    expect(requests()).toEqual([]);
    // The printed plan gives the remedy.
    expect(rec.all()).toContain(
      `${H.codex()} still runs the hand-installed Tacendum notifier script, so teardown changed ` +
        'nothing. Replace its notify line with your previous notifier (a copy of config.toml ' +
        'made before Tacendum was installed holds it), or delete that line, then run teardown ' +
        'again',
    );
  });

  it('a different file at that path is left', async () => {
    const script = join(w.home, '.codex', 'hooks', 'tacendum-notify.py');
    put(script, '#!/usr/bin/env python3\nprint("someone else")\n');

    expect(await runTeardown(opts(), recorder().report, fakeIo().io)).toBe(EXIT.OK);

    expect(existsSync(script)).toBe(true);
  });
});
