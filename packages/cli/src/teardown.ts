import { execFileSync } from 'node:child_process';
import {
  closeSync,
  constants,
  existsSync,
  fstatSync,
  fsyncSync,
  lstatSync,
  openSync,
  readdirSync,
  readFileSync,
  readlinkSync,
  realpathSync,
  rmdirSync,
  rmSync,
  statSync,
  type Stats,
  unlinkSync,
  writeFileSync,
} from 'node:fs';
import { homedir, userInfo } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { createInterface } from 'node:readline';
import { apiDeleteAccount } from './api.js';
import { flagBool, type ParsedArgs } from './args.js';
import { writeFileAtomic } from './atomic-write.js';
import { bytesToB64 } from './bytes.js';
import { API_BASE, tacendumHome } from './config.js';
import { CliError, EXIT, type ExitCode } from './exit.js';
import { type CredentialRemoval, deleteCredential } from './keychain.js';
import { tryFileLockAsync } from './lock.js';
import type { Reporter } from './output.js';
import { isUserId, readProfile } from './profile.js';
import { sanitizeServerField } from './render.js';
import { AuthSession } from './session.js';
import { FileStores } from './stores.js';
import {
  ACCOUNT_NAME_RE,
  checkPlan,
  hostPaths,
  isLegacyDispatcher,
  parseUnitName,
  planClaudeSettings,
  planCodexConfig,
  planCursorHooks,
  planGeminiSettings,
  planMcpServersJson,
  planSkillFile,
  planVoiceMarkdown,
  projectMcpJsonPath,
  readConfigForEdit,
  replan,
  reportClaudeJson,
  unitOwnership,
  unitTacendumHome,
  type HostFormat,
  type HostPlan,
  type OwnedEntry,
} from './teardown-hosts.js';

/**
 * `tacendum teardown`: retire this machine's Tacendum agent install.
 *
 * WHAT IT DOES, IN THIS ORDER, AND WHY THE ORDER IS FIXED.
 *  0. Checks its arguments. It takes no account name; an extra argument must
 *     be an existing directory written as a path. Anything else stops the
 *     command before it reads, writes, runs or sends anything.
 *  1. Reads everything and prints the plan, starting with the notice to quit
 *     the host applications. `--dry-run` stops here, having changed nothing.
 *  2. Asks for confirmation on a terminal, or takes `--yes`. Without either,
 *     nothing changes.
 *  3. Unwires the host applications: removes exactly the entries an install
 *     wrote (the permission hook first, because it denies every request once
 *     its account is gone), each file it edits backed up beside itself; files
 *     an install created whole are deleted.
 *  4. Stops and removes the login services an install wrote, an ordinary
 *     account's too (the account is kept), and only when HOME is the login
 *     user's own home. Started as root, for any home, it stops before
 *     reading anything.
 *  5. Deletes, with its own key, each integration account of this
 *     TACENDUM_HOME — only after a fresh sign-in in which the server itself
 *     reports the account as an integration, and only after recording on
 *     disk that it is about to. Ordinary accounts are never sent to the
 *     server. A deletion whose answer is lost is reported as unconfirmed and
 *     sent again by the next run.
 *  6. With `--purge-local` only: removes the local files and keychain items
 *     of the accounts whose receipt for this server, this account and this
 *     machine's key is marked deleted (see the receipts below). A server's
 *     "no such account", with no deletion recorded here first, counts for
 *     nothing.
 *
 * Host entries and services are machine-wide (they do not record which
 * TACENDUM_HOME their account lives in), so every Tacendum entry and service
 * is removed whichever account it names. Server deletion is home-scoped: only
 * the profiles under this TACENDUM_HOME, because only their keys are here.
 *
 * AN ACCOUNT IS HELD BACK — not deleted, not purged, and its services left
 * running — when anything that names it could not be removed: an entry in a
 * file teardown could not edit, or a service it could not stop. Its services
 * stay up because a permission hook that is still wired waits for an answer
 * that only a running service can deliver. Some states hold back every
 * account and stop the run before it changes anything: a Claude Code
 * settings file teardown cannot read, or one holding a permission hook in a
 * form it does not recognize, and a Codex notifier that still runs the
 * hand-installed notifier script.
 *
 * Running it again is safe: it acts only on what is still there, and a run
 * that finds nothing to do changes nothing and exits 0.
 */

// ---------------------------------------------------------------------------
// Fixed text
// ---------------------------------------------------------------------------

/** The only answer to an argument that is not a project directory written as
 * a path. It never repeats the argument. */
export const ARGUMENT_REFUSAL =
  'teardown takes no account name: it retires every agent install in this home. ' +
  'Extra arguments are project directories, written as paths.';

/** The first line of every plan. */
export const QUIT_NOTICE =
  'Quit Claude Code, Claude desktop, Codex, Cursor and Gemini before continuing. ' +
  'A session that loaded these hooks keeps running them, and a permission hook denies ' +
  'every request once its account is gone.';

export const CONFIRM_QUESTION = 'Retire this agent install as listed above? Type yes to continue: ';
export const NOT_CONFIRMED = 'not confirmed — nothing changed';
export const NEEDS_YES =
  'teardown changes host files and deletes server accounts; run it again with --yes to ' +
  'confirm — nothing changed';

/** Run as root, teardown would act on whatever homes HOME and TACENDUM_HOME
 * name — with `sudo`, usually another user's — leaving root-owned backups,
 * records and profiles there, and removing what root may reach but the user
 * could not. It never runs as root. */
export const ROOT_REFUSAL =
  'teardown does not run as root; run it again as the user whose agent install this is, ' +
  'without sudo — nothing changed';

const HOME_GUARD_NOTE = "HOME is not the login user's home — not stopped";
const NO_PROFILE_NOTE =
  'no profile in this home — if it lives under another TACENDUM_HOME, run teardown there';
const ORDINARY_UNIT_NOTE = 'service removed; account kept';
const FOREIGN_UNIT_NOTE = 'a file with a Tacendum service name that an install did not write';
const MODIFIED_UNIT_NOTE =
  'a service file for this account that runs a different program than an install wrote; it ' +
  'was left as it is — check it, and remove it by hand if it is an old Tacendum service';
const UNIT_CHANGED_NOTE = 'its file changed while teardown ran; not stopped';
const UNIT_CHANGED_AFTER_STOP_NOTE = 'stopped, but its file changed while teardown ran; left';
const LOCK_HELD = 'another teardown is running; nothing changed';

/** What a service left running does once its program is gone. */
const LEFT_RUNNING_STEP =
  'A service left running keeps its old command line: once the Tacendum CLI it runs is ' +
  "rebuilt to this version, an agent's service fails and is restarted every 60 s until " +
  'teardown can finish.';

/** The server this run signs in to: its whole API base — scheme, host, port
 * and path — in one spelling. A record of a deletion names the server it was
 * meant for, and only a record for exactly this server is believed: another
 * path on the same host is another server. */
const API_SERVER = ((): string => {
  try {
    const url = new URL(API_BASE);
    return `${url.origin}${url.pathname.replace(/\/+$/, '')}`;
  } catch {
    return API_BASE;
  }
})();

/** Said for an account this server cannot confirm was retired. */
const SERVER_CANNOT_CONFIRM = 'This server could not confirm retirement';

/** Said, exactly, for a deletion that was sent and not confirmed. */
const UNCONFIRMED_DELETION =
  'Retirement could not be confirmed. Local account files were kept. Retry on the same server.';

/** A service teardown will not stop because HOME is not the login user's
 * home, with the way to finish by hand. */
function homeGuardNote(platform: string, label: string, path: string): string {
  const stop =
    platform === 'darwin'
      ? `launchctl bootout gui/$(id -u)/${label}`
      : `systemctl --user disable --now ${label}`;
  return (
    `${HOME_GUARD_NOTE}. Run teardown as the user whose home this is, or stop it by hand as ` +
    `that user: ${stop}, then delete ${shown(path)} and run teardown again`
  );
}

/** Whether HOME is the login user's own home. An unknown login home (no
 * password-database entry) is never taken to be HOME. */
function isLoginHome(io: TeardownIo): boolean {
  return io.realHome !== '' && io.home === io.realHome;
}

/** How long a stopped service may take to go away, and how often it is
 * asked. */
const UNIT_STOP_WAIT_MS = 5_000;
const UNIT_POLL_MS = 250;

/** The most an attribution read through a symbolic link will read. */
const LINKED_READ_MAX_BYTES = 16 * 1024 * 1024;
/** `~/.claude.json` keeps conversation history and can be large; it is only
 * read, never edited. */
const CLAUDE_JSON_MAX_BYTES = 256 * 1024 * 1024;

const LAUNCHCTL = '/bin/launchctl';
const SYSTEMCTL = 'systemctl';

// ---------------------------------------------------------------------------
// The surface
// ---------------------------------------------------------------------------

/**
 * Everything teardown touches outside its own files, in one object.
 *
 * `runTeardown` takes it whole or not at all: called without one it builds
 * the production object; called with one it uses exactly that object, and a
 * missing or mistyped field throws before anything is read. There is no merge
 * over production defaults, so a test that forgets a field fails instead of
 * reaching the real service manager.
 */
export interface TeardownIo {
  /** The home whose host files and services are retired. */
  home: string;
  /** The login user's home from the password database, which ignores $HOME;
   * empty when the user has no entry there, and then it matches no HOME. */
  realHome: string;
  platform: string;
  uid: number;
  /** Where the command was run: its `.mcp.json` is checked, and relative
   * arguments are read from here. */
  cwd: string;
  /** Runs one service-manager command: stdout on success, a throw on a
   * non-zero exit. */
  exec(file: string, args: readonly string[]): string;
  now(): number;
  sleep(ms: number): Promise<void>;
  /** Whether a person can be asked to confirm. */
  isInteractive: boolean;
  ask(question: string): Promise<string>;
}

const IO_FIELDS: Readonly<Record<keyof TeardownIo, string>> = {
  home: 'string',
  realHome: 'string',
  platform: 'string',
  uid: 'number',
  cwd: 'string',
  exec: 'function',
  now: 'function',
  sleep: 'function',
  isInteractive: 'boolean',
  ask: 'function',
};

export interface TeardownOptions {
  dryRun: boolean;
  yes: boolean;
  purgeLocal: boolean;
  /** The command's extra arguments exactly as given. They are checked before
   * anything else happens. */
  projectDirs: readonly string[];
}

/** The parts of the reporter teardown prints through. */
export type TeardownReport = Pick<Reporter, 'json' | 'emit' | 'note'>;

/** A service-manager command that was refused before it ran. */
export class ServiceGuardError extends CliError {
  constructor(message: string) {
    super(EXIT.ERROR, message);
    this.name = 'ServiceGuardError';
  }
}

/**
 * The check the production launcher makes before it runs anything, every
 * time it is called.
 *
 * (1) HOME must be the login user's own home, and that home must be known.
 * Every test and every scratch run sets HOME to a temporary directory, so no
 * path through teardown can reach the real service manager from one of them.
 * This check is what stops it: launchctl is called by its absolute path, so a
 * PATH shim would not catch it (systemctl is found through PATH).
 * (2) The command must be one teardown issues, addressed to a Tacendum
 * service: `launchctl bootout|print gui/<uid>/<tacendum label>`, or
 * `systemctl --user disable --now|is-active|reset-failed <tacendum unit>` or
 * `systemctl --user daemon-reload`.
 */
export function checkServiceCommand(
  file: string,
  args: readonly string[],
  currentHome: string,
  loginHome: string | null,
): void {
  if (loginHome === null || loginHome === '' || currentHome !== loginHome) {
    throw new ServiceGuardError(
      "refusing to run a service manager: HOME is not the login user's home",
    );
  }
  if (!isTacendumServiceCommand(file, args)) {
    throw new ServiceGuardError(
      'refusing to run a service-manager command teardown does not issue',
    );
  }
}

function isTacendumServiceCommand(file: string, args: readonly string[]): boolean {
  if (file === LAUNCHCTL) {
    if (args.length !== 2 || (args[0] !== 'bootout' && args[0] !== 'print')) return false;
    const target = /^gui\/\d+\/([^/]+)$/.exec(args[1] ?? '');
    return target !== null && parseUnitName('darwin', `${target[1] as string}.plist`) !== null;
  }
  if (file === SYSTEMCTL) {
    if (args[0] !== '--user') return false;
    const rest = args.slice(1);
    if (rest.length === 1 && rest[0] === 'daemon-reload') return true;
    const unit = rest[rest.length - 1] ?? '';
    const verb = rest.slice(0, -1).join(' ');
    return (
      (verb === 'disable --now' || verb === 'is-active' || verb === 'reset-failed') &&
      parseUnitName('linux', unit) !== null
    );
  }
  return false;
}

function askOnTerminal(question: string): Promise<string> {
  return new Promise((resolveAnswer) => {
    const rl = createInterface({ input: process.stdin, output: process.stderr, terminal: true });
    let answered = false;
    rl.on('close', () => {
      if (!answered) resolveAnswer('');
    });
    rl.question(question, (answer) => {
      answered = true;
      rl.close();
      resolveAnswer(answer);
    });
  });
}

/** The login user's home from the password database, or null when this user
 * has no entry there (some containers run under a uid with none). */
function passwdHome(): string | null {
  try {
    return userInfo().homedir;
  } catch {
    return null;
  }
}

/** The io a real run uses. */
export function productionIo(): TeardownIo {
  return {
    home: homedir(),
    realHome: passwdHome() ?? '',
    platform: process.platform,
    uid: process.getuid?.() ?? -1,
    cwd: process.cwd(),
    exec: (file, args) => {
      // Asked again on every call, whatever this object was built with.
      checkServiceCommand(file, args, homedir(), passwdHome());
      return execFileSync(file, [...args], {
        encoding: 'utf8',
        stdio: ['ignore', 'pipe', 'pipe'],
      });
    },
    now: () => Date.now(),
    sleep: (ms) => new Promise((done) => setTimeout(done, ms)),
    isInteractive: process.stdin.isTTY === true,
    ask: askOnTerminal,
  };
}

function completeIo(io: unknown): TeardownIo {
  if (typeof io !== 'object' || io === null) {
    throw new TypeError('teardown needs a complete io object');
  }
  for (const [field, type] of Object.entries(IO_FIELDS)) {
    if (typeof (io as Record<string, unknown>)[field] !== type) {
      throw new TypeError(`teardown io is missing ${field}`);
    }
  }
  return io as TeardownIo;
}

/** `tacendum teardown`, from parsed arguments. */
export async function cmdTeardown(args: ParsedArgs, report: TeardownReport): Promise<ExitCode> {
  return runTeardown(
    {
      dryRun: flagBool(args, '--dry-run'),
      yes: flagBool(args, '--yes'),
      purgeLocal: flagBool(args, '--purge-local'),
      projectDirs: args.positionals,
    },
    report,
  );
}

// ---------------------------------------------------------------------------
// The argument check
// ---------------------------------------------------------------------------

/**
 * Every extra argument must be written as a path — `/…`, `./…`, `../…`, `.`
 * or `..` — and name an existing directory. A bare word is refused, because
 * the word an operator is most likely to type there is an account name, and
 * reading it as "a project directory that does not exist" would go on to
 * retire every account in the home.
 */
function checkedProjectDirs(args: readonly string[], cwd: string): string[] {
  const dirs: string[] = [];
  for (const arg of args) {
    const writtenAsPath =
      arg === '.' ||
      arg === '..' ||
      arg.startsWith('/') ||
      arg.startsWith('./') ||
      arg.startsWith('../');
    let isDirectory = false;
    if (writtenAsPath) {
      try {
        isDirectory = statSync(resolve(cwd, arg)).isDirectory();
      } catch {
        isDirectory = false;
      }
    }
    if (!isDirectory) throw new CliError(EXIT.USAGE, ARGUMENT_REFUSAL);
    dirs.push(resolve(cwd, arg));
  }
  return dirs;
}

// ---------------------------------------------------------------------------
// The plan
// ---------------------------------------------------------------------------

type HostStatus = 'none' | 'planned' | 'refused' | 'changed' | 'deleted' | 'skipped';

interface HostItem {
  path: string;
  format: HostFormat;
  /** A file an install wrote whole: deleted without a backup. */
  ownedFile: boolean;
  planner: (text: string) => HostPlan;
  /** The bytes and mode the plan was made from; null when there is no file
   * or it could not be read for editing. */
  input: string | null;
  mode: number;
  /** The plan, when the file was read for editing and planning succeeded. */
  plan: HostPlan | null;
  /** Why teardown will not edit this file (fixed sentence). */
  refusal: string | null;
  /** Owned entries known to be in the file, edited or not. */
  entries: OwnedEntry[];
  /** Accounts named by an entry left in place (changed after it was
   * installed, or only looking like one): each is held back. */
  held: string[];
  /** The file holds back every account and stops the run. */
  blocksAll: boolean;
  notes: string[];
  status: HostStatus;
  /** Where the backup will go (the plan) and where it went (the result). */
  plannedBackup: string | null;
  backup: string | null;
}

interface LegacyScript {
  path: string;
  action: 'none' | 'delete' | 'left';
  note: string | null;
  status: 'none' | 'planned' | 'left' | 'deleted' | 'refused';
}

type AccountKind = 'integration' | 'ordinary' | 'no-profile' | 'unreadable';

interface UnitItem {
  path: string;
  label: string;
  account: string;
  accountKind: AccountKind;
  /** The TACENDUM_HOME the unit sets, when its account has no profile here. */
  unitHome: string | null;
  action: 'stop-and-remove' | 'left';
  note: string | null;
  /** `foreign`: the file has a Tacendum service name but an install did not
   * write it. It is listed, never stopped or deleted, and holds nothing back.
   * `modified`: it declares itself the service but runs something else; it
   * is never stopped or deleted, and its account is held back. */
  status: 'planned' | 'left' | 'removed' | 'failed' | 'skipped' | 'foreign' | 'modified';
  /** The file as the plan read it — its bytes and its identity — checked
   * again before the service is stopped and before the file is removed. */
  seen: UnitFile | null;
}

/** A unit file read through one descriptor: its text and which file it is. */
interface UnitFile {
  text: string;
  dev: number;
  ino: number;
}

interface AccountItem {
  name: string;
  kind: 'integration' | 'ordinary' | 'unreadable' | 'linked' | 'reserved';
  /** The profile's user id, when it is one (shown and recorded). */
  userId: string | null;
  /** This machine's public identity key for the account when the plan was
   * made (base64), or null when it could not be read. */
  key: string | null;
  /** This run or an earlier one counted this account as deleted on this
   * server for this key. Its local key and files are removed only when its
   * receipt on disk says so too. */
  retired: boolean;
  status: string;
  message: string;
}

interface PurgeItem {
  name: string;
  paths: string[];
  /** The account directory and its state directory, under the home's real
   * path; and which directory the account directory was when the plan was
   * made (null when it was not a plain directory). */
  dir: string;
  stateDir: string;
  identity: { dev: number; ino: number } | null;
  status: 'planned' | 'removed' | 'refused' | 'skipped';
  message: string;
}

interface Plan {
  tacHome: string;
  /** The home's real path when the plan was made: local removal happens
   * under it, and only while the home still resolves to it. */
  canonTac: string;
  hosts: HostItem[];
  legacy: LegacyScript;
  units: UnitItem[];
  accounts: AccountItem[];
  purge: PurgeItem[];
  reportOnly: { path: string; where: string }[];
  reportOnlySkipped: string | null;
  staleBackups: string[];
  /** Accounts held back, with the first reason. */
  blocked: Map<string, string>;
  /** Why the run changes nothing at all, when it does not. */
  halt: string | null;
  /** Accounts named by an entry or a service that have no profile here. */
  elsewhere: Map<string, string | null>;
  /** The Claude Code settings file — the one that can hold the permission
   * hook — and its fingerprint when the plan was made. */
  permissionSettings: string;
  permissionFingerprint: string;
}

function backupStamp(now: number): string {
  return new Date(now).toISOString().replace(/:/g, '-').replace('.', '-');
}

function backupPathFor(path: string, now: number): string {
  return `${path}.tacendum-teardown-${backupStamp(now)}.bak`;
}

/** Read a file through a symbolic link, only to learn which accounts its
 * entries name. Never used to edit. */
function readThroughLink(path: string): string | null {
  try {
    const target = statSync(path);
    if (!target.isFile() || target.size > LINKED_READ_MAX_BYTES) return null;
    return readFileSync(path, 'utf8');
  } catch {
    return null;
  }
}

function isSymlink(path: string): boolean {
  try {
    return lstatSync(path).isSymbolicLink();
  } catch {
    return false;
  }
}

/** What a symbolic link points at. `dangling` only when the system says the
 * target does not exist; any other failure — a loop, a directory teardown
 * cannot search — is `unreadable`, because the file may be there for the
 * program that reads it. */
function linkTarget(path: string): 'present' | 'dangling' | 'unreadable' {
  try {
    statSync(path);
    return 'present';
  } catch (err) {
    return (err as NodeJS.ErrnoException).code === 'ENOENT' ? 'dangling' : 'unreadable';
  }
}

/** An OS error code fit to print: the code's own shape, or a fixed word. */
function errnoWord(err: unknown): string {
  const code = (err as NodeJS.ErrnoException | null)?.code;
  return typeof code === 'string' && /^E[A-Z0-9]{1,16}$/.test(code) ? code : 'unreadable';
}

/** A directory teardown must see whole and could not list: nothing it found
 * there could be trusted to be everything, so the run changes nothing. */
class InventoryError extends Error {}

/** The entries of a directory; none when it does not exist; an
 * `InventoryError` for any other failure. */
function listDir(dir: string): string[] {
  try {
    return readdirSync(dir);
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code === 'ENOENT') return [];
    throw new InventoryError(`${dir} could not be listed (${errnoWord(err)})`);
  }
}

/**
 * Everything about the Claude Code settings file that decides whether a
 * permission hook is wired: whether it is there, whether it is a link and
 * what it points at, which file it is, its owner and mode, and its bytes.
 * Taken when the plan is made and compared after the confirmation.
 */
function settingsFingerprint(path: string): string {
  const parts: string[] = [];
  try {
    const st = lstatSync(path);
    parts.push(`${st.dev}:${st.ino}:${st.uid}:${st.mode}`);
    if (st.isSymbolicLink()) {
      parts.push(`link:${readlinkSync(path)}`);
      const target = statSync(path);
      parts.push(`${target.dev}:${target.ino}:${target.uid}:${target.mode}`);
    }
    parts.push(readFileSync(path).toString('base64'));
  } catch (err) {
    parts.push(`error:${errnoWord(err)}`);
  }
  return parts.join('|');
}

function planHost(
  path: string,
  format: HostFormat,
  planner: (text: string) => HostPlan,
  opts: { ownedFile?: boolean; blocksAllWhenUnreadable?: boolean },
): HostItem {
  const item: HostItem = {
    path,
    format,
    ownedFile: opts.ownedFile === true,
    planner,
    input: null,
    mode: 0,
    plan: null,
    refusal: null,
    entries: [],
    held: [],
    blocksAll: false,
    notes: [],
    status: 'none',
    plannedBackup: null,
    backup: null,
  };
  let read: { existing: string | null; mode: number };
  try {
    read = readConfigForEdit(path);
  } catch {
    // Not edited. When it is a link, it is read through the link only to
    // learn whose entries it holds, so exactly those accounts are held back.
    const linked = isSymlink(path);
    const text = linked ? readThroughLink(path) : null;
    const seen = text === null ? null : planner(text);
    item.held = seen?.heldAccounts ?? [];
    // A link with nothing of ours behind it is nothing to refuse: one that
    // provably points nowhere, or at a file with no Tacendum entry in it (a
    // dotfiles checkout, or a file this run edits through its own path). A
    // target teardown cannot reach is not "nowhere".
    if (
      linked &&
      (linkTarget(path) === 'dangling' ||
        (seen !== null &&
          seen.refusal === undefined &&
          seen.blocksAll !== true &&
          seen.entries.length === 0))
    ) {
      item.notes = seen?.notes ?? [];
      return item;
    }
    item.refusal = linked
      ? `${path} is a symbolic link; teardown edits only plain files, so nothing in it was ` +
        'changed. Remove its Tacendum entries by hand, or replace the link with the file it ' +
        'points to, then run teardown again'
      : `${path} could not be read for editing; nothing in it was changed`;
    item.entries = seen?.entries ?? [];
    item.blocksAll =
      seen?.blocksAll === true ||
      (opts.blocksAllWhenUnreadable === true && (seen === null || seen.refusal !== undefined));
    item.status = 'refused';
    return item;
  }
  if (read.existing === null) return item;
  item.input = read.existing;
  item.mode = read.mode;
  const plan = planner(read.existing);
  item.notes = plan.notes;
  item.entries = plan.entries;
  item.held = plan.heldAccounts ?? [];
  if (plan.refusal !== undefined) {
    item.refusal = plan.refusal;
    item.blocksAll = plan.blocksAll === true;
    item.status = 'refused';
    return item;
  }
  item.plan = plan;
  item.status = plan.change === 'none' ? 'none' : 'planned';
  return item;
}

/** A regular file's text, or null for anything else (absent, a link, a
 * directory, unreadable, too large). */
function readPlainFile(path: string, maxBytes = LINKED_READ_MAX_BYTES): string | null {
  try {
    const st = lstatSync(path);
    if (!st.isFile() || st.size > maxBytes) return null;
    return readFileSync(path, 'utf8');
  } catch {
    return null;
  }
}

/** A unit file's text and identity, read through one descriptor that refuses
 * a link and never blocks; null for anything that is not a regular file
 * teardown can read. */
function readUnitFile(path: string): UnitFile | null {
  let fd: number;
  try {
    if (!lstatSync(path).isFile()) return null;
    fd = openSync(path, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
  } catch {
    return null;
  }
  try {
    const st = fstatSync(fd);
    if (!st.isFile() || st.size > LINKED_READ_MAX_BYTES) return null;
    return { text: readFileSync(fd, 'utf8'), dev: st.dev, ino: st.ino };
  } catch {
    return null;
  } finally {
    closeSync(fd);
  }
}

/** Whether the unit file at `path` is still the one the plan read: the same
 * file, holding the same bytes. */
function unitFileUnchanged(seen: UnitFile | null, path: string): boolean {
  const now = readUnitFile(path);
  return seen !== null && now !== null && now.dev === seen.dev && now.ino === seen.ino && now.text === seen.text;
}

/** A path's real location, or the path itself when it cannot be resolved. */
function realPathOrSelf(path: string): string {
  try {
    return realpathSync(path);
  } catch {
    return path;
  }
}

/** Which directory is at `path` — when it is a plain directory, not a link. */
function plainDirIdentity(path: string): { dev: number; ino: number } | null {
  try {
    const st = lstatSync(path);
    return st.isDirectory() && !st.isSymbolicLink() ? { dev: st.dev, ino: st.ino } : null;
  } catch {
    return null;
  }
}

/** Whether nothing is at `path` any more. */
function isGone(path: string): boolean {
  try {
    lstatSync(path);
    return false;
  } catch (err) {
    return (err as NodeJS.ErrnoException).code === 'ENOENT';
  }
}

/** Build-34 installers kept their own backups beside a file (`<file>.bak`,
 * `<file>.bak.<stamp>`). They are never changed; one that still holds
 * Tacendum entries is reported so the operator does not restore it later. */
function staleBackupsOf(item: HostItem): string[] {
  const dir = dirname(item.path);
  const base = item.path.slice(dir.length + 1);
  let names: string[];
  try {
    names = readdirSync(dir);
  } catch {
    return [];
  }
  const found: string[] = [];
  for (const name of names.sort()) {
    if (name !== `${base}.bak` && !name.startsWith(`${base}.bak.`)) continue;
    const text = readPlainFile(join(dir, name));
    if (text === null) continue;
    if (item.planner(text).entries.length > 0) found.push(join(dir, name));
  }
  return found;
}

interface ProfileFact {
  /** `linked`: the account directory is a symbolic link, not acted on.
   * `reserved`: the directory has the name of a directory the home's
   * accounts share. `purging`: only the record of a removal under way is
   * left. */
  kind: 'integration' | 'ordinary' | 'unreadable' | 'linked' | 'reserved' | 'purging';
  userId: string | null;
  /** The public identity key the profile records, for an integration. */
  identityKey?: string;
}

/** The names of the directories every account of a home shares, in any case:
 * on a filesystem that ignores case, `State` is `state`. */
const SHARED_DIR_NAME = /^(?:state|locks)$/i;

/** The accounts under this TACENDUM_HOME: directories holding a
 * `profile.json`, read as facts. A home that cannot be listed throws an
 * `InventoryError`; a profile that cannot even be checked for is an
 * unreadable account, never an absent one. A directory that is a link is
 * looked through only to see whether it holds a profile; one that does is
 * reported and not acted on, wherever the link points. A directory with a
 * shared directory's name is reported for the person to handle. A directory
 * left holding only the record of a removal under way is still an account. */
function listProfiles(tacHome: string): Map<string, ProfileFact> {
  const found = new Map<string, ProfileFact>();
  const unreadable: ProfileFact = { kind: 'unreadable', userId: null };
  for (const name of listDir(tacHome).sort()) {
    if (!ACCOUNT_NAME_RE.test(name)) continue;
    const shared = SHARED_DIR_NAME.test(name);
    let st: Stats;
    try {
      st = lstatSync(join(tacHome, name));
    } catch (err) {
      if ((err as NodeJS.ErrnoException).code !== 'ENOENT' && !shared) found.set(name, unreadable);
      continue;
    }
    if (!st.isDirectory() && !st.isSymbolicLink()) continue;
    let hasProfile = true;
    try {
      lstatSync(join(tacHome, name, 'profile.json'));
    } catch (err) {
      if ((err as NodeJS.ErrnoException).code !== 'ENOENT') {
        if (!shared) found.set(name, unreadable);
        continue;
      }
      hasProfile = false;
    }
    if (!hasProfile) {
      if (shared || !st.isDirectory()) continue;
      const doc = readReceipts(tacHome, name);
      const deleted = doc.receipts.find((r) => r.api === API_SERVER && r.state === 'deleted');
      if (doc.purgeStarted === true && deleted !== undefined) {
        found.set(name, { kind: 'purging', userId: deleted.userId });
      }
      continue;
    }
    if (st.isSymbolicLink()) {
      found.set(name, { kind: 'linked', userId: null });
      continue;
    }
    if (shared) {
      found.set(name, { kind: 'reserved', userId: null });
      continue;
    }
    const read = readProfile(name);
    if (read.kind !== 'ok') {
      found.set(name, { kind: 'unreadable', userId: null });
      continue;
    }
    const userId = isUserId(read.profile.userId) ? read.profile.userId : null;
    found.set(name, {
      kind: read.profile.accountClass === 'integration' ? 'integration' : 'ordinary',
      userId,
      ...(read.profile.identityKey !== '' ? { identityKey: read.profile.identityKey } : {}),
    });
  }
  return found;
}

/**
 * WHAT LETS TEARDOWN REMOVE AN ACCOUNT'S LOCAL KEY. Only a record on this
 * machine that it set out to delete exactly that account on this server,
 * with that key, followed by one of two answers from the server: the
 * deletion succeeded, or a later sign-in with that key was refused because
 * the server no longer accepts that key for that account. A server's "no
 * such account" is never enough on its own:
 * build 34 answers it for an account it never had (another server, another
 * path on the same host), for a key that is not the account's, and for an
 * account still there whose key was revoked — and the CLI raises the same
 * code itself when a server answers for a different account.
 *
 * So each account directory keeps receipts (`teardown.json`), each naming the
 * server (`API_SERVER`), the account and the public key:
 *  - `pending` is written after a fresh sign-in in which the server reported
 *    the account as an integration, and BEFORE the deletion is sent. A
 *    deletion whose answer is lost, or that was never sent, leaves it
 *    pending. The next run sends the deletion again with the sign-in token
 *    the profile holds, when it holds one it can present; without one, or
 *    when the server answers that token with a 401, it signs in afresh with
 *    the account's key. When that sign-in is refused because the server no
 *    longer accepts the key for the account, the account counts as deleted:
 *    the client cannot tell whether its own request or another one removed
 *    the account, or whether its key was revoked instead.
 *  - `deleted` is written on either of the two answers: the deletion
 *    succeeded, or a sign-in after a pending receipt was refused that way.
 *    Only a `deleted` receipt for this server, this account and this
 *    machine's key lets `--purge-local` remove anything.
 * Receipts written by an earlier version of this command (version 1, which
 * named only an origin and was written on a "no such account") are ignored.
 */
const RECEIPT_FILE = 'teardown.json';

interface Receipt {
  api: string;
  userId: string;
  identityKey: string;
  state: 'pending' | 'deleted';
  at: string;
}

interface ReceiptDoc {
  v: 2;
  receipts: Receipt[];
  /** Removing this account's local files has begun. Written after the
   * deleted receipt was checked against this machine's key, and
   * before anything is removed, so a removal interrupted after the key or
   * the profile went can still be finished. */
  purgeStarted?: true;
}

function receiptPath(tacHome: string, name: string): string {
  return join(tacHome, name, RECEIPT_FILE);
}

function isReceipt(value: unknown): value is Receipt {
  if (typeof value !== 'object' || value === null) return false;
  const r = value as Record<string, unknown>;
  return (
    typeof r.api === 'string' &&
    typeof r.userId === 'string' &&
    typeof r.identityKey === 'string' &&
    r.identityKey !== '' &&
    (r.state === 'pending' || r.state === 'deleted') &&
    typeof r.at === 'string'
  );
}

/** The receipts of an account directory; none when there is no readable
 * version-2 record. */
function readReceipts(tacHome: string, name: string): ReceiptDoc {
  const empty: ReceiptDoc = { v: 2, receipts: [] };
  const text = readPlainFile(receiptPath(tacHome, name), 64 * 1024);
  if (text === null) return empty;
  try {
    const doc = JSON.parse(text) as Record<string, unknown>;
    if (doc.v !== 2 || !Array.isArray(doc.receipts)) return empty;
    return {
      v: 2,
      receipts: doc.receipts.filter(isReceipt),
      ...(doc.purgeStarted === true ? { purgeStarted: true as const } : {}),
    };
  } catch {
    return empty;
  }
}

/** This server's receipt for an account, when it names this account. */
function receiptHere(doc: ReceiptDoc, userId: string | null): Receipt | undefined {
  return doc.receipts.find((r) => r.api === API_SERVER && r.userId === userId);
}

/** Write this server's receipt for an account (replacing any earlier one for
 * this server), or remove it with `null`. Throws when it cannot be written. */
function putReceipt(
  tacHome: string,
  name: string,
  userId: string,
  receipt: Omit<Receipt, 'api' | 'userId' | 'at'> | null,
  now: number,
): void {
  const doc = readReceipts(tacHome, name);
  const others = doc.receipts.filter((r) => !(r.api === API_SERVER && r.userId === userId));
  const receipts =
    receipt === null
      ? others
      : [...others, { api: API_SERVER, userId, ...receipt, at: new Date(now).toISOString() }];
  writeReceipts(tacHome, name, { ...doc, receipts });
}

/** Write a receipt document, or remove it when it holds nothing. */
function writeReceipts(tacHome: string, name: string, doc: ReceiptDoc): void {
  const path = receiptPath(tacHome, name);
  if (doc.receipts.length === 0 && doc.purgeStarted !== true) {
    try {
      unlinkSync(path);
    } catch (err) {
      if ((err as NodeJS.ErrnoException).code !== 'ENOENT') throw err;
    }
    return;
  }
  writeFileAtomic(path, `${JSON.stringify(doc)}\n`, { mode: 0o600 });
}

/**
 * The public identity key of the identity this machine holds for an account
 * (base64, as a sign-in presents it), read through the key store; null when
 * it cannot be read. Only during a confirmed run, and only once the
 * account's directory has been checked: opening the store creates any of its
 * directories that are missing. (Making the plan uses the key the profile
 * records instead, which reads nothing secret and writes nothing.)
 */
function storedIdentityKey(name: string): string | null {
  try {
    return bytesToB64(new FileStores(name).identity.getPublicIdentityKey().serialize());
  } catch {
    return null;
  }
}

/** Whether this account's local files may be removed: its receipt for this
 * server is marked deleted for this machine's key — or is marked deleted, and
 * a removal that began after the key was checked was interrupted, perhaps
 * after the key went. */
function purgeAuthority(tacHome: string, name: string, userId: string | null, key: string | null): boolean {
  const doc = readReceipts(tacHome, name);
  const receipt = receiptHere(doc, userId);
  return (
    receipt?.state === 'deleted' &&
    (doc.purgeStarted === true || (key !== null && receipt.identityKey === key))
  );
}

function makePlan(io: TeardownIo, projectDirs: readonly string[], purgeLocal: boolean): Plan {
  const paths = hostPaths(io.home);
  const tacHome = resolve(tacendumHome());
  const blocked = new Map<string, string>();
  const block = (account: string | null, reason: string): void => {
    if (account !== null && !blocked.has(account)) blocked.set(account, reason);
  };

  // `~/.claude.json`, read only: Claude Code's own file. It also lists project
  // directories whose `.mcp.json` may hold an entry.
  const reportOnly: { path: string; where: string }[] = [];
  let reportOnlySkipped: string | null = null;
  let claudeProjects: string[] = [];
  if (existsSync(paths.claudeJson) || isSymlink(paths.claudeJson)) {
    const linked = isSymlink(paths.claudeJson);
    const text = linked
      ? readThroughLink(paths.claudeJson)
      : readPlainFile(paths.claudeJson, CLAUDE_JSON_MAX_BYTES);
    const read = text === null ? null : reportClaudeJson(text);
    if (read === null || !read.readable) {
      reportOnlySkipped = `${paths.claudeJson} could not be read; it was not checked`;
    } else {
      for (const where of read.found) reportOnly.push({ path: paths.claudeJson, where });
      claudeProjects = read.projectDirs;
    }
  }

  const hosts: HostItem[] = [];
  // Taken before the file is read for the plan, so a change after this
  // moment — while the question is open, or while the plan is being made —
  // shows when it is compared after the confirmation.
  const permissionFingerprint = settingsFingerprint(paths.claudeSettings);
  // The permission hook's file first: it is the one whose entry denies.
  hosts.push(
    planHost(
      paths.claudeSettings,
      'claude-settings',
      (t) => planClaudeSettings(t, paths.claudeSettings),
      {
        blocksAllWhenUnreadable: true,
      },
    ),
  );
  hosts.push(
    planHost(
      paths.geminiSettings,
      'gemini-settings',
      (t) => planGeminiSettings(t, paths.geminiSettings),
      {},
    ),
  );
  hosts.push(
    planHost(paths.cursorHooks, 'cursor-hooks', (t) => planCursorHooks(t, paths.cursorHooks), {}),
  );
  const codex = planHost(
    paths.codexConfig,
    'codex-config',
    (t) => planCodexConfig(t, paths.legacyCodexDispatcher, paths.codexConfig),
    {},
  );
  hosts.push(codex);
  hosts.push(
    planHost(
      paths.claudeDesktopConfig,
      'mcp-json',
      (t) => planMcpServersJson(t, paths.claudeDesktopConfig),
      {},
    ),
  );
  const projectSeen = new Set<string>();
  for (const dir of [io.cwd, ...projectDirs, ...claudeProjects]) {
    const file = projectMcpJsonPath(resolve(dir));
    if (projectSeen.has(file)) continue;
    projectSeen.add(file);
    hosts.push(planHost(file, 'mcp-json', (t) => planMcpServersJson(t, file), {}));
  }
  hosts.push(
    planHost(paths.claudeSkill, 'skill-file', (t) => planSkillFile(t), { ownedFile: true }),
  );
  hosts.push(
    planHost(
      paths.codexInstructions,
      'voice-markdown',
      (t) => planVoiceMarkdown(t, paths.codexInstructions),
      {},
    ),
  );
  hosts.push(
    planHost(
      paths.geminiInstructions,
      'voice-markdown',
      (t) => planVoiceMarkdown(t, paths.geminiInstructions),
      {},
    ),
  );

  for (const item of hosts) {
    if (item.status === 'planned' && !item.ownedFile)
      item.plannedBackup = backupPathFor(item.path, io.now());
    if (item.refusal !== null) {
      for (const entry of item.entries)
        block(entry.account, `an entry for it in ${item.path} cannot be removed`);
    }
    for (const account of item.held)
      block(account, `an entry for it in ${item.path} was left in place`);
  }

  // The hand-installed Codex notifier script — deleted only when it is
  // that script byte for byte and no Codex notifier still runs it.
  const legacy: LegacyScript = {
    path: paths.legacyCodexDispatcher,
    action: 'none',
    note: null,
    status: 'none',
  };
  if (existsSync(legacy.path) || isSymlink(legacy.path)) {
    const bytes = readPlainBytes(legacy.path);
    const codexChecked =
      codex.refusal === null && (codex.plan === null || codex.plan.legacyDispatcherWired === false);
    if (bytes === null || !isLegacyDispatcher(bytes)) {
      legacy.action = 'left';
      legacy.note = 'a file at this path that teardown did not write was left';
      legacy.status = 'left';
    } else if (!codexChecked) {
      legacy.action = 'left';
      legacy.note = 'left: the Codex configuration still runs it, or could not be checked';
      legacy.status = 'left';
    } else {
      legacy.action = 'delete';
      legacy.status = 'planned';
    }
  }

  // A home or a service directory teardown could not list may hold an
  // account or a service it would otherwise miss: the run changes nothing.
  const inventoryErrors: string[] = [];
  let profiles = new Map<string, ProfileFact>();
  try {
    profiles = listProfiles(tacHome);
  } catch (err) {
    if (!(err instanceof InventoryError)) throw err;
    inventoryErrors.push(err.message);
  }
  const kindOf = (account: string): AccountKind => {
    const kind = profiles.get(account)?.kind ?? 'no-profile';
    if (kind === 'purging') return 'integration';
    // An account directory teardown does not act on, as far as its
    // services are concerned, is one whose profile it cannot use.
    return kind === 'linked' || kind === 'reserved' ? 'unreadable' : kind;
  };

  // Login services.
  const units: UnitItem[] = [];
  const unitDir =
    io.platform === 'darwin'
      ? paths.launchAgentsDir
      : io.platform === 'linux'
        ? paths.systemdUserDir
        : null;
  let unitNames: string[] = [];
  if (unitDir !== null) {
    try {
      unitNames = listDir(unitDir).sort();
    } catch (err) {
      if (!(err instanceof InventoryError)) throw err;
      inventoryErrors.push(err.message);
    }
  }
  const loginHome = isLoginHome(io);
  for (const name of unitNames) {
    const parsed = parseUnitName(io.platform, name);
    if (parsed === null || unitDir === null) continue;
    const path = join(unitDir, name);
    const seen = readUnitFile(path);
    if (seen === null) {
      units.push({
        path,
        label: parsed.label,
        account: parsed.account,
        accountKind: kindOf(parsed.account),
        unitHome: null,
        action: 'left',
        note: 'not a plain file teardown can read — left',
        status: 'left',
        seen: null,
      });
      block(parsed.account, `its service ${parsed.label} cannot be removed`);
      continue;
    }
    const ownership = unitOwnership(io.platform, seen.text, parsed);
    if (ownership !== 'owned') {
      units.push({
        path,
        label: parsed.label,
        account: parsed.account,
        accountKind: kindOf(parsed.account),
        unitHome: null,
        action: 'left',
        note: ownership === 'foreign' ? FOREIGN_UNIT_NOTE : MODIFIED_UNIT_NOTE,
        status: ownership === 'foreign' ? 'foreign' : 'modified',
        seen: null,
      });
      if (ownership === 'modified') {
        block(parsed.account, `its service file ${path} runs a different program than an install wrote`);
      }
      continue;
    }
    const unit: UnitItem = {
      path,
      label: parsed.label,
      account: parsed.account,
      accountKind: kindOf(parsed.account),
      unitHome: unitTacendumHome(io.platform, seen.text),
      action: loginHome ? 'stop-and-remove' : 'left',
      note: loginHome ? null : homeGuardNote(io.platform, parsed.label, path),
      status: loginHome ? 'planned' : 'left',
      seen,
    };
    if (!loginHome)
      block(parsed.account, `its service ${parsed.label} was not stopped (${HOME_GUARD_NOTE})`);
    units.push(unit);
  }

  // Accounts named by entries or services with no profile here.
  const elsewhere = new Map<string, string | null>();
  for (const item of hosts) {
    for (const entry of item.entries) {
      if (
        entry.account !== null &&
        kindOf(entry.account) === 'no-profile' &&
        !elsewhere.has(entry.account)
      ) {
        elsewhere.set(entry.account, null);
      }
    }
  }
  for (const unit of units) {
    if (unit.accountKind === 'no-profile' && unit.status !== 'foreign' && unit.status !== 'modified') {
      const known = elsewhere.get(unit.account) ?? null;
      elsewhere.set(unit.account, known ?? unit.unitHome);
    }
  }

  const halts = hosts.filter((h) => h.blocksAll);
  const haltReasons = [
    ...(halts.length === 0
      ? []
      : [
          `${halts.map((h) => h.path).join(', ')} must be fixed first, so nothing will change: ` +
            halts.map((h) => h.refusal ?? '').join('; '),
        ]),
    ...inventoryErrors.map(
      (e) => `${e}; teardown cannot tell what is in it, so nothing will change`,
    ),
  ];
  const halt = haltReasons.length === 0 ? null : haltReasons.join('; ');

  // Local removal works under the home's real path, checked again before it
  // begins (`purgeAccount`).
  const canonTac = realPathOrSelf(tacHome);
  const accounts: AccountItem[] = [];
  for (const [name, fact] of profiles) {
    const integration = fact.kind === 'integration' || fact.kind === 'purging';
    const item: AccountItem = {
      name,
      kind: fact.kind === 'purging' ? 'integration' : fact.kind,
      userId: fact.userId,
      key: fact.kind === 'integration' ? (fact.identityKey ?? null) : null,
      retired: false,
      status: 'planned',
      message: '',
    };
    const receipt = integration ? receiptHere(readReceipts(tacHome, name), fact.userId) : undefined;
    const pendingHere =
      receipt?.state === 'pending' && item.key !== null && receipt.identityKey === item.key;
    if (fact.kind === 'unreadable') {
      item.status = 'unreadable';
      item.message =
        "its profile could not be read; skipped — if it is a machine account, its owner's " +
        'phone can disconnect it';
    } else if (fact.kind === 'linked') {
      item.status = 'linked';
      item.message =
        'its directory is a symbolic link, so teardown does not sign in as this account, delete ' +
        'it or remove its local files; entries and login services that name it are removed like ' +
        'any other — run teardown with TACENDUM_HOME set to the home the link points into';
    } else if (fact.kind === 'reserved') {
      item.status = 'reserved';
      item.message =
        `its directory, ${shown(join(tacHome, name))}, is one every account of this home ` +
        "shares, so teardown does not act on it — if it is a machine account, its owner's " +
        "phone can disconnect it; then remove the account's own files from that directory by " +
        'hand, never the directory itself';
    } else if (fact.kind === 'ordinary') {
      item.status = 'kept';
      item.message = 'kept: ordinary account';
    } else if (purgeAuthority(tacHome, name, fact.userId, item.key)) {
      item.retired = true;
      item.status = 'already-retired';
      item.message =
        fact.kind === 'purging'
          ? `already retired: the record this machine keeps for ${API_SERVER} marks the account deleted; removing its local files was interrupted`
          : `already retired: the record this machine keeps for ${API_SERVER} marks the account deleted`;
    } else if (halt !== null) {
      item.status = 'blocked';
      item.message = 'held back: nothing changes until the files above are fixed';
    } else if (blocked.has(name)) {
      item.status = 'blocked';
      item.message = `held back: ${blocked.get(name) as string}`;
    } else if (pendingHere) {
      item.message = `finish the deletion this machine set out to send to ${API_SERVER}: no answer recorded here says it succeeded`;
    } else {
      item.message = 'delete after the server confirms its class';
    }
    accounts.push(item);
  }

  const purge: PurgeItem[] = [];
  if (purgeLocal) {
    for (const account of accounts) {
      if (account.kind !== 'integration' || halt !== null || blocked.has(account.name)) continue;
      if (!account.retired && account.status !== 'planned') continue;
      const dir = join(canonTac, account.name);
      const stateDir = join(canonTac, 'state', account.name);
      purge.push({
        name: account.name,
        paths: [dir, stateDir],
        dir,
        stateDir,
        identity: plainDirIdentity(dir),
        status: 'planned',
        message: account.retired
          ? 'remove its local files and keychain item'
          : 'remove its local files and keychain item if this run marks its receipt for this server deleted',
      });
    }
  }

  const staleBackups: string[] = [];
  for (const item of hosts) {
    if (item.format === 'skill-file') continue;
    staleBackups.push(...staleBackupsOf(item));
  }

  return {
    tacHome,
    canonTac,
    hosts,
    legacy,
    units,
    accounts,
    purge,
    reportOnly,
    reportOnlySkipped,
    staleBackups,
    blocked,
    halt,
    elsewhere,
    permissionSettings: paths.claudeSettings,
    permissionFingerprint,
  };
}

function readPlainBytes(path: string): Buffer | null {
  try {
    const st = lstatSync(path);
    if (!st.isFile() || st.size > LINKED_READ_MAX_BYTES) return null;
    return readFileSync(path);
  } catch {
    return null;
  }
}

/** Whether a confirmed run would change anything. */
function hasWork(plan: Plan): boolean {
  if (plan.halt !== null) return false;
  return (
    plan.hosts.some((h) => h.status === 'planned') ||
    plan.legacy.action === 'delete' ||
    plan.units.some((u) => u.action === 'stop-and-remove' && !plan.blocked.has(u.account)) ||
    plan.accounts.some((a) => a.status === 'planned') ||
    plan.purge.length > 0
  );
}

/** Whether the plan already holds something teardown cannot finish. */
function planHasRefusal(plan: Plan): boolean {
  return (
    plan.halt !== null ||
    plan.hosts.some((h) => h.refusal !== null) ||
    plan.units.some((u) => u.action === 'left' && u.note !== null && u.status !== 'foreign') ||
    plan.accounts.some((a) => ['blocked', 'unreadable', 'linked', 'reserved'].includes(a.status))
  );
}

// ---------------------------------------------------------------------------
// Printing
// ---------------------------------------------------------------------------

/** A path or other text that came from a file, on one line with no control
 * characters. */
function shown(text: string): string {
  return sanitizeServerField(text, 4096);
}

function describeEntry(entry: OwnedEntry): string {
  const who = entry.account === null ? '' : ` (${entry.account})`;
  switch (entry.kind) {
    case 'notify-hook':
      return `notify hook${who}`;
    case 'permission-hook':
      return `permission hook${who}`;
    case 'mcp-server':
      return `MCP server entry${who}`;
    case 'codex-notify':
      return `Codex notifier${who}`;
    case 'codex-mcp-table':
      return `Codex MCP server table${who}`;
    case 'voice-block':
      return 'instruction block';
    case 'skill-file':
      return 'skill file';
  }
}

function idText(userId: string | null): string {
  return userId === null ? '(user id unreadable)' : userId;
}

function restoreText(plan: HostPlan | null, past: boolean): string | null {
  if (plan?.intendedNotifyArgv === undefined) return null;
  const n = plan.restoredEnvCount ?? 0;
  const verb = past ? 'restored' : 'restore';
  return n > 0
    ? `${verb} the previous Codex notifier with ${n} environment settings`
    : `${verb} the previous Codex notifier`;
}

function hostRecord(item: HostItem, record: 'plan' | 'result'): Record<string, unknown> {
  const restored = item.plan?.intendedNotifyArgv !== undefined;
  const backup = record === 'plan' ? item.plannedBackup : item.backup;
  return {
    path: item.path,
    format: item.format,
    change: item.plan?.change ?? 'none',
    entries: item.entries.map((e) => ({ kind: e.kind, account: e.account })),
    status: item.status,
    ...(backup !== null ? { backup } : {}),
    ...(item.refusal !== null ? { refusal: item.refusal } : {}),
    ...(restored ? { restoredEnvCount: item.plan?.restoredEnvCount ?? 0 } : {}),
    ...(item.notes.length > 0 ? { notes: item.notes } : {}),
  };
}

function unitRecord(unit: UnitItem): Record<string, unknown> {
  return {
    path: unit.path,
    label: unit.label,
    account: unit.account,
    accountKind: unit.accountKind,
    action: unit.action,
    status: unit.status,
    ...(unit.note !== null ? { note: unit.note } : {}),
    ...(unit.unitHome !== null && unit.accountKind === 'no-profile'
      ? { tacendumHome: shown(unit.unitHome) }
      : {}),
  };
}

function accountRecord(account: AccountItem): Record<string, unknown> {
  return {
    name: account.name,
    userId: account.userId,
    class: account.kind,
    action:
      account.kind !== 'integration'
        ? 'keep'
        : account.retired
          ? 'none'
          : 'delete-after-class-check',
    status: account.status,
    message: account.message,
  };
}

function nextSteps(plan: Plan, opts: TeardownOptions, ran: boolean): string[] {
  const steps: string[] = [];
  if (plan.halt !== null || planHasRefusal(plan) || (ran && anythingLeft(plan))) {
    steps.push(
      'Fix what is listed above and run teardown again; it acts only on what is still there.',
    );
  }
  for (const [account, home] of plan.elsewhere) {
    steps.push(
      `${account} has ${NO_PROFILE_NOTE}` +
        (home === null ? '.' : ` (its service names ${shown(home)}).`),
    );
  }
  if (plan.reportOnly.length > 0) {
    const where = plan.reportOnly.map((r) =>
      r.where === 'top-level' ? 'top level' : `project ${shown(r.where)}`,
    );
    steps.push(
      `Remove by hand, from ${shown(plan.reportOnly[0]?.path ?? '')}, the mcpServers entry "tacendum" that runs ` +
        `the Tacendum CLI's mcp command (found at: ${where.join(', ')}); teardown never edits that file. ` +
        'An entry under that name that runs any other program is not Tacendum\'s: leave it.',
    );
  }
  if (plan.staleBackups.length > 0) {
    steps.push(
      `These older backups still hold Tacendum entries; do not restore them, and delete them when ` +
        `you no longer need them: ${plan.staleBackups.map(shown).join(', ')}`,
    );
  }
  if (unitsLeftRunning(plan, ran)) steps.push(LEFT_RUNNING_STEP);
  const retiredKept = plan.accounts.some(
    (a) =>
      a.kind === 'integration' &&
      (a.retired || a.status === 'deleted' || a.status === 'already-retired'),
  );
  if (retiredKept && !opts.purgeLocal) {
    steps.push(
      `Run teardown --purge-local to remove the local files and keychain items of the accounts ` +
        `whose receipt for ${API_SERVER} is marked deleted; it keeps the local files and ` +
        'keychain items of every other account.',
    );
  }
  const notConfirmed = plan.accounts.filter((a) => a.status === 'not-confirmed').map((a) => a.name);
  if (notConfirmed.length > 0) {
    steps.push(
      `${notConfirmed.join(', ')}: ${SERVER_CANNOT_CONFIRM}, so their keys and local files were ` +
        'kept. Run teardown against the server these accounts were registered on; with ' +
        '--purge-local it removes their local files only once their receipt for that server ' +
        'is marked deleted. If they were removed ' +
        "another way (from the owner's phone), remove their local files by hand.",
    );
  }
  const unconfirmed = plan.accounts.filter((a) => a.status === 'unconfirmed').map((a) => a.name);
  if (unconfirmed.length > 0) {
    steps.push(
      `${unconfirmed.join(', ')}: run teardown again against ${API_SERVER}. It resends the ` +
        "deletion with the account's saved sign-in token, or signs in afresh with the same key " +
        'and sends it again if the server still has the account; with --purge-local it removes ' +
        'the local files only once the server has answered that a deletion succeeded, or has ' +
        'refused a sign-in with that key for the account.',
    );
  }
  if (ran) {
    steps.push(
      'Nothing teardown changed refers to the old Tacendum CLI any more; if it was installed ' +
        'globally, remove it with: npm rm -g @tacendum/cli',
    );
  }
  return steps;
}

/** Whether a service an install wrote stays loaded: in the plan, one that
 * will not be stopped; after the run, one that was not. */
function unitsLeftRunning(plan: Plan, ran: boolean): boolean {
  return plan.units.some((u) => {
    // A file an install did not write, or no longer runs what it wrote.
    if (u.status === 'foreign' || u.status === 'modified') return false;
    if (ran) return u.status === 'left' || u.status === 'failed' || u.status === 'skipped';
    return u.action === 'left' || plan.halt !== null || plan.blocked.has(u.account);
  });
}

function anythingLeft(plan: Plan): boolean {
  return (
    plan.hosts.some((h) => h.status === 'refused') ||
    plan.units.some((u) => u.status === 'failed' || u.status === 'left') ||
    plan.accounts.some((a) => !['deleted', 'already-retired', 'kept'].includes(a.status)) ||
    plan.purge.some((p) => p.status === 'refused' || p.status === 'skipped') ||
    plan.legacy.status === 'refused'
  );
}

function planText(plan: Plan, opts: TeardownOptions, io: TeardownIo): string {
  const lines: string[] = [QUIT_NOTICE, ''];
  lines.push(
    `teardown plan for ${shown(io.home)} (accounts under ${shown(plan.tacHome)})` +
      (opts.dryRun ? ' — dry run, nothing will change:' : ' — nothing has changed yet:'),
  );
  if (plan.halt !== null) lines.push(`stopped: ${shown(plan.halt)}`);

  const hostLines: string[] = [];
  for (const item of plan.hosts) {
    if (item.status === 'none' && item.notes.length === 0) continue;
    hostLines.push(`  ${shown(item.path)}`);
    if (item.refusal !== null) hostLines.push(`    not changed: ${shown(item.refusal)}`);
    if (item.status === 'planned' && item.plan !== null) {
      const what = item.entries.map(describeEntry).join(', ');
      if (item.ownedFile) hostLines.push(`    delete: a file an install wrote (${what})`);
      else if (item.plan.change === 'delete')
        hostLines.push(`    delete the file: it holds only Tacendum entries (${what})`);
      else hostLines.push(`    remove: ${what}`);
      const restore = restoreText(item.plan, false);
      if (restore !== null) hostLines.push(`    ${restore}`);
      if (item.plannedBackup !== null) hostLines.push(`    backup: ${shown(item.plannedBackup)}`);
    }
    for (const note of item.notes) hostLines.push(`    note: ${note}`);
  }
  if (plan.legacy.action !== 'none') {
    hostLines.push(`  ${shown(plan.legacy.path)}`);
    hostLines.push(
      plan.legacy.action === 'delete'
        ? '    delete: the hand-installed Codex notifier script'
        : `    ${plan.legacy.note ?? 'left'}`,
    );
  }
  lines.push(
    'host files:',
    ...(hostLines.length > 0 ? hostLines : ['  no Tacendum entries found']),
  );

  const unitLines = plan.units.map((unit) => {
    const whose =
      unit.status === 'foreign'
        ? ''
        : unit.accountKind === 'ordinary'
          ? ` — ${ORDINARY_UNIT_NOTE}`
          : unit.accountKind === 'no-profile'
            ? ` — ${NO_PROFILE_NOTE}`
            : '';
    const action =
      unit.action === 'left'
        ? `left: ${unit.note ?? ''}`
        : plan.blocked.has(unit.account) || plan.halt !== null
          ? 'left running: its account is held back'
          : 'stop and remove';
    return `  ${unit.label} (${shown(unit.path)}): ${action}${whose}`;
  });
  lines.push('login services:', ...(unitLines.length > 0 ? unitLines : ['  none found']));

  const accountLines = plan.accounts.map(
    (a) => `  ${a.name} ${a.userId === null ? '' : `(${a.userId}) `}— ${a.message}`,
  );
  lines.push(
    `accounts (on ${shown(API_SERVER)}):`,
    ...(accountLines.length > 0 ? accountLines : ['  none in this home']),
  );

  if (opts.purgeLocal) {
    const purgeLines = plan.purge.map(
      (p) => `  ${p.name}: ${p.message} (${p.paths.map(shown).join(', ')})`,
    );
    lines.push(
      'local state (--purge-local):',
      ...(purgeLines.length > 0 ? purgeLines : ['  nothing to remove']),
    );
  } else {
    lines.push('local state: kept (--purge-local removes it for accounts the server has retired)');
  }
  if (plan.reportOnly.length > 0 || plan.reportOnlySkipped !== null) {
    lines.push('found, never changed by teardown:');
    for (const r of plan.reportOnly) {
      lines.push(
        `  ${shown(r.path)}: mcpServers.tacendum at ${r.where === 'top-level' ? 'the top level' : `project ${shown(r.where)}`}`,
      );
    }
    if (plan.reportOnlySkipped !== null) lines.push(`  ${shown(plan.reportOnlySkipped)}`);
  }
  if (plan.staleBackups.length > 0) {
    lines.push('older backups that still hold Tacendum entries (never changed):');
    for (const path of plan.staleBackups) lines.push(`  ${shown(path)}`);
  }
  return lines.join('\n');
}

/**
 * The report after a confirmed run. What already changed on this machine —
 * host files edited or deleted, services stopped and removed — is listed on
 * its own, before what happened to each account on the server and to local
 * state, so a deletion that failed or could not be confirmed is never read as
 * "nothing happened".
 */
function resultText(plan: Plan): string {
  const lines: string[] = ['results:'];
  if (plan.halt !== null) lines.push(`  stopped: ${shown(plan.halt)}`);
  const changed: string[] = [];
  const unchanged: string[] = [];
  for (const item of plan.hosts) {
    const where = `    ${shown(item.path)}: `;
    if (item.status === 'changed') {
      const restore = restoreText(item.plan, true);
      changed.push(
        `${where}removed ${item.entries.map(describeEntry).join(', ')}` +
          (restore === null ? '' : `; ${restore}`) +
          (item.backup === null ? '' : `; previous file kept at ${shown(item.backup)}`),
      );
    } else if (item.status === 'deleted') {
      changed.push(
        `${where}deleted (${item.entries.map(describeEntry).join(', ')})` +
          (item.backup === null ? '' : `; previous file kept at ${shown(item.backup)}`),
      );
    } else if (item.status === 'refused') {
      unchanged.push(`${where}not changed: ${shown(item.refusal ?? '')}`);
    } else if (item.status === 'skipped') {
      unchanged.push(`${where}not changed`);
    }
  }
  if (plan.legacy.status === 'deleted') changed.push(`    ${shown(plan.legacy.path)}: deleted`);
  if (plan.legacy.status === 'refused')
    unchanged.push(`    ${shown(plan.legacy.path)}: ${plan.legacy.note ?? 'left'}`);
  for (const unit of plan.units) {
    if (unit.status === 'removed') {
      changed.push(
        `    ${unit.label}: ` +
          (unit.accountKind === 'ordinary'
            ? `stopped and removed — ${ORDINARY_UNIT_NOTE}`
            : 'stopped and removed'),
      );
    } else {
      unchanged.push(
        `    ${unit.label}: ` +
          (unit.status === 'failed'
            ? `not removed: ${unit.note ?? ''}`
            : `left: ${unit.note ?? 'its account is held back'}`),
      );
    }
  }
  lines.push('  changed on this machine:', ...(changed.length > 0 ? changed : ['    nothing']));
  if (unchanged.length > 0) lines.push('  not changed on this machine:', ...unchanged);
  if (plan.accounts.length > 0) {
    lines.push(`  accounts (on ${shown(API_SERVER)}):`);
    for (const account of plan.accounts) lines.push(`    ${account.name}: ${account.message}`);
  }
  if (plan.purge.length > 0) {
    lines.push('  local state:');
    for (const item of plan.purge) lines.push(`    ${item.name}: ${item.message}`);
  }
  return lines.join('\n');
}

/** What a confirmed run already changed on this machine, for the JSON result. */
function completedRecord(plan: Plan): Record<string, unknown> {
  const hostFiles: Record<string, unknown>[] = plan.hosts
    .filter((h) => h.status === 'changed' || h.status === 'deleted')
    .map((h) => ({ path: h.path, status: h.status, ...(h.backup !== null ? { backup: h.backup } : {}) }));
  if (plan.legacy.status === 'deleted') hostFiles.push({ path: plan.legacy.path, status: 'deleted' });
  return {
    hostFiles,
    services: plan.units
      .filter((u) => u.status === 'removed')
      .map((u) => ({ label: u.label, path: u.path })),
  };
}

function planRecord(
  plan: Plan,
  opts: TeardownOptions,
  record: 'plan' | 'result',
  ok: boolean,
  extra: Record<string, unknown>,
): Record<string, unknown> {
  const hosts = plan.hosts
    .filter((h) => h.status !== 'none' || h.notes.length > 0)
    .map((h) => hostRecord(h, record));
  if (plan.legacy.action !== 'none') {
    hosts.push({
      path: plan.legacy.path,
      format: 'legacy-notifier-script',
      change: plan.legacy.action === 'delete' ? 'delete' : 'none',
      entries: [],
      status: plan.legacy.status,
      ...(plan.legacy.note !== null ? { notes: [plan.legacy.note] } : {}),
    });
  }
  return {
    record,
    ok,
    dryRun: opts.dryRun,
    ...(record === 'plan' ? { notice: QUIT_NOTICE } : {}),
    api: API_SERVER,
    tacendumHome: plan.tacHome,
    ...(plan.halt !== null ? { stopped: plan.halt } : {}),
    hosts,
    units: plan.units.map(unitRecord),
    accounts: plan.accounts.map(accountRecord),
    purge: plan.purge.map((p) => ({
      name: p.name,
      paths: p.paths,
      status: p.status,
      message: p.message,
    })),
    reportOnly: plan.reportOnly,
    ...(plan.reportOnlySkipped !== null ? { reportOnlySkipped: plan.reportOnlySkipped } : {}),
    staleBackups: plan.staleBackups,
    ...(record === 'result' ? { completed: completedRecord(plan) } : {}),
    ...extra,
  };
}

// ---------------------------------------------------------------------------
// The run
// ---------------------------------------------------------------------------

/** Exit codes by precedence: the first that occurred, in this order, wins. */
const PRECEDENCE: readonly ExitCode[] = [
  EXIT.ERROR,
  EXIT.AUTH,
  EXIT.RATELIMIT,
  EXIT.TIMEOUT,
  EXIT.NETWORK,
];

class Outcome {
  private readonly seen = new Set<ExitCode>();
  add(code: ExitCode): void {
    this.seen.add(code);
  }
  get code(): ExitCode {
    for (const code of PRECEDENCE) if (this.seen.has(code)) return code;
    return EXIT.OK;
  }
}

/**
 * Run teardown. Without `io` it uses `productionIo()`; with one it uses
 * exactly that object (see `TeardownIo`). Returns the exit code of a run that
 * got as far as its plan; throws `EXIT.USAGE` for a bad argument or a missing
 * confirmation, having changed nothing.
 */
export async function runTeardown(
  opts: TeardownOptions,
  report: TeardownReport,
  ...given: [] | [TeardownIo]
): Promise<ExitCode> {
  const io = given.length === 0 ? productionIo() : completeIo(given[0]);
  // Before anything is read, written, run or sent.
  const projectDirs = checkedProjectDirs(opts.projectDirs, io.cwd);
  // Root, for any home: see ROOT_REFUSAL.
  if (io.uid === 0) throw new CliError(EXIT.USAGE, ROOT_REFUSAL);

  const plan = makePlan(io, projectDirs, opts.purgeLocal);
  const refusedAtPlan = planHasRefusal(plan);
  const work = hasWork(plan);

  if (opts.dryRun || !work) {
    const exit = refusedAtPlan ? EXIT.ERROR : EXIT.OK;
    const steps = nextSteps(plan, opts, false);
    const tail = opts.dryRun
      ? 'dry run: nothing was changed.'
      : refusedAtPlan
        ? 'nothing was changed.'
        : 'nothing to do.';
    if (report.json) {
      report.emit(
        planRecord(plan, opts, 'plan', exit === EXIT.OK, { nothingToDo: !work, nextSteps: steps }),
        '',
      );
      if (!opts.dryRun) {
        report.emit(
          planRecord(plan, opts, 'result', exit === EXIT.OK, {
            nothingToDo: plan.halt === null,
            nextSteps: steps,
          }),
          '',
        );
      }
    } else {
      report.emit({}, [planText(plan, opts, io), tail, ...formatSteps(steps)].join('\n'));
    }
    return exit;
  }

  report.emit(planRecord(plan, opts, 'plan', !refusedAtPlan, {}), planText(plan, opts, io));

  // Nothing below this line runs without a yes.
  if (!opts.yes) {
    if (!io.isInteractive) throw new CliError(EXIT.USAGE, NEEDS_YES);
    const answer = await io.ask(CONFIRM_QUESTION);
    if (answer.trim() !== 'yes') throw new CliError(EXIT.USAGE, NOT_CONFIRMED);
  }

  const outcome = new Outcome();
  if (refusedAtPlan) outcome.add(EXIT.ERROR);
  const run = (): Promise<void> => execute(plan, opts, io, outcome);
  if (existsSync(plan.tacHome)) {
    const locked = await tryFileLockAsync(join(plan.tacHome, 'locks', 'teardown.lock'), run, 1_000);
    if (!locked.held) throw new CliError(EXIT.ERROR, LOCK_HELD);
  } else {
    await run();
  }

  const exit = outcome.code;
  const steps = nextSteps(plan, opts, true);
  report.emit(
    planRecord(plan, opts, 'result', exit === EXIT.OK, { nextSteps: steps }),
    [resultText(plan), ...formatSteps(steps)].join('\n'),
  );
  return exit;
}

function formatSteps(steps: string[]): string[] {
  return steps.length === 0 ? [] : ['next steps:', ...steps.map((s) => `  - ${s}`)];
}

async function execute(
  plan: Plan,
  opts: TeardownOptions,
  io: TeardownIo,
  outcome: Outcome,
): Promise<void> {
  const block = (account: string | null, reason: string): void => {
    if (account !== null && !plan.blocked.has(account)) plan.blocked.set(account, reason);
  };

  // Under the lock and after the confirmation, the permission settings must
  // be exactly what the plan read: a hook added, or a link pointed elsewhere,
  // while the question was open would otherwise stay wired while its
  // account is deleted.
  if (settingsFingerprint(plan.permissionSettings) !== plan.permissionFingerprint) {
    stopBeforeAnyChange(plan, settingsChangedSentence(plan.permissionSettings));
    outcome.add(EXIT.ERROR);
    return;
  }

  // Phase 1: host files. The permission hook's file is first in the list.
  let skillDeleted = false;
  // What the permission settings must still be just before any account is
  // deleted: as planned, or as this run wrote them.
  let expectedSettings = plan.permissionFingerprint;
  for (const item of plan.hosts) {
    if (item.status !== 'planned' || item.plan === null || item.input === null) continue;
    const failure = applyHostPlan(item, io);
    if (item.path === plan.permissionSettings) {
      expectedSettings = settingsFingerprint(plan.permissionSettings);
    }
    if (failure !== null) {
      item.status = 'refused';
      item.refusal = failure;
      outcome.add(EXIT.ERROR);
      for (const entry of item.entries)
        block(entry.account, `an entry for it in ${item.path} could not be removed`);
    } else if (item.format === 'skill-file') {
      skillDeleted = true;
    }
  }
  if (skillDeleted) {
    try {
      rmdirSync(hostPaths(io.home).claudeSkillDir);
    } catch {
      // Not empty, or already gone: either way it is left as it is.
    }
  }
  if (plan.legacy.action === 'delete') {
    const bytes = readPlainBytes(plan.legacy.path);
    if (bytes !== null && isLegacyDispatcher(bytes)) {
      try {
        unlinkSync(plan.legacy.path);
        plan.legacy.status = 'deleted';
      } catch {
        plan.legacy.status = 'refused';
        plan.legacy.note = 'could not be deleted';
        outcome.add(EXIT.ERROR);
      }
    } else {
      plan.legacy.status = 'refused';
      plan.legacy.note = 'changed while teardown ran; left';
      outcome.add(EXIT.ERROR);
    }
  }

  // Phase 2: login services, only for the login user's own home, and never
  // for an account that is held back (its permission hook may still wait on
  // one of them).
  const removedLinux: string[] = [];
  for (const unit of plan.units) {
    if (unit.action !== 'stop-and-remove') continue;
    if (plan.blocked.has(unit.account)) {
      unit.status = 'skipped';
      unit.note = 'its account is held back; left running';
      outcome.add(EXIT.ERROR);
      continue;
    }
    if (!isLoginHome(io)) {
      unit.status = 'left';
      unit.note = homeGuardNote(io.platform, unit.label, unit.path);
      block(unit.account, `its service ${unit.label} was not stopped (${HOME_GUARD_NOTE})`);
      outcome.add(EXIT.ERROR);
      continue;
    }
    // Only the file the plan judged an install's: the same file, the same
    // bytes. One replaced while the question was open is not touched.
    if (!unitFileUnchanged(unit.seen, unit.path)) {
      unit.status = 'failed';
      unit.note = UNIT_CHANGED_NOTE;
      block(unit.account, `its service file ${unit.path} changed while teardown ran`);
      outcome.add(EXIT.ERROR);
      continue;
    }
    let stopped: boolean;
    try {
      stopped = await stopUnit(io, unit.label);
    } catch {
      stopped = false;
    }
    if (!stopped) {
      unit.status = 'failed';
      unit.note = 'still running after it was asked to stop';
      block(unit.account, `its service ${unit.label} could not be stopped`);
      outcome.add(EXIT.ERROR);
      continue;
    }
    // And again before the file goes: it may have been replaced while
    // teardown waited for the service to stop.
    if (!isGone(unit.path)) {
      if (!unitFileUnchanged(unit.seen, unit.path)) {
        unit.status = 'failed';
        unit.note = UNIT_CHANGED_AFTER_STOP_NOTE;
        block(unit.account, `its service file ${unit.path} changed while teardown ran`);
        outcome.add(EXIT.ERROR);
        continue;
      }
      try {
        unlinkSync(unit.path);
      } catch (err) {
        if ((err as NodeJS.ErrnoException).code !== 'ENOENT') {
          unit.status = 'failed';
          unit.note = 'stopped, but its file could not be removed';
          block(unit.account, `its service file ${unit.path} could not be removed`);
          outcome.add(EXIT.ERROR);
          continue;
        }
      }
    }
    unit.status = 'removed';
    if (io.platform === 'linux') removedLinux.push(unit.label);
  }
  if (removedLinux.length > 0) {
    tolerate(() => io.exec(SYSTEMCTL, ['--user', 'daemon-reload']));
    for (const unit of removedLinux)
      tolerate(() => io.exec(SYSTEMCTL, ['--user', 'reset-failed', unit]));
  }

  // The permission settings once more, just before the first deletion: a
  // hook added since the edit above would deny every request once its
  // account is gone.
  if (settingsFingerprint(plan.permissionSettings) !== expectedSettings) {
    const reason =
      `${plan.permissionSettings} changed while teardown ran; run teardown again for a fresh plan`;
    for (const account of plan.accounts) {
      if (account.status === 'planned') block(account.name, reason);
    }
  }

  // Phase 3: this home's integration accounts, each deleted only after the
  // server, in a fresh sign-in, reports it as an integration.
  for (const account of plan.accounts) {
    if (account.status !== 'planned') continue;
    if (plan.blocked.has(account.name)) {
      account.status = 'blocked';
      account.message = `held back: ${plan.blocked.get(account.name) as string}`;
      outcome.add(EXIT.ERROR);
      continue;
    }
    await retireOnServer(account, plan.tacHome, io, outcome);
  }
  for (const account of plan.accounts) {
    if (['blocked', 'unreadable', 'linked', 'reserved'].includes(account.status)) {
      outcome.add(EXIT.ERROR);
    }
  }

  // Phase 4: local state, only with --purge-local and only for accounts
  // whose receipt for this server is marked deleted — read back from the
  // record on disk, for this account and the key the plan read.
  if (opts.purgeLocal) {
    for (const item of plan.purge) {
      const account = plan.accounts.find((a) => a.name === item.name);
      const retired =
        account !== undefined &&
        (account.status === 'deleted' || account.status === 'already-retired') &&
        !plan.blocked.has(item.name) &&
        purgeAuthority(plan.tacHome, item.name, account.userId, account.key);
      if (!retired) {
        item.status = 'skipped';
        item.message = plan.blocked.has(item.name)
          ? 'kept: the account is held back'
          : 'kept: this server has not confirmed its retirement';
        continue;
      }
      purgeAccount(item, plan, account as AccountItem, outcome);
    }
  }
}

/** Why a confirmed run changed nothing: the permission settings are not what
 * the plan read. */
function settingsChangedSentence(path: string): string {
  return (
    `${path} changed after the plan was made — a permission hook may have been added, or its ` +
    'link pointed elsewhere — so nothing was changed; run teardown again for a fresh plan'
  );
}

/** Mark a confirmed run as one that stopped before its first change. */
function stopBeforeAnyChange(plan: Plan, reason: string): void {
  plan.halt = reason;
  for (const item of plan.hosts) if (item.status === 'planned') item.status = 'skipped';
  for (const unit of plan.units) {
    if (unit.action !== 'stop-and-remove') continue;
    unit.status = 'skipped';
    unit.note = 'not stopped: nothing was changed';
  }
  for (const account of plan.accounts) {
    if (account.status !== 'planned') continue;
    account.status = 'blocked';
    account.message = 'held back: nothing was changed — run teardown again for a fresh plan';
  }
  for (const item of plan.purge) {
    item.status = 'skipped';
    item.message = 'kept: nothing was changed';
  }
}

function tolerate(fn: () => unknown): void {
  try {
    fn();
  } catch (err) {
    if (err instanceof ServiceGuardError) throw err;
  }
}

/** One host file, in order: check the plan, read the file again, back it up,
 * write it, verify it. Returns null on success, or the fixed
 * reason nothing (or, after the write, not everything) went as planned. */
function applyHostPlan(item: HostItem, io: TeardownIo): string | null {
  const plan = item.plan as HostPlan;
  const input = item.input as string;
  // First the plan, checked in memory: its edits rebuild its result exactly,
  // and the result holds no owned entry and no refusal.
  const fault = checkPlan(input, plan);
  if (fault !== null) {
    return `teardown's own check of ${item.path} failed (${fault}); nothing written`;
  }
  // Then the file, read again just before the write: the same bytes and the
  // same mode as when the plan was made.
  let now: { existing: string | null; mode: number };
  try {
    now = readConfigForEdit(item.path);
  } catch {
    return `${item.path} changed while teardown ran; nothing written; run teardown again`;
  }
  if (now.existing !== input || now.mode !== item.mode) {
    return `${item.path} changed while teardown ran; nothing written; run teardown again`;
  }
  // The backup, from the bytes the plan was made from, never over
  // anything that already exists.
  if (!item.ownedFile) {
    const backup = backupPathFor(item.path, io.now());
    try {
      const fd = openSync(
        backup,
        constants.O_WRONLY | constants.O_CREAT | constants.O_EXCL | constants.O_NOFOLLOW,
        item.mode & 0o600,
      );
      try {
        writeFileSync(fd, input);
        fsyncSync(fd);
      } finally {
        closeSync(fd);
      }
    } catch (err) {
      return (err as NodeJS.ErrnoException).code === 'EEXIST'
        ? `a file named ${backup} already exists; nothing written; run teardown again`
        : `the backup of ${item.path} could not be written; nothing written`;
    }
    item.backup = backup;
  }
  // The write (or the delete).
  try {
    if (plan.change === 'delete') unlinkSync(item.path);
    else writeFileAtomic(item.path, plan.next as string, { mode: item.mode });
  } catch {
    return item.backup === null
      ? `${item.path} could not be written`
      : `${item.path} could not be written; your previous file is at ${item.backup}`;
  }
  item.status = plan.change === 'delete' ? 'deleted' : 'changed';
  // Verify: read back, plan again, and find nothing owned.
  const failed =
    item.backup === null
      ? `verification of ${item.path} failed`
      : `verification failed — your previous file is at ${item.backup}`;
  let after: { existing: string | null; mode: number };
  try {
    after = readConfigForEdit(item.path);
  } catch {
    return failed;
  }
  if (plan.change === 'delete') return after.existing === null ? null : failed;
  if (after.existing === null) return failed;
  const again = replan(plan, after.existing);
  return again.refusal === undefined && again.entries.length === 0 ? null : failed;
}

/** Stop one service and wait, on the injected clock, until it has gone. */
async function stopUnit(io: TeardownIo, label: string): Promise<boolean> {
  if (io.platform === 'darwin') {
    const target = `gui/${io.uid}/${label}`;
    tolerate(() => io.exec(LAUNCHCTL, ['bootout', target]));
    return waitUntilStopped(io, io.platform, () => io.exec(LAUNCHCTL, ['print', target]));
  }
  tolerate(() => io.exec(SYSTEMCTL, ['--user', 'disable', '--now', label]));
  return waitUntilStopped(io, io.platform, () =>
    io.exec(SYSTEMCTL, ['--user', 'is-active', label]),
  );
}

/**
 * Whether a failed status query says the service is gone. Only the service
 * manager's own answer counts: launchd's "Could not find service" (exit 113),
 * or systemd's `inactive`, `failed` or `unknown`. Any other failure — no
 * user manager to ask, a permission error — says nothing about the service,
 * which may still be running.
 */
function saysStopped(platform: string, err: unknown): boolean {
  const e = err as { status?: unknown; stdout?: unknown; stderr?: unknown; message?: unknown };
  const text = [e.stdout, e.stderr, e.message].filter((t) => typeof t === 'string').join('\n');
  if (platform === 'darwin') return e.status === 113 || text.includes('Could not find service');
  return text
    .split(/\r?\n/)
    .some((line) => ['inactive', 'failed', 'unknown'].includes(line.trim()));
}

async function waitUntilStopped(
  io: TeardownIo,
  platform: string,
  query: () => string,
): Promise<boolean> {
  const start = io.now();
  for (;;) {
    let running: boolean;
    try {
      // A status query that succeeds means the service is still loaded.
      query();
      running = true;
    } catch (err) {
      // A refused command is not an answer about the service.
      if (err instanceof ServiceGuardError) throw err;
      running = !saysStopped(platform, err);
    }
    if (!running) return true;
    if (io.now() - start >= UNIT_STOP_WAIT_MS) return false;
    await io.sleep(UNIT_POLL_MS);
  }
}

function retryAfterSeconds(err: CliError): number | null {
  const m = /\(retry after (\d+)s\)/.exec(err.message);
  return m === null ? null : Number(m[1]);
}

/** How a deletion that was sent ended. */
type Sent =
  | { kind: 'deleted' }
  /** The server answered before it acted, or nothing was sent: nothing was
   * deleted by this request. */
  | { kind: 'refused'; err: CliError }
  /** No answer, or an answer that does not say what happened. */
  | { kind: 'unconfirmed'; err: unknown };

/**
 * Send the deletion with one credential, and sort the outcome. An HTTP 4xx is
 * the server refusing before it acted: build 34's refusals on this route (a
 * credential it does not know, a rate limit, an owner's crew) all come before
 * its first destructive step. A credential this client cannot even put in a
 * header is never sent. Anything else — no answer, a timeout, a 5xx — may
 * come after the deletion happened, in whole or in part.
 */
async function sendDeletion(token: string): Promise<Sent> {
  try {
    await apiDeleteAccount(token);
    return { kind: 'deleted' };
  } catch (err) {
    if (err instanceof CliError) {
      if (err.status !== undefined && err.status >= 400 && err.status < 500) {
        return { kind: 'refused', err };
      }
      if (err.status === undefined && err.exitCode === EXIT.AUTH) return { kind: 'refused', err };
    }
    return { kind: 'unconfirmed', err };
  }
}

/** Whether a sign-in failed because this server does not accept this key for
 * this account: its 409 `account_gone`, or 403 for a revoked key. Not this
 * CLI's own check that the server answered for another account, which has no
 * HTTP status. */
function serverDoesNotAccept(err: unknown): boolean {
  return (
    err instanceof CliError &&
    err.status !== undefined &&
    (err.code === 'account_gone' || err.code === 'identity_tombstoned')
  );
}

/**
 * One integration account, in this order:
 *  1. Its profile must still name the account the plan read.
 *  2. A deletion this machine set out to send to this server earlier (a
 *     pending receipt), with no answer recorded that it succeeded, is sent
 *     again with the sign-in token the profile holds, when it holds one it
 *     can present.
 *  3. A fresh sign-in: the server's word on the account and its class. When
 *     the server refuses it because it no longer accepts this key for this
 *     account, the account counts as deleted only if this machine holds a
 *     pending receipt for it (2) — though the client cannot tell whose
 *     request removed the account, or whether its key was revoked instead.
 *     Otherwise nothing is retired and nothing local is touched.
 *  4. The pending receipt goes to disk, then the deletion is sent; only the
 *     server's answer that it succeeded marks it deleted.
 */
async function retireOnServer(
  account: AccountItem,
  tacHome: string,
  io: TeardownIo,
  outcome: Outcome,
): Promise<void> {
  const name = account.name;
  const userId = account.userId;
  const id = idText(userId);

  /** A failure before any deletion was sent. */
  const failed = (err: unknown): void => {
    if (!(err instanceof CliError)) {
      account.status = 'error';
      account.message = `teardown could not finish ${name}; nothing was deleted`;
      outcome.add(EXIT.ERROR);
      return;
    }
    if (err.code === 'crew_not_empty') {
      account.status = 'refused';
      account.message = `the server refused to delete ${name}; nothing was deleted`;
      outcome.add(EXIT.ERROR);
      return;
    }
    switch (err.exitCode) {
      case EXIT.RATELIMIT: {
        const wait = retryAfterSeconds(err);
        account.status = 'rate-limited';
        account.message =
          `the server is rate-limiting ${name}; nothing was deleted — ` +
          (wait === null ? 'retry later' : `retry after ${wait} s`);
        outcome.add(EXIT.RATELIMIT);
        return;
      }
      case EXIT.AUTH:
        account.status = 'auth';
        account.message = `cannot sign in as this machine for ${name}; nothing was deleted — its owner's phone can disconnect it`;
        outcome.add(EXIT.AUTH);
        return;
      case EXIT.TIMEOUT:
        account.status = 'timeout';
        account.message = `the server did not answer in time for ${name}; nothing was deleted`;
        outcome.add(EXIT.TIMEOUT);
        return;
      case EXIT.NETWORK:
        account.status = 'network';
        account.message = `could not reach the server for ${name}; nothing was deleted, local state kept`;
        outcome.add(EXIT.NETWORK);
        return;
      default:
        account.status = err.status === undefined ? 'error' : 'refused';
        // A CliError this CLI raised locally (a keychain that is locked, a
        // credential file it cannot read) carries fixed prose that never
        // holds a value, and it is the reason the operator needs.
        account.message =
          err.status === undefined
            ? `teardown could not finish ${name}; nothing was deleted (${shown(err.message)})`
            : `the server refused to delete ${name}; nothing was deleted`;
        outcome.add(EXIT.ERROR);
    }
  };
  /** A deletion was sent and the server has not said whether it happened:
   * the account may be gone or not, and nothing local is removed. */
  const unconfirmed = (err: unknown): void => {
    account.status = 'unconfirmed';
    const wait = err instanceof CliError && err.exitCode === EXIT.RATELIMIT ? retryAfterSeconds(err) : null;
    account.message =
      UNCONFIRMED_DELETION + (wait === null ? '' : ` The server asked to wait ${wait} s.`);
    const code = err instanceof CliError ? err.exitCode : EXIT.ERROR;
    outcome.add(
      code === EXIT.TIMEOUT || code === EXIT.NETWORK || code === EXIT.RATELIMIT || code === EXIT.AUTH
        ? code
        : EXIT.ERROR,
    );
  };
  /** This server's answer does not confirm a retirement. */
  const notConfirmed = (why: string): void => {
    account.status = 'not-confirmed';
    account.message =
      `${SERVER_CANNOT_CONFIRM}: ${why} Its profile, local state and keychain item were kept.`;
    outcome.add(EXIT.AUTH);
  };
  const confirmed = (message: string, key: string): void => {
    account.retired = true;
    account.status = 'deleted';
    account.message = message;
    try {
      putReceipt(tacHome, name, userId as string, { identityKey: key, state: 'deleted' }, io.now());
    } catch {
      account.message += ', but the local record of it could not be written';
      outcome.add(EXIT.ERROR);
    }
  };

  // 1. The account the plan read, still.
  const profile = readProfile(name);
  if (userId === null || profile.kind !== 'ok' || profile.profile.userId !== userId) {
    account.status = 'changed';
    account.message =
      userId === null
        ? `teardown could not finish ${name}: its profile holds no valid user id; nothing was deleted`
        : `the profile of ${name} changed while teardown ran; nothing was deleted — run teardown again`;
    outcome.add(EXIT.ERROR);
    return;
  }

  // 2. A deletion this machine set out to send before (a pending receipt),
  // with no answer recorded that it succeeded.
  const earlier = receiptHere(readReceipts(tacHome, name), userId);
  const sentBefore =
    earlier?.state === 'pending' && account.key !== null && earlier.identityKey === account.key
      ? earlier
      : undefined;
  if (sentBefore !== undefined && profile.tokenUsable && profile.profile.authToken !== '') {
    const again = await sendDeletion(profile.profile.authToken);
    if (again.kind === 'deleted') {
      confirmed(`deleted ${name} (${id})`, sentBefore.identityKey);
      return;
    }
    // A credential the server no longer knows: a deletion that went through
    // ends every session of the account. The sign-in below asks about the
    // account itself. Any other answer leaves the outcome open.
    if (again.kind === 'unconfirmed' || again.err.status !== 401) {
      unconfirmed(again.err);
      return;
    }
  }

  // 3. A fresh sign-in.
  let auth: AuthSession;
  let signIn: { userId: string; accountClass?: 'integration' };
  try {
    auth = new AuthSession(name, new FileStores(name), { allowIntegration: true });
    signIn = await auth.signInNow();
  } catch (err) {
    if (serverDoesNotAccept(err)) {
      if (sentBefore !== undefined) {
        confirmed(
          `deleted ${name} (${id}) — counted as deleted: this machine had set out to delete it on this server, and the server no longer accepts its key for the account`,
          sentBefore.identityKey,
        );
        return;
      }
      notConfirmed(
        `${API_SERVER} does not accept this machine's key for this account, and this machine ` +
          'has no record of deleting it there.',
      );
      return;
    }
    if (sentBefore !== undefined) {
      unconfirmed(err);
      return;
    }
    // This CLI's own check (session.ts): the server answered for another
    // account. It carries the same name and no HTTP status.
    if (err instanceof CliError && err.slug === 'account_gone' && err.status === undefined) {
      notConfirmed(`${API_SERVER} answered for a different account.`);
      return;
    }
    failed(err);
    return;
  }
  // The server's record decides. The local profile only chose which account
  // to ask about.
  if (signIn.accountClass !== 'integration') {
    account.status = 'server-says-ordinary';
    account.message =
      `the server holds ${name} as an ordinary account — not deleted. Its profile says ` +
      'otherwise, and every other command refuses an integration profile; to use the account ' +
      `again, remove "accountClass" from ${shown(join(tacHome, name, 'profile.json'))}`;
    outcome.add(EXIT.ERROR);
    return;
  }
  const key = auth.signedIdentityKey;
  if (key === null || key !== account.key) {
    account.status = 'changed';
    account.message = `this machine's identity key for ${name} is not the one its profile records; nothing was deleted`;
    outcome.add(EXIT.ERROR);
    return;
  }

  // 4. The receipt, then the deletion.
  try {
    putReceipt(tacHome, name, userId, { identityKey: key, state: 'pending' }, io.now());
  } catch {
    account.status = 'error';
    account.message = `teardown could not write its record for ${name}, so it sent no deletion; nothing was deleted`;
    outcome.add(EXIT.ERROR);
    return;
  }
  const sent = await sendDeletion(auth.token());
  if (sent.kind === 'deleted') {
    confirmed(`deleted ${name} (${id})`, key);
    return;
  }
  if (sent.kind === 'unconfirmed' || sentBefore !== undefined) {
    unconfirmed(sent.err);
    return;
  }
  // Refused before anything happened: no deletion is outstanding.
  try {
    putReceipt(tacHome, name, userId, null, io.now());
  } catch {
    // A pending receipt left behind only makes the next run ask the server.
  }
  failed(sent.err);
}

/**
 * The local files and keychain item of one account whose receipt for this
 * server is marked deleted: this machine set out to delete exactly that
 * account there, with this key, and the server then answered that the
 * deletion succeeded or refused a later sign-in with that key.
 *
 * NOTHING IS REMOVED until every one of these holds: the home still resolves
 * to the real path the plan found; the account directory is a plain
 * directory, the very one the plan saw (not one put in its place while the
 * question was open); the shared state directory, if there is one, is a plain
 * directory, and so is the account's own state directory in it — a link in
 * either place would carry a recursive removal out of this home; the profile,
 * when it is still there, names the account the plan named; and the record
 * for this server is marked deleted for this machine's key (or says that a
 * removal checked against it is under way).
 *
 * THE ORDER KEEPS IT RESUMABLE. The record is marked first, so an interrupted
 * removal is found again; then the account's state directory; then the
 * keychain item; then the account directory — everything in it but the
 * profile and the record, then the profile, then the record, then the
 * directory. A step that fails before the record is removed leaves the record
 * that lets the next run finish; only the removal of the emptied directory
 * comes after it.
 */
function purgeAccount(item: PurgeItem, plan: Plan, account: AccountItem, outcome: Outcome): void {
  const name = item.name;
  const refuse = (message: string): void => {
    item.status = 'refused';
    item.message = message;
    outcome.add(EXIT.ERROR);
  };
  if (realPathOrSelf(plan.tacHome) !== plan.canonTac) {
    refuse(`${plan.tacHome} resolves somewhere else than when the plan was made; nothing was removed`);
    return;
  }
  let dir: Stats;
  try {
    dir = lstatSync(item.dir);
  } catch {
    refuse(`${item.dir} could not be checked; nothing was removed`);
    return;
  }
  if (dir.isSymbolicLink() || !dir.isDirectory()) {
    refuse(`${item.dir} is a symbolic link or not a directory; teardown removes nothing through it, and nothing was removed`);
    return;
  }
  if (item.identity === null || dir.dev !== item.identity.dev || dir.ino !== item.identity.ino) {
    refuse(`${item.dir} changed while teardown ran; nothing was removed — run teardown --purge-local again`);
    return;
  }
  let stateDirPresent = false;
  for (const path of [join(plan.canonTac, 'state'), item.stateDir]) {
    let st: Stats;
    try {
      st = lstatSync(path);
    } catch (err) {
      if ((err as NodeJS.ErrnoException).code === 'ENOENT') break;
      refuse(`${path} could not be checked; nothing was removed`);
      return;
    }
    if (st.isSymbolicLink() || !st.isDirectory()) {
      refuse(`${path} is a symbolic link or not a directory; teardown removes nothing through it, and nothing was removed`);
      return;
    }
    stateDirPresent = path === item.stateDir;
  }
  if (!purgeAuthority(plan.tacHome, name, account.userId, account.key)) {
    refuse('kept: this server has not confirmed its retirement');
    return;
  }
  if (!isGone(join(item.dir, 'profile.json'))) {
    const profile = readProfile(name);
    if (profile.kind !== 'ok' || profile.profile.userId !== account.userId) {
      refuse(`the profile of ${name} changed while teardown ran; nothing was removed`);
      return;
    }
  }
  // Before a removal begins, the key in the store must be the one the receipt
  // records — not one put in its place since. A removal already under way is
  // not checked again: the key may already be gone, and it was checked when
  // that removal began.
  const started = readReceipts(plan.tacHome, name);
  if (started.purgeStarted !== true) {
    const stored = storedIdentityKey(name);
    if (stored === null || stored !== receiptHere(started, account.userId)?.identityKey) {
      refuse(`this machine's identity key for ${name} could not be read or is not the one its receipt for ${API_SERVER} records; nothing was removed`);
      return;
    }
  }

  // From here on, the record says a removal is under way.
  try {
    const doc = readReceipts(plan.tacHome, name);
    if (doc.purgeStarted !== true) writeReceipts(plan.tacHome, name, { ...doc, purgeStarted: true });
  } catch {
    refuse(`the record for ${name} could not be updated; nothing was removed`);
    return;
  }
  const unfinished = (what: string, then: string): void =>
    refuse(`${what} could not be removed completely; ${then}`);
  if (stateDirPresent) {
    try {
      rmSync(item.stateDir, { recursive: true });
    } catch {
      unfinished(
        item.stateDir,
        "teardown stopped before its keychain item and the account's folder — run teardown --purge-local again",
      );
      return;
    }
  }
  // The keychain item before the account's files: they are what a retry
  // finds the item by.
  let removal: CredentialRemoval;
  try {
    removal = deleteCredential(name);
  } catch (err) {
    refuse(
      `its keychain item could not be removed (${shown(err instanceof Error ? err.message : 'keychain error')}); ` +
        "teardown stopped before the account's folder, and its local message state may already be " +
        'removed — run teardown --purge-local again once the keychain is unlocked',
    );
    return;
  }
  if (removal.item === 'failed') {
    refuse(
      `the keychain could not be checked for its item (${shown(removal.detail ?? 'keychain error')}); ` +
        "teardown stopped before the account's folder, and its local message state may already be " +
        'removed — run teardown --purge-local again once the keychain can be reached, ' +
        'or, if this machine never kept this account in its keychain, with TACENDUM_CREDENTIAL_STORE=file',
    );
    return;
  }
  try {
    for (const entry of readdirSync(item.dir)) {
      if (entry === 'profile.json' || entry === RECEIPT_FILE) continue;
      rmSync(join(item.dir, entry), { recursive: true, force: true });
    }
    rmSync(join(item.dir, 'profile.json'), { force: true });
    rmSync(join(item.dir, RECEIPT_FILE), { force: true });
    rmdirSync(item.dir);
  } catch {
    unfinished(
      item.dir,
      `run teardown --purge-local again, and if teardown no longer lists ${name}, remove what is left of that folder by hand`,
    );
    return;
  }
  item.status = 'removed';
  const keychain =
    removal.item === 'removed'
      ? 'keychain item removed'
      : removal.backend === null
        ? 'no keychain item (the account was kept in its file)'
        : 'no keychain item was found';
  item.message = `local files removed; ${keychain} (${item.paths.join(', ')})`;
  if (removal.legacy === 'left' || removal.legacy === 'unchecked') {
    // Never removed on a guess: it may be another home's only copy.
    item.message +=
      `; a keychain item under the shared name (service "tacendum", account "${name}") ` +
      (removal.legacy === 'left'
        ? "could not be proven to be this home's"
        : 'could not be checked') +
      ' and was left — inspect it by hand, and delete it only if no other Tacendum home on this ' +
      'machine uses that account name';
    outcome.add(EXIT.ERROR);
  }
}
