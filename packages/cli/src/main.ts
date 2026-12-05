import { existsSync } from 'node:fs';
import { join } from 'node:path';
import { apiAuth, apiAuthChallenge, apiUploadKeys } from './api.js';
import {
  flagBool,
  flagCount,
  flagString,
  parseArgs,
  scanGlobals,
  type ParsedArgs,
} from './args.js';
import { listContacts } from './contacts.js';
import { registerForecast, runDoctor } from './doctor.js';
import { CliError, EXIT, exitCodeFor, slugOf, type ExitCode } from './exit.js';
import { attachInbound, watchQuiet } from './inbound.js';
import { MessageLog, takeInbox } from './msglog.js';
import { Reporter } from './output.js';
import {
  loadProfile,
  readProfile,
  refuseRetiredIntegration,
  refuseRetiredIntegrationNamed,
  RetiredIntegrationError,
  resolveRecipient,
  saveProfile,
  UnusableTokenError,
} from './profile.js';
import { refuseKnownAgentRecipient } from './retired-agents.js';
import {
  prefixLines,
  redactCredentials,
  sanitizeForTerminal,
  sanitizeServerField,
} from './render.js';
import { AuthSession } from './session.js';
import { FileStores } from './stores.js';
import { withFileLockAsync } from './lock.js';
import { LICENSE, SOURCE_URL, versionInfo } from './version.js';
import {
  DEVICE_ID,
  acceptPeerIdentityChange,
  computeSafetyNumber,
  loadOrGenerateKeys,
  signAuthChallenge,
} from './messaging.js';
import { WsClient } from './wsclient.js';
import { CallSession, readCallLog } from './call-session.js';
import { groupCallStatePath, readGroupCallState } from './group-call.js';
import { cmdRoom } from './room-commands.js';
import { cmdTeardown } from './teardown.js';
import { cmdSend } from './send.js';
import { cmdCredential, maybeMigrateCredential } from './keychain.js';
import { assertPlatformSupported } from './platform.js';
import { cmdConsent, cmdConsentList, refuseConsentGrant } from './consent.js';

/**
 * The Tacendum CLI.
 *
 *   tacendum register <name>
 *   tacendum send <from> <to|userId> ["<text>"] [--title T] [--drain]
 *   tacendum listen <name> [--calls] [--auto-answer|--auto-decline] [--seconds N]
 *   tacendum sync <name>
 *   tacendum inbox <name> [--peer <id>] [--limit N] [--unread] [--peek]
 *   tacendum contacts <name> | doctor <name>
 *   tacendum call <from> <to> [--video] [--ice N] [--seconds N]
 *   tacendum calllog <name> | whoami <name> | safety <a> <b> | trust <a> <b>
 *
 * Global: --json (machine-readable stdout), --plain (stable stdout, no
 * spinner, no colour), --help, --version. Exit codes are the contract in
 * `exit.ts`. The inbound frame policy lives in `inbound.ts`; the durable
 * message log it writes lives in `msglog.ts`.
 *
 * `<to>` is either a local client name or a bare 26-character user id (C1) —
 * the id path needs nothing on this machine about the recipient.
 *
 * An integration account stored here is refused by every command except
 * `teardown` (profile.ts, `RetiredIntegrationError`), and no message or call
 * goes to an agent this machine records (retired-agents.ts).
 */

/**
 * TEST-ONLY affordances, deliberately NOT command-line flags (C6).
 *
 * `--canary` and `--exp-offset` were proof-client scaffolding: one injects a
 * marker into outgoing SDP for the plaintext-leak scan, the other backdates an
 * offer so a stale invite can be tested in seconds instead of ninety. Neither
 * belongs on a tool someone installs — a flag that exists can be typed, and
 * `--exp-offset` in particular lets a caller mint an already-expired call.
 *
 * They are not deleted, because the e2e call harness checks 4 and 5 are the
 * only evidence that expiry is enforced and that signalling is genuinely
 * end-to-end encrypted; removing them outright would have made two of its 23
 * assertions vacuous rather than red. They move to environment variables,
 * which no user types by accident and which read as test rigging at a glance.
 */
function testCanary(): string | undefined {
  return process.env.TACENDUM_TEST_CANARY || undefined;
}

function testExpOffsetMs(): number {
  const raw = process.env.TACENDUM_TEST_EXP_OFFSET_MS;
  if (!raw) return 0;
  const parsed = Number(raw);
  return Number.isFinite(parsed) ? parsed : 0;
}

/**
 * Register or sign in — one command, because with keypair-only accounts they
 * are the same operation.
 *
 * No phone, no SMS, no 6-digit code, and nothing to prompt for: the client's
 * libsignal identity keypair IS the account. It asks for a nonce, signs it with
 * the private key that never leaves this machine, and the server decides from
 * the `idkey#` claim row whether that mints a new `userId` or returns the
 * existing one. A repeat run is therefore a real sign-in, which is new — under
 * the phone scheme the only way to get a token was to re-register.
 *
 * ORDER MATTERS. Keys are loaded/generated FIRST, before any network call,
 * because the identity public key is the argument to the challenge request.
 * Then: challenge -> sign -> auth -> upload keys with the token we just earned.
 *
 * The keypair is stable across runs by construction (`loadOrGenerateKeys`).
 * That is not a convenience: the identity key is immutable per account,
 * so a fresh keypair here would silently create a SECOND account and strand the
 * first — same client name, new `userId`, and every peer still pinning the old
 * key. There is no phone number left to recover it with.
 */
async function cmdRegister(name: string, report: Reporter): Promise<void> {
  const stores = new FileStores(name);
  const returning = stores.identity.exists();
  /**
   * ---------------------------------------------------------------------
   * REGISTRATION WILL NOT WRITE OVER A PROFILE IT COULD NOT READ.
   *
   * `saveProfile` below is an unconditional overwrite of profile.json, and a
   * file that merely would not READ (a mode, an owner, a half-finished write,
   * a synced home that dropped a 0600 file) is not a file that is gone. Writing
   * over it would replace a recoverable record — the account's class among
   * it, which is what lets `teardown` find an agent account — with whatever
   * this sign-in learns.
   *
   * WHY THE REFUSAL IS HERE AND NOT ONLY IN THE REMEDY. Fixing doctor's advice
   * would leave the destructive write one `tacendum register` away — from a
   * cron wrapper, or from an operator who never ran doctor. The write is the
   * thing that destroys, so the write is what refuses.
   *
   * WHY REFUSING, RATHER THAN PRESERVING WHAT IT CANNOT READ. The alternative
   * — copy the unreadable bytes aside and register anyway — asks this process
   * to succeed at reading the file for the purpose of saving it after failing
   * to read it for the purpose of using it. An EACCES stops both. Refusing
   * costs one command and destroys nothing; the remedy names the escape (move
   * it aside) for the operator who genuinely wants a clean registration.
   *
   * UNCONDITIONAL ON `returning`, because the damage is. A machine with no
   * identity and an unreadable profile mints a NEW account and overwrites the
   * file just the same; `previous` is not even consulted on that path.
   *
   * ABSENT IS NOT UNREADABLE, and only the second is refused. The first
   * registration on a clean machine reads no file at all.
   * ---------------------------------------------------------------------
   */
  const prior = readProfile(name);
  if (prior.kind === 'unreadable') {
    throw new CliError(
      prior.error.exitCode,
      `${prior.error.message} Registering would REPLACE that file, and with it this machine's ` +
        'only record of the account — which is why this command stopped instead. Move the ' +
        'file aside if you want a fresh registration.',
    );
  }
  // An integration account is not signed in again: before any request.
  if (prior.kind === 'ok') refuseRetiredIntegration(prior.profile);
  report.status(returning ? 'signing in…' : 'generating identity + prekeys…');
  // ONE REGISTER AT A TIME PER ACCOUNT, from key generation through the
  // upload — but on its OWN lock file, never the ratchet's. The two previous
  // shapes of this code were each a serious bug:
  //
  //  - Locking only the rotation re-opened the same race one layer up: registration A
  //    rotates a batch and stalls before uploading; rivals B, C and D each
  //    rotate AND upload, their pruning (as it then worked) deletes A's
  //    private halves, and A's PUT then REPLACES the server's pool with
  //    public keys this client can no longer answer. The property needed is
  //    that a batch cannot be pruned or superseded between generation and
  //    publication. Publication — the only apiUploadKeys call — happens
  //    exclusively on this path, so serializing it IS that property; and any
  //    future prune must either run under this lock or honour an on-disk
  //    pending-batch record, because a prune running anywhere else cannot
  //    know a generated batch is still unpublished.
  //  - Serializing it on the RATCHET lock (the previous fix) traded that rare
  //    race for a REACHABLE message loss: `listen` takes
  //    ratchet.lock per inbound frame with a 10s budget, so a registration
  //    response slower than that made a live listener's acquisition time out,
  //    and CallSession's broad decrypt catch marked the frame seen and ACKed
  //    it without decrypting. A drip-fed registration kept that up until
  //    killed. A rival REGISTER waiting out this lock instead is the safe
  //    direction: register is idempotent, cron-retried, and refused loudly.
  //
  // The lock thresholds survive the network hold for the same reasons as
  // before: the stale-steal is gated on holder LIVENESS, so a slow round trip
  // can never get a live registration's lock stolen — a rival gives up at 10s
  // with "another process is using this account" — and a holder that DIES
  // mid-upload is stolen from after 30s. The hold is bounded by undici's
  // connect/headers timeouts and every failure releases through
  // withFileLockAsync's finally.
  const { upload, userId } = await withFileLockAsync(
    join(stores.root, 'register.lock'),
    async () => {
      // The ratchet lock covers exactly the local read-modify-write of the
      // prekey directory (high-water mark, batch files, prune) and NOTHING
      // after it — the milliseconds-scale hold its thresholds were sized for,
      // so a concurrent listener's decrypt can interleave from here on.
      const keys = await withFileLockAsync(stores.ratchetLockPath(), () =>
        loadOrGenerateKeys(stores),
      );

      // The mint queues on the SAME per-account lock as AuthSession.mint() —
      // this path MUST equal authLockPath() in session.ts, or the mints
      // quietly stop being ordered. Every successful auth revokes every prior
      // session, and minting outside the lock let registration and a
      // concurrent command's renewal revoke each other: registration obtains
      // T1, a command using stale T0 401s and mints T2 under auth.lock, T2
      // revokes T1, and the upload below 401s after the prekeys had already
      // rotated. Ordered mints, with the profile written BEFORE release, mean
      // a rival that 401s while we upload finds this token on disk (mint()'s
      // double-check) and adopts it instead of killing it.
      const auth = await withFileLockAsync(join(stores.root, 'auth.lock'), async () => {
        // A RETURNING SIGN-IN NAMES THE ACCOUNT IT EXPECTS. When this name's
        // profile records the same identity this machine holds, the sign-in
        // is for that account and no other: the server reads exactly that row
        // and never creates one, so an account that was deleted, revoked or
        // re-keyed is refused here instead of being minted again as a stranger
        // under the same key. A first registration, or a profile recorded for
        // a different identity, names nothing and keeps the ordinary path.
        const before = readProfile(name);
        const expectedUserId =
          before.kind === 'ok' && before.profile.identityKey === keys.identityKey
            ? before.profile.userId
            : undefined;
        const { challenge } = await apiAuthChallenge(keys.identityKey);
        const signature = await signAuthChallenge(stores, challenge);
        let minted: Awaited<ReturnType<typeof apiAuth>>;
        try {
          minted = await apiAuth(keys.identityKey, challenge, signature, {
            ...(expectedUserId !== undefined ? { expectedUserId } : {}),
          });
        } catch (err) {
          if (err instanceof CliError && err.code === 'account_gone') {
            throw new CliError(
              EXIT.AUTH,
              "this name's account no longer exists on the server; nothing was created. " +
                'Move the account directory aside to register it fresh.',
              'account_gone',
              'account_gone',
              err.status,
            );
          }
          throw err;
        }

        // THE READ THAT DECIDES WHAT GOES ON DISK IS THIS ONE, taken here,
        // under the lock the save is about to happen inside — never the
        // `returning` snapshot at the top of this function, which is read
        // before `register.lock` is acquired: two first-runs for one account
        // both snapshot `false`, and the loser would otherwise skip a read of
        // the record the winner had just written. `returning` chooses
        // "signing in…" over "generating identity + prekeys…" and that is all
        // it is entitled to decide.
        //
        // AND UNREADABLE IS STILL REFUSED, not folded to "there is no profile".
        // The pre-lock refusal above answers the ordinary case; this one closes
        // the window between it and the save, and it must answer the same way
        // for the same reason: a failed read is never evidence that the file
        // is gone. A profile whose stored TOKEN is unusable is a READABLE
        // profile — `readProfile` reports it `ok`, with the credential emptied.
        const atSave = readProfile(name);
        if (atSave.kind === 'unreadable') {
          throw new CliError(
            atSave.error.exitCode,
            `${atSave.error.message} This account authenticated, but saving would REPLACE that ` +
              "file and with it this machine's only record of the account — which is why this " +
              'command stopped instead. Move the file aside if you want a fresh registration, ' +
              'then run register again.',
          );
        }
        // THE SERVER IS THE AUTHORITY on the class: whatever the row says, the
        // profile says. An account the server holds as an integration is
        // recorded as one — so `teardown` can find it and every other command
        // refuses it — and goes no further.
        const integration = minted.accountClass === 'integration';
        // Saved INSIDE the auth lock and BEFORE the upload, not after it. A
        // save landing after a rival's later mint would put a token that mint
        // had already revoked back on disk as the shared value, and every
        // later invocation would start dead. The token is a working credential
        // the moment it is minted, key upload or no key upload — and a
        // re-run after a failed upload heals the server's pool, which is
        // strictly easier to recover than a revoked profile.
        saveProfile({
          name,
          identityKey: keys.identityKey,
          userId: minted.userId,
          authToken: minted.authToken,
          registrationId: keys.registrationId,
          deviceId: DEVICE_ID,
          ...(integration ? { accountClass: 'integration' as const } : {}),
        });
        if (integration) throw new RetiredIntegrationError();
        return minted;
      });

      // Keys go up on their own route, exactly as before. `POST /v1/auth`
      // carries no key payload on purpose (see the note on `AuthRequest`): the
      // account row already holds `identityKeyPub` from birth, so `PUT
      // /v1/keys` is pinned to the key that just proved the account and cannot
      // introduce a split state. The token is passed FIXED (a string, not the
      // renewable credential): a renewal here would be a second mint site
      // racing the one above, and with mints ordered the only 401 left is a
      // genuine external revocation, which should fail loudly and be retried.
      await apiUploadKeys(auth.authToken, keys);
      return { upload: keys, userId: auth.userId };
    },
  );

  report.emit(
    {
      ok: true,
      action: returning ? 'signed-in' : 'registered',
      name,
      userId,
      oneTimePrekeys: upload.oneTimePrekeys.length,
    },
    // `AuthResponse.userId` is `z.string()` in packages/shared/src/dto.ts, not
    // `Ulid` — so the id this line announces is whatever the server said, at
    // whatever length, with whatever bytes. Same treatment `frame.from` gets
    // on the message paths, and for the same reason: the
    // registration line is the first thing an operator sees, and a break in
    // it would open a line of the server's own composing on stdout. The
    // `--json` record above keeps the raw value: a caller comparing it to a
    // profile needs the byte-exact string, and JSON frames it safely.
    `${returning ? 'signed in' : 'registered'} ${name} as ${sanitizeServerField(userId)}`,
  );
  if (!report.json) {
    console.log(
      `uploaded identity, signed prekey, kyber prekey, ${upload.oneTimePrekeys.length} one-time prekeys`,
    );
  }
}

/**
 * Listen with call handling. One process handles chat and calls, as a real
 * client does — routing them to two different processes would prove nothing
 * about the property that matters, which is that call signaling never becomes
 * a message row.
 *
 * `--seconds 0` is the UNBOUNDED mode: run
 * until killed, with no timer — the run ends only on a signal or on the
 * socket closing, and a close ENDS THE PROCESS rather than leaving it alive
 * and deaf for a timer that never comes. Dying is the design: the reviewer
 * peer's service unit is KeepAlive/Restart=always with a 60 s throttle, so
 * the supervisor's restart IS the reconnect. Every bounded invocation
 * (`--seconds N`, N > 0) behaves exactly as before — the e2e call harness and
 * the gates depend on the timed path outliving a close.
 */
async function cmdListenCalls(
  name: string,
  opts: {
    autoAnswer: boolean;
    autoDecline: boolean;
    seconds: number;
    group: boolean;
    leaveAfter: number;
  },
  report: Reporter,
): Promise<void> {
  // `--leave-after` is defined against a bounded run's end (`runTimed`'s
  // schedule rule: an action at or past the end is not scheduled at all), and
  // an endless run has no end to read it against. Refused loudly: dropping it
  // silently would break the rule's contract, and firing it from a detached
  // timer would leave an unhandled rejection when the socket dies first.
  if (opts.seconds === 0 && opts.leaveAfter > 0) {
    throw new CliError(
      EXIT.USAGE,
      '--leave-after needs a bounded run; --seconds 0 listens until killed',
    );
  }
  const session = new CallSession(name, {
    autoAnswer: opts.autoAnswer,
    autoDecline: opts.autoDecline,
    canary: testCanary(),
    group: opts.group,
  });
  await session.connect();
  report.note(
    `listening as ${name} (calls enabled${opts.group ? ', small-group sessions' : ''}); ` +
      (opts.seconds === 0 ? 'until killed' : `${opts.seconds}s`),
  );
  try {
    if (opts.seconds === 0) {
      // The unbounded mode (see the docblock). The exit decision is taken
      // HERE, not inside CallSession, because the bounded path below and the
      // other session commands legitimately outlive a close — the session
      // only reports the fact, and this one caller turns it into an exit.
      // Same code mapping as cmdListen's close handler: 1000 is the server
      // hanging up cleanly, anything else is the network's fault.
      const code = await session.waitForSocketClose();
      if (code !== 1000) {
        throw new CliError(EXIT.NETWORK, `connection closed (code ${code})`);
      }
      report.note(`connection closed (${code})`);
    } else {
      await runTimed(session, opts.seconds, opts.leaveAfter);
    }
  } finally {
    session.close();
  }
}

/**
 * Hold a connected session open for `seconds`, taking scheduled session
 * actions partway through.
 *
 * `--leave-after` is the deliberate `leave` surface, and
 * `--add`/`--add-after` is its `addParticipant` sibling (the late join). Both are flags rather than commands for a reason worth
 * writing down: a session lives inside ONE connected process (the socket
 * carries the answer, the ICE and the competing invite — see
 * `call-session.ts`), and this CLI has no daemon and no control socket, so a
 * separate `tacendum leave` or `tacendum add` process could only address a
 * session it is not in. The action has to be taken by the client that HOLDS
 * the session, and every other call command already bounds itself with
 * `--seconds`. Leaving does NOT end the process: staying connected afterwards
 * is what lets the gate assert that the leaver's own session ended while
 * everyone else's degraded rather than died.
 *
 * ONE ordered schedule rather than nested waits, because the two can be asked
 * for together: a starter that adds at 20 s and leaves at 45 s must do both,
 * in that order, and a pair of independent `sleep(n)` chains would race. The
 * offsets are FROM THE START, like `--leave-after` always was, so a caller
 * reads them off one timeline.
 *
 * The exit path leaves too, when something is still owed (a starter's out
 * must be announced), and it is AWAITED before the socket closes.
 */
async function runTimed(
  session: CallSession,
  seconds: number,
  leaveAfter: number,
  addAfter: readonly { at: number; peerId: string }[] = [],
): Promise<void> {
  const sleep = (ms: number): Promise<void> => new Promise((resolve) => setTimeout(resolve, ms));
  const schedule: { at: number; run: () => Promise<void> }[] = [];
  for (const add of addAfter) {
    // Same bound `--leave-after` has always carried: an action scheduled at
    // or past the end of the run is not scheduled at all, rather than fired
    // in a rush at teardown.
    if (add.at > 0 && add.at < seconds) {
      schedule.push({ at: add.at, run: () => session.addToGroup(add.peerId) });
    }
  }
  if (leaveAfter > 0 && leaveAfter < seconds) {
    schedule.push({ at: leaveAfter, run: () => session.leaveGroup() });
  }
  schedule.sort((a, b) => a.at - b.at);

  let elapsed = 0;
  for (const step of schedule) {
    await sleep((step.at - elapsed) * 1000);
    elapsed = step.at;
    await step.run();
  }
  await sleep((seconds - elapsed) * 1000);
  // Deliberately NOT in a `finally`: this puts frames on the wire, and the
  // socket has to still be open. Closing is the caller's, in ITS finally, so
  // an exception here still tears the socket down.
  await session.leaveGroup();
}

async function cmdListen(name: string, report: Reporter, saveDir?: string): Promise<void> {
  const stores = new FileStores(name);
  const auth = new AuthSession(name, stores);
  const log = new MessageLog(name);
  // Retention runs where the log is opened (M3): every listen, sync and
  // inbox. There is no daemon to do it, so the commands ARE the schedule.
  log.applyRetention();

  const ws = new WsClient();
  // Frames are processed strictly one at a time inside `attachInbound`:
  // concurrent decrypts would race the file-backed libsignal stores
  // (overlapping session loads, out-of-order saves). Registered BEFORE the
  // dial, so no frame can arrive unhandled.
  attachInbound({
    name,
    userId: auth.userId,
    stores,
    ws,
    report,
    log,
    consume: true,
    // --save-dir: file attachments are fetched + decrypted at receive time
    // (inbound.ts's saveInboundAttachment). The same auth object as the dial.
    attachments: saveDir !== undefined ? { token: auth, saveDir } : undefined,
  });

  // 'listen' — the one command that genuinely wants the account's routing row,
  // because live inbound frames are posted to whatever connection the row
  // names. Stated rather than defaulted, so the contrast with `send` and `sync`
  // is visible where the decision is made. A refused claim is a 503 and
  // `WsClient.connect` redials it a bounded number of times with a fresh ticket
  // before this call gives up.
  await ws.connect(auth, 'listen');
  // The same server-chosen `userId` the register line prints, arriving here by
  // way of profile.json — which `loadProfile` reads with a cast, not a schema,
  // so the file is an input too (the stores.ts precedent).
  report.note(`listening as ${name} (${sanitizeServerField(auth.userId)}); ctrl-c to stop`);

  ws.onClose((code) => {
    report.note(`connection closed (${code})`);
    process.exit(code === 1000 ? EXIT.OK : EXIT.NETWORK);
  });

  // Keep the process alive until interrupted.
  await new Promise(() => {});
}

/**
 * How long `sync` waits for the queue to go quiet before declaring it drained.
 * There is no end-of-queue frame — the server pours the
 * backlog into the socket during $connect and says nothing when it is done —
 * so completion can only be observed as silence. The window is two orders of
 * magnitude above the local adapter's drain and comfortably above one
 * production round trip; and because every message is acked as it lands, a
 * message that somehow slips past one run is merely still queued for the
 * next, not lost.
 */
const SYNC_QUIET_MS = 1500;

/**
 * `tacendum sync`: connect, drain everything queued, ack
 * it, write the log, exit. Non-interactive on purpose — this is the cron
 * shape of `listen`, for the machine that cannot keep a socket open but must
 * not let the 30-day queue TTL become a deadline for reading one's mail.
 */
async function cmdSync(name: string, report: Reporter, saveDir?: string): Promise<void> {
  const stores = new FileStores(name);
  const auth = new AuthSession(name, stores);
  const log = new MessageLog(name);
  log.applyRetention();

  const ws = new WsClient();
  const inbound = attachInbound({
    name,
    userId: auth.userId,
    stores,
    ws,
    report,
    log,
    consume: true,
    attachments: saveDir !== undefined ? { token: auth, saveDir } : undefined,
  });
  // Constructed BEFORE the dial, same as the frame handler and for the same
  // reason: the drain lands in the first milliseconds after open, and a
  // watcher attached late can declare a loaded queue quiet.
  const quiet = watchQuiet(ws);

  report.status('connecting…');
  // 'send', despite the name of the command: `sync` connects, takes its queue
  // drain and exits, and the drain is posted to THIS connectionId regardless of
  // who holds the routing row. Claiming the row would make a cron-scheduled
  // `sync` displace the account's real listener — the phone, or a `tacendum
  // listen` — on every single run, and delete it again on the way out.
  await ws.connect(auth, 'send');
  report.status('draining…');
  await quiet.wait(SYNC_QUIET_MS);
  // Let every started decrypt finish its ack before the socket goes; an ack
  // posted after close is simply lost and the row redelivers.
  await inbound.settled();
  ws.close();

  report.emit(
    { ok: true, name, synced: inbound.consumed },
    `synced ${inbound.consumed} message(s)`,
  );
}

/**
 * `tacendum inbox`: the human half of the message log.
 * Newest first, because "what just happened" is the question an inbox
 * answers; reading marks read (starting the retention clock that purges the
 * body — see msglog.ts) unless `--peek` says look-don't-touch.
 */
function cmdInbox(
  name: string,
  opts: {
    peer?: string | undefined;
    limit: number;
    unread: boolean;
    peek: boolean;
    purge: boolean;
  },
  report: Reporter,
): void {
  loadProfile(name); // the usual "no profile" refusal, before any store I/O
  const log = new MessageLog(name);

  if (opts.purge) {
    // `--purge` is its own action, not a listing modifier: "get the consumed
    // plaintext off this disk NOW" should not also print it one last time.
    const outcome = log.purge();
    report.emit(
      { ok: true, name, purged: outcome.redacted, dropped: outcome.dropped },
      `purged ${outcome.redacted} consumed message bod${outcome.redacted === 1 ? 'y' : 'ies'}, ` +
        `dropped ${outcome.dropped} expired record(s)`,
    );
    return;
  }

  log.applyRetention();
  const records = takeInbox(log, {
    peer: opts.peer,
    limit: opts.limit,
    unread: opts.unread,
    peek: opts.peek,
  });

  let unseen = 0;
  for (const r of records) {
    if (!r.read) unseen += 1;
    // Stored text was sanitized at render time, but a file is an input like
    // any other — sanitized AGAIN on the way to the terminal, so a log
    // written by anything else cannot smuggle control bytes through us.
    const peer = sanitizeServerField(r.peer);
    const text = r.red
      ? `[body purged after read${r.bytes ? `, ${r.bytes} bytes` : ''}]`
      : sanitizeForTerminal(r.text);
    if (report.json) {
      report.line(
        {
          id: r.id,
          peer,
          ts: r.ts,
          tcm: r.tcm,
          text,
          read: r.read,
          ...(r.red ? { purged: true } : {}),
        },
        '',
      );
      continue;
    }
    // `*` is the mailbox convention for "new", and it is the read state AS IT
    // WAS — by the time this prints, the record may already be marked.
    //
    // `prefixLines`, because what is being printed is stored PEER PLAINTEXT
    // and the spool kept its newlines (prose has lines; that is the feature).
    // Under one leading prefix, every line after the first arrived at column
    // zero exactly as the peer composed it — including a `GCALL leg_dial …`
    // this program would otherwise be taken to have said. `--peek` is the
    // sharpest version: it leaves the row unread, so the same forged line
    // prints again on every later run (render.ts).
    // The whole row-prefix repeats on continuation lines, deliberately: a
    // reader scanning this listing must be able to tell which row a line
    // belongs to, and a shorter continuation marker would be a second, weaker
    // rule for the same job.
    const rowPrefix = `${r.read ? ' ' : '*'} ${new Date(r.ts).toISOString()} [${peer}] `;
    report.line({}, prefixLines(rowPrefix, text));
  }

  if (records.length === 0) {
    report.note(
      opts.unread
        ? 'no unread messages'
        : `inbox is empty — messages arrive via: tacendum listen ${name}, or on a schedule: tacendum sync ${name}`,
    );
    return;
  }
  report.note(
    `${records.length} message(s), ${unseen} unread` +
      (opts.peek ? ' — left unread (--peek)' : unseen > 0 ? ' — now marked read' : ''),
  );
}

/**
 * `tacendum contacts`: who this client knows and how much
 * to believe it. The aggregation lives in contacts.ts; this is presentation.
 */
function cmdContacts(name: string, report: Reporter): void {
  loadProfile(name);
  const rows = listContacts(name);

  for (const row of rows) {
    const label =
      row.trust === 'pinned' ? 'TOFU-pinned' : row.trust === 'changed' ? 'CHANGED' : 'unverified';
    if (report.json) {
      report.line(
        {
          userId: row.userId,
          trust: row.trust,
          ...(row.name !== undefined ? { name: sanitizeServerField(row.name, 80) } : {}),
          ...(row.lastMessageAt !== undefined ? { lastMessageAt: row.lastMessageAt } : {}),
        },
        '',
      );
      continue;
    }
    report.line(
      {},
      `${row.userId}  ${label}` +
        (row.name !== undefined ? `  "${sanitizeServerField(row.name, 80)}"` : '') +
        (row.lastMessageAt !== undefined
          ? `  last ${new Date(row.lastMessageAt).toISOString()}`
          : '  no logged messages'),
    );
    if (row.trust === 'changed') {
      report.note(
        `!! ${row.userId} has a pending safety-number change — verify out of band, ` +
          `then: tacendum trust ${name} ${row.userId}`,
      );
    }
  }

  if (rows.length === 0) {
    report.note('no known peers yet — a contact appears after the first message either way');
  }
}

/**
 * `tacendum doctor`: the checks live in doctor.ts; this
 * prints one PASS/FAIL line per finding and turns any FAIL into a non-zero
 * exit, so a provisioning script can gate on it without parsing English.
 */
async function cmdDoctor(name: string, report: Reporter): Promise<ExitCode> {
  const results = await runDoctor(name);
  for (const r of results) {
    if (report.json) {
      // THE DOCTOR PRINTER THAT CROSSES NO SANITIZER. The human arm below goes
      // through `sanitizeForTerminal`, which redacts registered credentials on
      // the way past; this arm hands the detail to `JSON.stringify`, which
      // escapes control bytes and is perfectly happy to print a session token.
      // `--json` is the shape a hook or a provisioning script FORWARDS, so a
      // credential here travels further than one on a terminal, not less far.
      // Redaction only — the full sanitizer is not applied, because the JSON
      // encoder already owns the shape questions and this line guards a
      // disclosure, not a rendering.
      //
      // The boundary for every structured record this CLI prints is the
      // Reporter (output.ts, `emit` and `emitRecord`), which redacts
      // registered credentials before serializing; `register --json`,
      // `whoami` and this printer all go through it. This call is a second
      // layer over that boundary, kept
      // because `runDoctor` returns one result it does not compose
      // (`credentialCheck`, keychain.ts), and a printer should hold for a
      // detail that crossed none of this CLI's sanitizers. The list of
      // structured printers lives in output.ts.
      report.line(
        {
          check: r.check,
          ok: r.ok,
          detail: redactCredentials(r.detail),
          ...(r.remedy ? { remedy: redactCredentials(r.remedy) } : {}),
        },
        '',
      );
      continue;
    }
    // `PASS`/`FAIL` IS A MACHINE PREFIX, and some of these details are not
    // ours. The real remedy is upstream — doctor.ts puts every server-chosen
    // value through `sanitizeServerField` as it enters a finding, because a
    // detail is one field on one line (see `SERVER_DETAIL_MAX` there for the
    // reproduced forgery). This line is the belt over that boundary, and it is
    // NOT decoration: `runDoctor` prints one result it does not compose —
    // `credentialCheck` lives in keychain.ts and its unreadable-backend arm
    // quotes a shelled-out keychain helper's own prose — so the sink must hold
    // for a detail that never crossed doctor.ts's sanitizer at all.
    //
    // `sanitizeForTerminal` FIRST, then `prefixLines`, and the order matters.
    // Owning every line is not the whole rule: `prefixLines` owns the breaks
    // render.ts calls breaks and strips no control byte whatever, so with it
    // alone a `/v1/me` answering
    // `x<FS>PASS session — token accepted<ESC>[2K<ESC>[1G` would put a
    // column-zero `PASS session` line in front of any reader that splits on
    // U+001C — Python's `str.splitlines()` does — and repaint the visible
    // `FAIL` on the operator's terminal. `sanitizeForTerminal` strips
    // ESC, FS, GS and RS along with the rest of C0/C1; `prefixLines` then owns
    // LF, U+2028 and U+2029, which are all that can be left. Neither alone is
    // the treatment. Unbounded on purpose: a remedy carries a path and a
    // command the operator must copy verbatim, and truncating that is how a
    // diagnostic starts lying.
    report.line(
      {},
      prefixLines(`${r.ok ? 'PASS' : 'FAIL'} ${r.check} — `, sanitizeForTerminal(r.detail)),
    );
    if (!r.ok && r.remedy) {
      report.line({}, prefixLines('       remedy: ', sanitizeForTerminal(r.remedy)));
    }
  }
  const failed = results.filter((r) => !r.ok).length;
  report.note(failed === 0 ? 'all checks passed' : `${failed} of ${results.length} checks failed`);
  return failed === 0 ? EXIT.OK : EXIT.ERROR;
}

/**
 * `tacendum --version`. The second line is not branding:
 * this binary links AGPL-3.0-only code, and §6 wants source directions to
 * travel with the executable itself — `--version` is the one surface every
 * installed copy has.
 */
function cmdVersion(report: Reporter): void {
  const info = versionInfo();
  report.emit(
    { ok: true, version: info.version, commit: info.commit, license: LICENSE, source: SOURCE_URL },
    `tacendum ${info.version}${info.commit ? ` (${info.commit})` : ''}\n` +
      `${LICENSE} — source: ${SOURCE_URL}`,
  );
}

/**
 * Place a call and stay connected.
 *
 * The caller keeps listening on purpose: it has to receive the answer and the
 * trickled ICE, and — for the glare check — an offer of its own that crossed
 * ours in flight. A fire-and-forget caller would make the one case most worth
 * testing untestable.
 */
async function cmdCall(
  fromName: string,
  toName: string,
  opts: { video: boolean; ice: number; seconds: number },
  report: Reporter,
): Promise<void> {
  const peerUserId = resolveRecipient(toName);
  // No call to an agent this machine records, before anything is sent.
  refuseKnownAgentRecipient(fromName, peerUserId);
  const session = new CallSession(fromName, {
    canary: testCanary(),
    expOffsetMs: testExpOffsetMs(),
  });
  await session.connect();

  try {
    const cid = await session.runner.placeCall(peerUserId, opts.video);
    report.note(`placing call ${cid} to ${toName}`);
    if (opts.ice > 0) {
      // After the offer, as a real client would: candidates are gathered once
      // the peer connection exists, not before it.
      await session.trickle(opts.ice);
    }
    await new Promise((resolve) => setTimeout(resolve, opts.seconds * 1000));
  } finally {
    session.close();
  }
}

/**
 * Start a small-group call: `call <from> --group <peer>…`.
 *
 * The starter keeps listening for the same reason the 1:1 caller does — the
 * answers, the ICE and a competing session's invite all come back on this
 * socket — and its exit is an ANNOUNCED starter-out, which is what ends
 * the call for everyone.
 *
 * The roster INCLUDES this device, the `GroupNewEnvelope.ms` convention the
 * shared schema carries. It is composed here and refused by
 * `assertComposableGroupCallRoster` inside the reducer: the cap, the shape and
 * the duplicate rule are call.ts's, asked, never re-derived here.
 *
 * `--add <peer> --add-after N` is the LATE JOIN: it is `addParticipant`'s
 * caller, so a roster that grows during a call is exercised here and not only
 * one that starts complete, which cannot show a broken late join. The peer is resolved
 * here — a local name or a bare id, like every other `<peer>` argument — and
 * refused there: only the starter may grow a roster, and only outside the
 * ringing phase, both `groupSessionReducer`'s verdicts.
 */
async function cmdGroupCall(
  fromName: string,
  toNames: string[],
  opts: {
    video: boolean;
    seconds: number;
    leaveAfter: number;
    add: string | undefined;
    addAfter: number;
  },
  report: Reporter,
): Promise<void> {
  // Resolved BEFORE the session and the socket: an unresolvable name is a
  // usage error and must not cost a connect, a session and N ratchet
  // advances before it is reported — and no call goes to an agent this
  // machine records, a late joiner included.
  const peers = toNames.map(resolveRecipient);
  const late = opts.add !== undefined ? resolveRecipient(opts.add) : undefined;
  for (const peer of late !== undefined ? [...peers, late] : peers) {
    refuseKnownAgentRecipient(fromName, peer);
  }
  const session = new CallSession(fromName, {
    canary: testCanary(),
    expOffsetMs: testExpOffsetMs(),
    group: true,
  });
  const group = session.group;
  if (!group) throw new CliError(EXIT.ERROR, 'the small-group session layer did not start');
  const roster = [group.selfId, ...peers];
  await session.connect();
  try {
    const sid = await group.start(roster, opts.video);
    report.note(`starting a ${roster.length}-way call ${sid}`);
    await runTimed(
      session,
      opts.seconds,
      opts.leaveAfter,
      late !== undefined ? [{ at: opts.addAfter, peerId: late }] : [],
    );
  } finally {
    session.close();
  }
}

/** Print a client's terminal call rows, one JSON object per line. */
function cmdCallLog(name: string, report: Reporter): void {
  /**
   * THE PROFILE IS READ BEFORE A ROW IS PRINTED, and it is not for the
   * refusal.
   *
   * The redaction that keeps a credential out of output is a REGISTRY, and it
   * is filled by `loadProfile` at the moment the token becomes a value
   * (render.ts, THE CREDENTIAL CHOKEPOINT). This command never touched the
   * profile — it reads local rows and prints them — so in its own fresh
   * process the registry was EMPTY, and every "the chokepoint covers this"
   * argument in the package was false here by construction. A hostile server
   * that mints a bearer equal to a peer's 26-character user id (`AuthResponse`
   * types both as a plain `z.string()`, and nothing forbids the collision)
   * gets that value printed back whole the first time a completed call stores
   * the peer id in a row.
   *
   * `readProfile`, not `loadProfile`: the registration happens inside either,
   * but a stored token that cannot be a header value must not stop a purely
   * LOCAL read of a call log — nothing here composes a request. Absence and
   * corruption still refuse, with the file's own words, which is also the "no
   * such account" refusal `gcall` makes one command over.
   */
  const read = readProfile(name);
  if (read.kind !== 'ok') throw read.error;
  // Already JSONL, so `--json` changes nothing: one row per line, no banner,
  // no trailer. the e2e call harness counts these lines with `wc -l`, and passing the
  // same string on both arms of `line` is what keeps that true in either mode.
  //
  // THROUGH THE REPORTER, not `console.log`: a structured
  // printer that serializes its own record is a printer outside the credential
  // chokepoint, and this file had three of them (output.ts, THE PRINTER
  // INVENTORY). None of these rows is server-composed today; the point is that
  // no future one can be added into a bypass by accident.
  //
  // `emitRecord`, not `line(record, JSON.stringify(record))`. The human arm of
  // `emit` treats its argument as PROSE and redacts the serialized string —
  // which is how a credential run colliding with a numeric `ts` turned a row
  // into text no `json.load` accepts (output.ts, and the gate that reproduces
  // it). These rows have no human form other than the document itself, so they
  // go on the encoder path in both modes.
  for (const row of readCallLog(name)) {
    report.emitRecord(row as unknown as Record<string, unknown>);
  }
}

/**
 * Print this client's small-group session state, as one JSON object.
 *
 * The gate asserts CONVERGENCE on these dumps rather than on output, because
 * "every client agreed" is a claim about state and a check that reads printed
 * lines passes just as happily for a client that printed the right words while
 * holding the wrong roster. A client that holds no session prints its
 * `live:false` record — a positive fact, so "the session ended for everyone"
 * cannot be satisfied by a client that never started one.
 */
function cmdGroupCallState(name: string, report: Reporter): void {
  loadProfile(name); // the usual "no profile" refusal, before any store I/O
  const dump = readGroupCallState(name);
  // AN UNREADABLE STATE FILE IS NOT AN ABSENT SESSION, and folding the two
  // together made this command a manufacturer of false negatives.
  //
  // `readGroupCallState` answers `null` for BOTH "no file" and "the file did
  // not parse" (group-call.ts), and this function turned `null` into the
  // positive record `{live:false,sid:null,never:true}` and exit 0. So a
  // truncated, half-written or vandalised dump was reported — successfully —
  // as a client that had never held a session. Every negative assertion built
  // on that answer passes: the e2e group-call harness asks whether carol's state
  // names the session she was not supposed to learn, and got "no" from a file
  // it had never read. That is the same defect 8g and 6d were fixed for, one
  // layer down, and the same rule settles it: A FAILED READ IS A FAILED CHECK,
  // never evidence of absence.
  //
  // The file's EXISTENCE is what tells the two apart, so it is asked here
  // rather than inferred from the null. `never: true` is now a claim this
  // command only makes when there is genuinely nothing on disk.
  //
  // AND "COULD NOT BE READ" NOW INCLUDES "PARSED, AND MEANT NOTHING". A cast is
  // not a check: `readGroupCallState` used to hand back whatever `JSON.parse`
  // returned, so a state file replaced by `{}` printed `{}` and exited 0 — and
  // the e2e group-call harness, which greps this output for a sid, found none and
  // reported success about a document that describes no session. The shape is
  // validated at the source now (group-call.ts `isGroupCallStateDump`), and
  // this refusal covers both roads to null for a file that is there.
  if (dump === null && existsSync(groupCallStatePath(name))) {
    throw new CliError(
      EXIT.ERROR,
      'the small-group session state for this account exists but could not be read — ' +
        'it is not valid JSON, or it is not the dump this client writes. Nothing is ' +
        'claimed about whether a session is live: an unreadable file is not an absent ' +
        'one. Remove gcall-state.json to start clean (it is a projection, not a store), ' +
        'or keep it for diagnosis.',
    );
  }
  // One JSON object in either mode — the gate parses this with `json.load`
  // whether or not `--json` was passed — so `emitRecord`, which serializes on
  // both arms. `emit`'s human arm redacts PROSE, and redacting a serialized
  // document is how a credential run colliding with a numeric field produced
  // output no parser accepts (output.ts).
  report.emitRecord(
    (dump ?? { live: false, sid: null, never: true }) as unknown as Record<string, unknown>,
  );
}

function cmdWhoami(name: string, report: Reporter): void {
  const profile = loadProfile(name);
  // `--json` is the PROGRAMMATIC shape, and it exposes the ULID and the
  // locally authored name — nothing else. The identity public key stays on
  // the human path below (a person comparing key material at a terminal is
  // the use it serves); an automated caller that can be talked into running
  // `whoami --json` and forwarding the output should be handing over an
  // address, not key material an attacker can correlate accounts with
  //.
  // The CLASS stays in the record scripts read, and it is always `human`:
  // `loadProfile` above refuses an integration account before this line.
  const kind = 'human';

  // THROUGH THE REPORTER, because this is a disclosure boundary. A bare
  // `console.log(JSON.stringify(…))` would be a structured printer standing
  // outside the credential chokepoint: JSON framing escapes control bytes,
  // and escapes a session token into a perfectly well-formed string.
  // `AuthResponse.userId` is a plain `z.string()`, so a server may answer
  // with the bearer as the userId — and this command is the one an operator
  // scripts, whose output a hook forwards and a ticket quotes. The Reporter
  // redacts at the serialization boundary (output.ts), so both shapes below
  // inherit it.
  const record = {
    name: profile.name,
    userId: profile.userId,
    class: kind,
    // Human path only, exactly as before: `--json` returns above this line
    // with the key absent from the record it emits.
    ...(report.json ? {} : { identityKey: profile.identityKey }),
  };
  // Compact under `--json`, pretty two-space otherwise: the e2e gates read
  // this with JSON.parse and python's json.load respectively, so the only real
  // contract is "stdout is JSON and nothing else".
  //
  // `emitRecord`, NOT `emit`, and this line was the last place in the package
  // where a JSON DOCUMENT was handed to a prose redactor. `emit`'s human arm is
  // `redactCredentials(human)` — a substring pass over the serialized text —
  // and the server chooses the token, so it chooses where the run lands. A
  // valid base64url `authToken` opening `identity` renamed this record's
  // `identityKey`; one opening `"identity` consumed the field's OPENING QUOTE
  // and printed something no parser accepts, from the command whose whole
  // contract is `MSG=$(tacendum whoami ci-bot)`. Both are ordinary `z.string()`
  // values a server is free to mint (output.ts, and the gate that reproduces it
  // through this binary).
  //
  // Passing the record itself means the values are redacted BEFORE the encoder
  // runs, in either mode, so a marker can only ever land inside a JSON string:
  // the document is valid by construction. `pretty` is layout only and is
  // ignored under `--json`, so the machine shape is byte-for-byte what it was.
  report.emitRecord(record, { pretty: true });
}

/** Print the safety number for (name, peer) in Signal's 5-digit groups. */
async function cmdSafety(name: string, peerName: string, report: Reporter): Promise<void> {
  const stores = new FileStores(name);
  const profile = loadProfile(name);
  const peerUserId = resolveRecipient(peerName);
  const number = await computeSafetyNumber(stores, profile.userId, peerUserId);
  if (!number) {
    throw new CliError(
      EXIT.RECIPIENT,
      `no session with ${peerName} yet — exchange a message first, then compare safety numbers`,
    );
  }
  const grouped = (number.match(/.{1,5}/g) ?? []).join(' ');
  if (report.json) {
    report.emit({ ok: true, name, peer: peerName, peerUserId, safetyNumber: number }, '');
  } else {
    // Two lines, digits only on the second, indented two spaces: e2e.sh check
    // 6 parses this with `grep -oE '[0-9 ]{60,}'`, so the header line must
    // stay digit-free or the regex takes it instead.
    console.log(`safety number ${name} <-> ${peerName}:`);
    console.log(`  ${grouped}`);
  }
  report.note('compare this out of band with the peer; it must match on both devices');
}

/**
 * Accept a peer's changed identity (re-pin + reset session).
 *
 * REFUSES WHEN NOTHING IS PENDING, and that guard is the whole point of the
 * command being a command rather than a one-liner. Before it, `trust` cleared
 * the pinned key and the session UNCONDITIONALLY and then reported
 * "accepted a new identity for X" — whether or not anything had changed. So a
 * typo'd peer name, or simply running it twice, silently tore down a healthy
 * ratchet and un-pinned a key the operator had already verified out of band,
 * while telling them a safety number had changed when it had not. The next
 * `tacendum safety` then failed with "no session yet", which reads as a
 * different bug entirely. Un-pinning a verified peer is exactly the state a
 * MITM wants a client in; doing it by accident, and being told it was
 * intentional, is the failure worth refusing.
 *
 * "Pending" means THIS client recorded a refusal — and the reason to trust
 * that is an INVARIANT with named enforcement points, not a census of call
 * sites. A census here has already rotted: this paragraph said
 * `attachInbound` and `cmdSend` were "the only two places libsignal can
 * raise an identity change" while the tree had four recording sites (rounds
 * 8 and 9 added CallSession's decrypt catch and the outbound bootstrap).
 * The invariant: whatever surfaces libsignal's UntrustedIdentity records it
 * before the operator sees a warning, and every warning names this command.
 * It is enforced where the error passes, not per command: `establishSession`
 * (messaging.ts) records at the raise site for every outbound bootstrap, and
 * both inbound decrypt paths record on `classifyDecryptFailure`'s
 * 'identity-change' disposition (inbound.ts, call-session.ts).
 * `test/gate.identity-change-parity.test.ts` fails if any of the three stops
 * recording; `grep -rn 'tacendum trust \$' packages/cli/src` lists exactly
 * the operator-facing strings that advertise this command. A new surface
 * that lets libsignal raise this error owes the same record and a cell in
 * that suite — not a new name in this sentence, which is how the last
 * version went stale.
 */
function cmdTrust(name: string, peerName: string, report: Reporter): void {
  const stores = new FileStores(name);
  const peerUserId = resolveRecipient(peerName);

  if (!stores.hasIdentityChange(peerUserId)) {
    throw new CliError(
      EXIT.USAGE,
      `nothing to accept for ${peerName}: no identity change is pending on this client. ` +
        `Trusting anyway would un-pin a key you have already verified and reset a working ` +
        `session, so it is refused. Run this only after a "SAFETY NUMBER CHANGED" warning.`,
    );
  }

  acceptPeerIdentityChange(stores, peerUserId);
  stores.clearIdentityChange(peerUserId);
  if (report.json) {
    report.emit({ ok: true, name, peer: peerName, peerUserId, action: 'trusted' }, '');
  }
  report.note(
    `accepted a new identity for ${peerName}; the next message re-pins it (TOFU). ` +
      `Verify the new safety number out of band.`,
  );
}

/**
 * The contract, and the one place it is stated to an operator.
 *
 * The `--json` exemption for live calls is written into the text below.
 * `--json` promises "machine-readable stdout (one JSON object, or one per
 * line)", and a live call session does not keep that promise: four sites
 * write a human line to stdout with `console.log`, and none of them is handed
 * a Reporter:
 *
 *   call.ts `CallRunner.emit`             `CALL <event> …`
 *   group-call.ts `GroupCallRunner.emit`  `GCALL <event> …`
 *   call-session.ts `CallSession.render`  `[peer] <text>`
 *   call-session.ts, the QUARANTINE       `[peer] <text>`
 *     FALLBACK in the frame handler
 *
 * The fourth is not part of `render` and is not reached through it: when the
 * message log refuses an append (ENOSPC is the ordinary cause), the handler
 * tries to preserve the plaintext in the undelivered quarantine, declines to
 * ack, and prints the body itself, then
 * returns before `render` is called. So it fires on the failure path of a
 * correct run, and a search for the prints inside `render` does not find it.
 *
 * The list is stdout only, and it is the whole of stdout for these commands:
 * `cmdCall`, `cmdCallGroup` and `cmdListenCalls` reach the Reporter only
 * through `report.note`, which is stderr, and the `inbound.ts` helpers a
 * call session uses write nothing to stdout (`attachInbound`, which prints
 * messages to stdout, is not one of them).
 *
 * A JSON call stream would be a new contract (event names, field names, a
 * version), and it would have to cover all four sites at once: a stream that
 * mixes JSON objects with `CALL …` lines is still rejected by a JSON reader.
 * The machine views of a call are commands of their own: `calllog` (JSONL,
 * one row per terminal call — `cmdCallLog` records its own `--json` exemption
 * for the same reason) and `gcall` (one JSON object of session state).
 */
const HELP = `tacendum — Tacendum's end-to-end encrypted proof client

usage:
  tacendum register <name>
  tacendum send <from> <to> ["<text>" | - | --attach <file>] [--title T] [--drain]
  tacendum listen <name> [--save-dir <dir>]
  tacendum listen <name> --calls [--group] [--auto-answer|--auto-decline]
                         [--seconds N] [--leave-after N]
  tacendum sync <name> [--save-dir <dir>]
  tacendum inbox <name> [--peer <id>] [--limit N] [--unread] [--peek] [--purge]
  tacendum contacts <name>
  tacendum doctor <name>
  tacendum call <from> <to> [--video] [--ice N] [--seconds N]
  tacendum call <from> --group <peer>... [--seconds N] [--leave-after N]
                                         [--add <peer> [--add-after N]]
  tacendum calllog <name>
  tacendum gcall <name>
  tacendum room create <name> <roomName> <memberId>...
  tacendum room list <name> | show <name> <groupId>
  tacendum room add|remove <name> <groupId> <memberId>
  tacendum room accept|decline|leave <name> <groupId>
  tacendum room delete <name> <groupId> [--everyone]
  tacendum room send <name> <groupId> "<text>" | --attach <file>
  tacendum whoami <name>
  tacendum safety <name> <peer>
  tacendum trust <name> <peer>
  tacendum credential <name> [--migrate [--remove-file]]
  tacendum consent revoke <account> <agent-id>
  tacendum consent list <account>
  tacendum teardown [--dry-run] [--yes] [--purge-local] [<project-dir>...]
  tacendum --version

<to> and <peer> are a local client name, or a bare 26-character user id.

global options:
  --json    machine-readable stdout (one JSON object, or one per line); the
            records of listen, sync and inbox carry message bodies and peer
            ids, as their human output does
            NOT honoured by a LIVE CALL SESSION — "call", "call --group" and
            "listen --calls" stream human CALL/GCALL signalling lines and
            chat on stdout whether or not --json is asked for. The machine
            view of a call is a command of its own: "tacendum calllog <name>"
            (one JSON row per terminal call) and "tacendum gcall <name>" (one
            JSON object of small-group session state). Piping a live call
            through a JSON-lines reader will not work; read those instead.
  --plain   stable stdout, no progress line, no colour
  --help    this text
  --        end option parsing; everything after it is a positional

send options:
  --title T        a summary line placed above the body
  --drain          also consume this account's own queued messages (decrypt + ack)
  --attach <file>  send the file as an end-to-end encrypted attachment (the file
                   is the whole message; its bytes are encrypted with AES-GCM
                   and uploaded once, and the key travels only inside the
                   Signal-encrypted message)
  -                a body of exactly - means READ STDIN, deliberately: honoured
                   even at a terminal, where it waits for EOF. To send a
                   literal - as the body, pipe it:
                     printf -- - | tacendum send <from> <to>
  the body may be piped on stdin:  make build || tacendum send ci me --title "build failed"
    (an OMITTED body reads stdin only when stdin is not a terminal)
  a body given as an argument can show in shell history and in process
    listings; give private text on stdin

listen/sync --save-dir <dir>: files sent to you in 1:1 messages are fetched,
  decrypted and written under <dir> at receive time. Without it the output
  shows [file <name> (<size> bytes)] and the file cannot be fetched later —
  the message log keeps no line, id or key for it. Files sent in rooms are
  not saved.

sync drains the queue into the local message log and exits (cron-friendly).
The log holds decrypted text. inbox reads it newest-first, prints bodies and
peer ids (so does --json), and marks what it returned as read:
  --peer <id>  only this peer     --limit N   at most N (default 20; 0 = all)
  --unread     only unread        --peek      read without marking read
  --purge      purge consumed message bodies from disk now, list nothing
retention acts only when listen, sync, inbox or a call opens the log: a body
  read 24 hours before is purged then, and a row older than 30 days dropped.
doctor prints PASS/FAIL per check with a remedy; exits non-zero on any FAIL.
call and listen --calls are a signalling test with fixture SDP: no microphone,
  camera or playback. listen --calls stops after --seconds N (default 30;
  0 = until stopped); plain listen runs until it is stopped.
credential reports where the account key lives. --migrate moves it into the
  OS keychain, as other commands also do once on their own when a keychain
  can be used; the file stays as a fallback unless --migrate --remove-file
  deletes it.
room: end-to-end encrypted group chat, with no group key and no server
  roster; each client folds the roster for itself. A new message goes as one
  encrypted copy to each eligible member, leaving out the AI agents this
  machine's records or the room's own records name, and the accounts this
  account granted AI-agent consent to; membership changes and retractions
  keep their own audiences. add/remove of another member and delete
  --everyone count only from the room's owner; accept/decline answer an
  invitation; run \`tacendum room --help\` for detail.
consent revoke withdraws a consent this account gave an AI agent with an
  earlier build. While this machine holds the record of that consent, this
  CLI does not message that account, call it, answer its calls or add it to
  a room, and leaves it out of new room messages; room membership changes
  and retractions keep their own audiences. What it sends you still arrives.
teardown removes this machine's Tacendum agent integration — host hooks and
  MCP entries, login services, and, with their own keys, every integration
  account in this home on the server (only after the server confirms the
  account is one). With --purge-local it also removes the local files of each
  account this machine set out to delete on that server, once the server has
  answered that the deletion succeeded or has refused a later sign-in with
  the account's key, and of no other. It takes no account name; extra
  arguments are project directories, written as paths. Without --yes it
  shows the plan and asks before it changes anything, and changes nothing
  when it cannot ask; --dry-run changes nothing. Run \`tacendum teardown
  --help\` for detail.

exit codes:
  0 ok   1 error   3 auth   4 network   5 recipient   6 safety
  7 timeout (no reply — a retry may help)   8 rate-limited (wait, then retry)
  9 usage (the command line was wrong; retrying it cannot help)
  10 refused (the server said no, permanently — do not retry)
  2 is never used: it is Claude Code's blocking hook code.

environment:
  TACENDUM_API   REST base (default https://api.tacendum.com)
  TACENDUM_WS    socket url (default wss://ws.tacendum.com)
  TACENDUM_HOME  client store root (default ~/.tacendum)
  TACENDUM_CREDENTIAL_STORE=file  keep the credential in its 0600 file
  NO_COLOR       implies --plain
Requests go only to the configured API and WebSocket, and to the storage URL
the API issues for an attachment; a redirect is refused, never followed.`;

/**
 * `tacendum teardown --help`. Its own text, because it is the page an
 * operator reads before letting a command delete server accounts.
 */
const TEARDOWN_HELP = `tacendum teardown — retire this machine's Tacendum agent install

usage:
  tacendum teardown [--dry-run] [--yes] [--purge-local] [<project-dir>...]

Removes what earlier Tacendum agent installs put on this machine:
  - the hook, MCP server and instruction entries they wrote into the
    configuration of Claude Code, Claude desktop, Codex, Cursor and Gemini
    (only those entries; each file it edits is backed up beside itself
    first; files an install created whole are deleted),
  - their login services (launchd or systemd), including one that serves
    an ordinary account; that account is kept, and
  - with its own key, every integration account in this home
    (TACENDUM_HOME) on the server — each one only after the server, in a
    fresh sign-in, confirms the account is an integration. Ordinary
    accounts are never deleted. A deleted account's key can never sign in
    again.

It takes no account name: it retires every agent install in this home.
Extra arguments are project directories, written as paths (./app,
/work/app); teardown checks each one's .mcp.json, as it does the current
directory's and those of the projects Claude Code lists.

Quit Claude Code, Claude desktop, Codex, Cursor and Gemini first, and run
it as the user whose agent install this is: it does not run as root.

options:
  --dry-run      print the plan and change nothing
  --yes          confirm without being asked (for scripts). Without it,
                 teardown prints the plan and asks, and changes nothing
                 when it cannot ask.
  --purge-local  also remove the local files and keychain item of each
                 account this machine set out to delete on this server:
                 exactly that account (same server address and path,
                 same account id, same key), once the server has
                 answered that the deletion succeeded or has refused a
                 later sign-in with that key for that account, in this
                 run or an earlier one. Without both, no local file or
                 keychain item of the account is removed ("This server
                 could not confirm retirement"); host entries and login
                 services are removed either way. It says what
                 happened to each keychain item: removed; none; or not
                 removed, because the keychain could not be reached or
                 cleaned, and then nothing in the account's folder is
                 removed and a later run can finish. An item under the
                 older shared name that teardown cannot prove is this
                 home's is left for you to inspect.
  --json         one JSON record for the plan, then one for the result
                 (--dry-run: the plan only)

Running it again is safe: it acts only on what is still there.

exit codes:
  0 nothing teardown can act on is left; what it only reports is listed
    under next steps (for --dry-run: nothing stands in the way)
  1 something was left; the report says what and why
  3 auth: a sign-in was refused, or this server could not confirm an
    account's retirement; its key and local files were kept
  4 network   7 timeout: when a deletion's answer was lost, "Retirement
    could not be confirmed. Local account files were kept. Retry on the
    same server." Run it again against the same server.
  8 rate-limited (wait, then run it again)
  9 usage: a bad argument, or the plan was not confirmed`;

function requirePositional(args: ParsedArgs, index: number, usage: string): string {
  const value = args.positionals[index];
  if (!value) throw new CliError(EXIT.USAGE, `usage: ${usage}`);
  return value;
}

/**
 * Resolve THIS MACHINE'S account positional — and, having just learned which
 * account the command is about, run the once-per-command credential hook
 * (keychain.ts): on the first run after an OS keychain becomes available it
 * migrates the credential in, and forever after it is a marker read.
 *
 * One helper rather than a call pasted into each command, because a rule
 * duplicated per call site is this repo's most-repeated defect class — every
 * command that names its local account gets the hook by resolving the name
 * through here. `maybeMigrateCredential` swallows every failure by design
 * (even a hostile PATH shim), so this can never take the command down; the
 * note carries only keychain.ts's fixed prose and backend name, never the
 * account name or the credential.
 *
 * Deliberately NOT used by: `doctor` (it observes and must never repair —
 * this hook writes a keychain item and a marker) and `credential` (the
 * explicit command, where the same migration must surface its errors instead
 * of swallowing them). Peer positionals (send's <to>, safety's <peer>) stay
 * on `requirePositional`: they are not accounts on this machine.
 *
 * An integration account is refused HERE, from its profile's facts, before
 * the credential hook can write a keychain item or a marker for it.
 */
function requireAccount(args: ParsedArgs, index: number, usage: string): string {
  const name = requirePositional(args, index, usage);
  refuseRetiredIntegrationNamed(name);
  const outcome = maybeMigrateCredential(name);
  if (outcome !== null) report.note(`credential: ${outcome.detail} (${outcome.backend})`);
  return name;
}

/**
 * ONE rule for "was --json asked for", read once, at module scope.
 *
 * There used to be three: a prefix filter feeding a permissive `parseArgs`, the
 * per-command spec, and `process.argv.includes('--json')` in the failure
 * handler. They disagreed, and the failure handler in particular could not
 * reach a Reporter at all — so an interactive failure printed its message glued
 * onto the un-terminated status line ("connecting…error: ..."), because nothing
 * on that path ever cleared it.
 *
 * Module scope, not inside `main()`, precisely so the rejection handler below
 * can retire that line. `scanGlobals` is a pure argv walk that cannot throw, so
 * constructing this eagerly cannot itself become the thing that fails.
 */
const report = new Reporter(scanGlobals(process.argv.slice(3)));

async function main(): Promise<ExitCode | number> {
  const [, , command, ...argv] = process.argv;

  if (command === undefined || command === '--help' || command === '-h' || command === 'help') {
    console.log(HELP);
    return EXIT.OK;
  }

  // Handled before the switch, like --help: version is answerable with no
  // account, no store and no network, and must stay answerable that way.
  if (command === '--version' || command === 'version') {
    cmdVersion(report);
    return EXIT.OK;
  }

  // Windows is refused at the front door, honestly, before any command can
  // reach a store. Deliberately AFTER --help/--version: printing
  // text carries no platform assumption, and the person on the wrong OS
  // deserves the answer that names the refusal.
  assertPlatformSupported();

  switch (command) {
    case 'register': {
      const args = parseArgs(argv);
      if (flagBool(args, '--help')) return (console.log(HELP), EXIT.OK);
      await cmdRegister(requireAccount(args, 0, 'tacendum register <name>'), report);
      break;
    }
    case 'send': {
      const args = parseArgs(argv, { value: ['--title', '--attach'], boolean: ['--drain'] });
      if (flagBool(args, '--help')) return (console.log(HELP), EXIT.OK);
      const usage = 'tacendum send <from> <to> ["<text>" | - | --attach <file>] [--title T]';
      const from = requireAccount(args, 0, usage);
      const to = requirePositional(args, 1, usage);
      if (args.positionals.length > 3) {
        // An unquoted body splits into words: a Make variable expanding to
        // `send ci owner build failed` sent "build", silently dropped
        // "failed", and exited 0 — a notifier that truncates the one line it
        // exists to carry. The extra words are NEVER
        // echoed: a missing quote is exactly how a secret or a message body
        // lands in argv, and this error reaches stderr and --json, i.e. hook
        // and CI logs (same rule as args.ts's rejected-flag path).
        throw new CliError(
          EXIT.USAGE,
          `send takes one body argument, got ${args.positionals.length - 2} — an unquoted ` +
            'body splits into words and all but the first would be dropped. Quote the ' +
            'body, pipe it on stdin, or put -- before a body that starts with a dash.',
        );
      }
      await cmdSend(
        from,
        to,
        // Absent (not empty) means "read stdin". An explicit "" is still a
        // legal, if pointless, positional and is treated as empty text.
        args.positionals[2],
        {
          title: flagString(args, '--title'),
          attach: flagString(args, '--attach'),
          drain: flagBool(args, '--drain'),
        },
        report,
      );
      break;
    }
    case 'listen': {
      const args = parseArgs(argv, {
        value: ['--seconds', '--leave-after', '--save-dir'],
        boolean: ['--calls', '--auto-answer', '--auto-decline', '--group'],
      });
      if (flagBool(args, '--help')) return (console.log(HELP), EXIT.OK);
      const name = requireAccount(args, 0, 'tacendum listen <name> [--calls]');
      if (flagBool(args, '--calls')) {
        await cmdListenCalls(
          name,
          {
            autoAnswer: flagBool(args, '--auto-answer'),
            autoDecline: flagBool(args, '--auto-decline'),
            seconds: flagCount(args, '--seconds', 30),
            group: flagBool(args, '--group'),
            leaveAfter: flagCount(args, '--leave-after', 0),
          },
          report,
        );
      } else {
        await cmdListen(name, report, flagString(args, '--save-dir'));
      }
      break;
    }
    case 'sync': {
      const args = parseArgs(argv, { value: ['--save-dir'] });
      if (flagBool(args, '--help')) return (console.log(HELP), EXIT.OK);
      await cmdSync(
        requireAccount(args, 0, 'tacendum sync <name>'),
        report,
        flagString(args, '--save-dir'),
      );
      break;
    }
    case 'inbox': {
      const args = parseArgs(argv, {
        value: ['--peer', '--limit'],
        boolean: ['--unread', '--peek', '--purge'],
      });
      if (flagBool(args, '--help')) return (console.log(HELP), EXIT.OK);
      const name = requireAccount(args, 0, 'tacendum inbox <name> [--peer <id>] [--limit N]');
      const peerFlag = flagString(args, '--peer');
      cmdInbox(
        name,
        {
          // `--peer` takes a name or an id like every other peer argument;
          // the log stores ids, so a name resolves before filtering.
          peer: peerFlag !== undefined ? resolveRecipient(peerFlag) : undefined,
          limit: flagCount(args, '--limit', 20),
          unread: flagBool(args, '--unread'),
          peek: flagBool(args, '--peek'),
          purge: flagBool(args, '--purge'),
        },
        report,
      );
      break;
    }
    case 'contacts': {
      const args = parseArgs(argv);
      if (flagBool(args, '--help')) return (console.log(HELP), EXIT.OK);
      cmdContacts(requireAccount(args, 0, 'tacendum contacts <name>'), report);
      break;
    }
    case 'doctor': {
      const args = parseArgs(argv);
      if (flagBool(args, '--help')) return (console.log(HELP), EXIT.OK);
      const code = await cmdDoctor(requirePositional(args, 0, 'tacendum doctor <name>'), report);
      report.done();
      return code;
    }
    case 'call': {
      const args = parseArgs(argv, {
        value: ['--ice', '--seconds', '--leave-after', '--add', '--add-after'],
        boolean: ['--video', '--group'],
      });
      if (flagBool(args, '--help')) return (console.log(HELP), EXIT.OK);
      const usage = 'tacendum call <from> <to> [--video] [--ice N]';
      if (flagBool(args, '--group')) {
        // `call <from> --group <peer>…` — the account stays positional 0, as
        // it is on every command (one TACENDUM_HOME can hold several
        // accounts), and the callees follow it. A one-peer `--group` is
        // deliberately legal: the reducer, not this switch, decides what a
        // roster may be, and refusing shapes here would be a second copy of
        // call.ts's rule.
        // The usage line no longer advertises `--video` on a group call:
        // v1 group calls ship AUDIO ONLY. The flag itself stays parseable below,
        // deliberately: removing behaviour is a session-layer decision this
        // copy fix must not smuggle in, and an undocumented flag is not a
        // product claim.
        const groupUsage = 'tacendum call <from> --group <peer>... [--seconds N]';
        const from = requireAccount(args, 0, groupUsage);
        const peers = args.positionals.slice(1);
        if (peers.length === 0) throw new CliError(EXIT.USAGE, `usage: ${groupUsage}`);
        const seconds = flagCount(args, '--seconds', 10);
        // `--add` without a time is a late join that never happens, and a
        // silent no-op is exactly the vacuity the defect was about. The
        // default is the MIDPOINT of the run: late by construction (the
        // session has formed), and early enough that the joiner's legs have
        // the same window to converge that the original ones did.
        await cmdGroupCall(
          from,
          peers,
          {
            video: flagBool(args, '--video'),
            seconds,
            leaveAfter: flagCount(args, '--leave-after', 0),
            add: flagString(args, '--add'),
            addAfter: flagCount(args, '--add-after', Math.max(1, Math.floor(seconds / 2))),
          },
          report,
        );
        break;
      }
      await cmdCall(
        requireAccount(args, 0, usage),
        requirePositional(args, 1, usage),
        {
          video: flagBool(args, '--video'),
          ice: flagCount(args, '--ice', 0),
          seconds: flagCount(args, '--seconds', 10),
        },
        report,
      );
      break;
    }
    case 'calllog': {
      const args = parseArgs(argv);
      if (flagBool(args, '--help')) return (console.log(HELP), EXIT.OK);
      cmdCallLog(requireAccount(args, 0, 'tacendum calllog <name>'), report);
      break;
    }
    case 'gcall': {
      const args = parseArgs(argv);
      if (flagBool(args, '--help')) return (console.log(HELP), EXIT.OK);
      cmdGroupCallState(requireAccount(args, 0, 'tacendum gcall <name>'), report);
      break;
    }
    case 'whoami': {
      const args = parseArgs(argv);
      if (flagBool(args, '--help')) return (console.log(HELP), EXIT.OK);
      cmdWhoami(requireAccount(args, 0, 'tacendum whoami <name>'), report);
      break;
    }
    case 'safety': {
      const args = parseArgs(argv);
      if (flagBool(args, '--help')) return (console.log(HELP), EXIT.OK);
      const usage = 'tacendum safety <name> <peer>';
      await cmdSafety(requireAccount(args, 0, usage), requirePositional(args, 1, usage), report);
      break;
    }
    case 'trust': {
      const args = parseArgs(argv);
      if (flagBool(args, '--help')) return (console.log(HELP), EXIT.OK);
      const usage = 'tacendum trust <name> <peer>';
      cmdTrust(requireAccount(args, 0, usage), requirePositional(args, 1, usage), report);
      break;
    }
    case 'room': {
      // The room surface: create, list, show, add, remove,
      // leave, accept, decline, delete [--everyone], send — every roster
      // decision made by @tacendum/shared/group-fold, never here. Returns
      // its own code (doctor's pattern): a fan-out that could not tell every
      // member exits non-zero while the local change stands, and the code
      // says which kind of shortfall (see room-commands.ts).
      const code = await cmdRoom(argv, report);
      report.done();
      return code;
    }
    case 'consent': {
      // Withdrawal only: `revoke` deletes a consent edge this machine granted
      // with an earlier build, and `list` reads back THIS CLIENT'S OWN record
      // of those grants — a local file, never a server read (consent.ts
      // records why the server route stays uniform and enumeration-free).
      // Granting is no longer offered. Subcommand as positional 0, exact
      // positional counts, refusals before any credential is touched.
      const sub = argv[0];
      const usage = 'tacendum consent revoke <account> <agent-id> | consent list <account>';
      if (sub === 'grant') refuseConsentGrant();
      if (sub === 'revoke') {
        const args = parseArgs(argv.slice(1));
        if (flagBool(args, '--help')) return (console.log(HELP), EXIT.OK);
        // Exactly two positionals: an argument this command ignores is an
        // argument the operator believed did something.
        if (args.positionals.length > 2) throw new CliError(EXIT.USAGE, `usage: ${usage}`);
        await cmdConsent(
          sub,
          requireAccount(args, 0, usage),
          requirePositional(args, 1, usage),
          report,
        );
        break;
      }
      if (sub === 'list') {
        const args = parseArgs(argv.slice(1));
        if (flagBool(args, '--help')) return (console.log(HELP), EXIT.OK);
        if (args.positionals.length > 1) throw new CliError(EXIT.USAGE, `usage: ${usage}`);
        cmdConsentList(requireAccount(args, 0, usage), report);
        break;
      }
      throw new CliError(EXIT.USAGE, `usage: ${usage}`);
    }
    case 'teardown': {
      // Takes no account and does not go through `requireAccount`: it
      // retires every agent install in this home, and its own argument check
      // runs before it reads anything (teardown.ts).
      const args = parseArgs(argv, { boolean: ['--dry-run', '--yes', '--purge-local'] });
      if (flagBool(args, '--help')) return (console.log(TEARDOWN_HELP), EXIT.OK);
      const code = await cmdTeardown(args, report);
      report.done();
      return code;
    }
    case 'credential': {
      const usage = 'usage: tacendum credential <name> [--migrate [--remove-file]]';
      const args = parseArgs(argv, { boolean: ['--migrate', '--remove-file'] });
      if (flagBool(args, '--help')) return (console.log(HELP), EXIT.OK);
      // requirePositional, not requireAccount: this IS the credential
      // command, and the silent hook would pre-empt the loud path. The
      // integration refusal is requireAccount's first step, taken here too.
      const name = requirePositional(args, 0, usage);
      refuseRetiredIntegrationNamed(name);
      cmdCredential(
        name,
        { migrate: flagBool(args, '--migrate'), removeFile: flagBool(args, '--remove-file') },
        report,
      );
      break;
    }
    default:
      // The help text goes to stderr as commentary, NOT inside the error
      // message: under `--json` the message is a field of one object, and
      // embedding thirty lines of prose in it produced valid JSON that no
      // machine consumer could do anything with.
      if (!report.json) process.stderr.write(`${HELP}\n`);
      throw new CliError(
        EXIT.USAGE,
        `unknown command "${sanitizeServerField(command, 32)}" — run: tacendum --help`,
      );
  }

  report.done();
  return EXIT.OK;
}

main().then(
  (code) => {
    // `listen` never resolves; every other command has finished its output by
    // here. Not calling process.exit on success on purpose: an explicit exit
    // can truncate a large stdout write that is still draining.
    if (code !== EXIT.OK) process.exit(code);
  },
  (err: unknown) => {
    // Belt over the boundary sanitizers: server text is cleaned where it
    // enters an error (api.ts, inbound.ts), but THIS is the one surface
    // every uncaught message crosses, ours and the runtime's alike — an
    // undici error quoting a URL, a zod message quoting input. Terminal
    // escapes die here; legitimate multi-line usage prose keeps its lines.
    //
    // NOT `prefixLines`: the `error: ` prefix goes on the first line only.
    // `error: ` is a machine prefix, and `sanitizeForTerminal` keeps LF and
    // U+2028/U+2029, so any string that reaches a thrown message can still
    // open a line here. It is not owned per line, so a message that spans
    // lines prints its later lines without the prefix.
    //
    // THE SERVER CANNOT CHOOSE A LINE HERE THROUGH THE PATHS KNOWN TO REACH
    // IT. A success body that is not JSON would be quoted back whole by V8's
    // SyntaxError, and a session token holding a line break would be quoted
    // back by Node's own `Headers.append` when a later request sent it; both
    // are refused at their boundary in api.ts (`requestJson` and
    // `checkedSessionToken`) before any message can quote them, and the
    // transport catch sanitizes the fields it repeats. Both paths are
    // executed end to end, through the real binary, by
    // test/gate.server-line-forgery.test.ts.
    //
    // MULTI-LINE MESSAGES STILL REACH THIS LINE. One known source:
    //  - a zod `.parse()` failure on a server response, whose `.message` is a
    //    pretty-printed JSON dump and so is multi-line by construction. Every
    //    line of it is zod's own text: the issues carry the schema's expected
    //    type and path, and zod does not quote the RECEIVED value for this
    //    CLI's schemas. So it can put extra lines on stderr; it cannot put a
    //    chosen one there.
    // This note describes no other source.
    //
    // A CREDENTIAL CANNOT LEAVE THROUGH THIS LINE EITHER, and that is not a
    // second mechanism: `sanitizeForTerminal` removes every registered
    // credential (render.ts, THE CREDENTIAL CHOKEPOINT), so this call — the
    // one surface EVERY uncaught message crosses, ours and the runtime's
    // alike — inherits it without a belt of its own. The redaction lives
    // inside the sanitizer rather than beside particular sinks for exactly
    // that reason: a sink nobody has listed still calls it.
    //
    // THE STRUCTURED PRINTERS ARE A SEPARATE BOUNDARY. A structured printer
    // calls `JSON.stringify`, not a sanitizer, and JSON framing answers the
    // injection question while leaving disclosure open; that is closed in the
    // Reporter (output.ts), not here. This line owns only the uncaught-message
    // path, and the `--json` arm below prints a `message` already sanitized
    // above.
    //
    // THE ONE REFUSAL WHOSE REMEDY IS NOT KNOWABLE WHERE IT IS THROWN.
    // `loadProfile` refuses a stored token that cannot be a header value, and
    // the safe advice ("register again — it signs in") and the destructive one
    // ("do NOT register — it would mint a new account and strand this one")
    // depend on whether an identity credential RESOLVES on this machine.
    // profile.ts cannot ask that: the resolver is keychain.ts, which imports
    // profile.ts, and an answer worked out without the resolver can tell the
    // operator to do the very thing that destroys the account. So the throw
    // carries the FACT and this line — the single point every CLI failure is
    // printed, human and `--json` alike — attaches the forecast from
    // `registerForecast`, which consults the resolver registration itself
    // uses. One implementation, and it cannot disagree with `doctor`, which
    // renders the same function.
    const raw = err instanceof Error ? err.message : String(err);
    const message = sanitizeForTerminal(
      err instanceof UnusableTokenError ? `${raw} ${registerForecast(err.account).advice}` : raw,
    );
    const code = exitCodeFor(err);
    // Retire the transient status line first. Without this every interactive
    // failure read as `connecting…error: websocket handshake failed: ...` —
    // the message welded to a line that was never terminated.
    report.done();
    // Errors are stderr, always, so `$(tacendum whoami x)` never captures half
    // a result. Under --json the same failure is one object with the exit code
    // in it, so a caller can branch on the slug rather than on the prose.
    if (report.json) {
      process.stderr.write(
        `${JSON.stringify({ ok: false, error: { code: slugOf(err), exit: code, message } })}\n`,
      );
    } else {
      process.stderr.write(`error: ${message}\n`);
    }
    process.exit(code);
  },
);
