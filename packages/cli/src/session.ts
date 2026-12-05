import { join } from 'node:path';
import type { AuthResponse } from '@tacendum/shared';
import { apiAuth, apiAuthChallenge, type TokenProvider } from './api.js';
import { bytesToB64 } from './bytes.js';
import { CliError, EXIT } from './exit.js';
import { withFileLockAsync } from './lock.js';
import { signAuthChallenge } from './messaging.js';
import {
  loadProfile,
  readProfile,
  RetiredIntegrationError,
  saveProfile,
  UnusableTokenError,
  type Profile,
} from './profile.js';
import type { FileStores } from './stores.js';

/** How a session may treat the profile it is built on. */
export interface AuthSessionOptions {
  /**
   * The session `teardown` builds to retire an integration account. It may
   * hold an integration profile, and a stored token it cannot present does
   * not stop it, because `signInNow` signs a fresh challenge and never
   * presents the stored token.
   */
  allowIntegration?: boolean;
}

/**
 * The renewable credential — the item that decides whether this
 * product works at all.
 *
 * Sessions last 30 days (`SESSION_TTL_SECONDS`, packages/shared/src/dto.ts).
 * Without renewal, every account set up today stops working on day 31,
 * and it stops working SILENTLY: the CLI is invoked by a Makefile or a cron
 * line, both of which discard stderr. A build pipeline that has been failing
 * to notify for a week is strictly worse than one that never notified at
 * all, because the operator believes they are covered.
 *
 * AN INTEGRATION ACCOUNT IS REFUSED (profile.ts, `RetiredIntegrationError`):
 * by the constructor for a profile that says so, and by `mint()` for an
 * account the server reports as one. Only `teardown`'s session, built with
 * `allowIntegration`, may hold one, to retire it.
 *
 * Keypair accounts make the fix nearly free. Everything needed to mint a new
 * token is already on this disk — the identity private key in `identity.json`
 * IS the account. Renewal is three calls that
 * `cmdRegister` already makes, minus the key upload: the identity key is
 * immutable server-side, the keys are already up, and re-uploading would drag
 * prekey replenishment into a code path that has nothing to do with it.
 *
 * ONE PLACE, by construction. `api.request()` holds it for every authed REST
 * route and `WsClient.connect()` for the socket, and both hold the SAME object
 * — so `this.inflight` below is a single-flight across both transports, not
 * two independent ones that would race each other into two mints.
 *
 * FOUR SERVER-IMPOSED CONSTRAINTS, each of which is a real failure if ignored:
 *
 *  1. **Every successful auth revokes every prior session for that user**
 *     (`auth-account.ts` `deleteSessionsForUser`). Two long-lived CLI
 *     processes under one client name would therefore invalidate each other
 *     forever, alternating mints until the rate limiter stopped them. Two
 *     mitigations, and they cover different halves:
 *       - IN-PROCESS: `this.inflight` below joins callers that 401 in the same
 *         tick, and `api.ts`/`wsclient.ts` compare the bearer that actually
 *         FAILED against `token()` before calling in, which covers the
 *         staggered case the lock cannot (it is cleared in `finally`).
 *       - CROSS-PROCESS: `mint()` serializes through `auth.lock` and re-reads
 *         `profile.json` UNDER the lock, adopting a token another process
 *         already wrote instead of minting its own. The file is the shared
 *         point of truth; the in-memory field is only a cache of it. A
 *         re-read without the lock loses whenever the mints genuinely
 *         OVERLAP: N parallel `tacendum send` processes — a `make -j` fan-out
 *         on the day the fleet's sessions expire — all read the expired
 *         profile before any writes and mint N tokens, of which the server
 *         keeps only the last; each command whose token a later mint revoked
 *         before it was used fails with what reads as dead credentials.
 *         Worse, the mint whose profile write lands LAST can leave an
 *         already-revoked token as the shared on-disk value, so the NEXT
 *         invocation starts dead too. The profile write therefore stays
 *         inside the lock: no auth can begin until the previous winner's
 *         token is on disk.
 *  2. **`userId` must be asserted unchanged.** `getOrCreateUserByIdentityKey`
 *     will happily CREATE an account for a known key whose user row is gone —
 *     which is exactly what `DELETE /v1/account` leaves behind. Silently
 *     adopting the new id would corrupt every `ProtocolAddress` in
 *     `sessions/` and `identities/` (they are keyed by userId), turning a
 *     recoverable "your account was deleted" into an unexplainable client
 *     whose every session is addressed to a stranger. So renewal NAMES the
 *     account it expects (`expectedUserId`): the server reads exactly that
 *     row and never creates one, and an account that is gone answers 409
 *     `account_gone`, which is terminal here. The comparison after the mint
 *     stays as a belt.
 *  3. **409 `account_conflict` is terminal** — an account mid-deletion. It is
 *     classified AUTH by `api.ts` and never retried.
 *  4. **Retry exactly once** (enforced in `api.request` and `WsClient`). A
 *     second 401 against a token minted seconds ago is a genuine refusal.
 */
export class AuthSession implements TokenProvider {
  private profile: Profile;
  private inflight: Promise<string> | null = null;
  /** How many tokens this process actually minted. Observable so a test can
   * prove renewal HAPPENED rather than that the send merely succeeded. */
  private minted = 0;
  /** See `signedIdentityKey`. */
  private signedKey: string | null = null;

  constructor(
    readonly name: string,
    private readonly stores: FileStores,
    private readonly opts: AuthSessionOptions = {},
  ) {
    this.profile = this.loadOwnProfile();
  }

  /**
   * The profile, read the way this session was built to read it. Under
   * `allowIntegration` a stored token that cannot be presented costs the
   * token and nothing else: the account's facts come back with the token
   * emptied (`UnusableTokenError`), which is what a fresh sign-in needs.
   */
  private loadOwnProfile(): Profile {
    if (this.opts.allowIntegration !== true) return loadProfile(this.name);
    try {
      return loadProfile(this.name, { allowIntegration: true });
    } catch (err) {
      if (err instanceof UnusableTokenError) return err.profile;
      throw err;
    }
  }

  /** The account this credential belongs to. Never changes for a live session. */
  get userId(): string {
    return this.profile.userId;
  }

  get reauthCount(): number {
    return this.minted;
  }

  token(): string {
    return this.profile.authToken;
  }

  /**
   * Single-flight renewal. The nullable promise IS the lock: concurrent
   * callers (the REST prekey fetch and the WS dial can 401 within
   * milliseconds of each other) join the one in flight instead of each
   * signing their own challenge — and since each successful auth revokes the
   * previous session, two concurrent mints would leave one of them holding a
   * token the server had already killed.
   */
  async reauth(): Promise<string> {
    if (this.inflight) return this.inflight;
    const flight = this.mint();
    this.inflight = flight;
    try {
      return await flight;
    } finally {
      // Cleared in `finally` so a FAILED renewal does not pin a rejected
      // promise as "in flight" and reject every later caller with a stale error.
      this.inflight = null;
    }
  }

  /**
   * NOT `ratchetLockPath()`. That lock's contract is "never held across
   * network I/O" — its stale threshold is tuned to local crypto, so a mint
   * parked on a slow auth round trip would look abandoned and get stolen,
   * and a send blocked behind a mint could not even advance its ratchet.
   * The mint needs the opposite contract: the two auth round trips ARE the
   * critical section, so they get their own file.
   */
  private authLockPath(): string {
    return join(this.stores.root, 'auth.lock');
  }

  /**
   * Adopt a token another process already wrote, if the file has one we have
   * not seen. Zero network calls — and the only thing that stops two
   * long-lived CLIs under one name from revoking each other in a loop.
   *
   * Constraint 2 is enforced HERE as well as on the network path: this branch
   * used to adopt the whole profile unexamined, so a `register` re-run that
   * re-minted the name as a NEW account handed this process a token for an
   * account its sessions/ and identities/ are not keyed to — the exact
   * corruption the network path's assertion exists to refuse.
   */
  private adoptFromDisk(): string | null {
    const onDisk = this.loadOwnProfile();
    if (onDisk.userId !== this.profile.userId) {
      throw new CliError(
        EXIT.AUTH,
        `account gone: the profile for "${this.name}" now names a DIFFERENT ` +
          `userId (${this.profile.userId} -> ${onDisk.userId}) — this client ` +
          `name was re-registered as a new account while this process ran. Its ` +
          `sessions and pinned peer keys address the old one, so nothing was ` +
          `adopted. Re-run the command; if this repeats, register a fresh client name.`,
        'account_gone',
      );
    }
    if (onDisk.authToken && onDisk.authToken !== this.profile.authToken) {
      this.profile = onDisk;
      return onDisk.authToken;
    }
    return null;
  }

  private async mint(): Promise<string> {
    // Constraint 1, the cheap half: a sibling that renewed MINUTES ago (the
    // `listen` daemon next to a cron-driven `send`). One file read, no lock.
    const already = this.adoptFromDisk();
    if (already !== null) return already;

    // Constraint 1, the half the bare re-read lost: mints that genuinely
    // overlap. Everyone queues on the per-account lock; exactly one process
    // authenticates, and it writes the profile BEFORE releasing — so every
    // loser's re-read here (the classic double-check) finds the winner's
    // token and adopts it instead of minting one that would revoke it.
    return withFileLockAsync(this.authLockPath(), async () => {
      const adopted = this.adoptFromDisk();
      if (adopted !== null) return adopted;
      const minted = await this.signInLocked(this.identityKeyB64());
      // The server says this is an integration account. `signInLocked` has
      // already written that class into the profile beside the new token, so
      // the next command refuses before any request; this one stops here.
      if (minted.accountClass === 'integration' && this.opts.allowIntegration !== true) {
        throw new RetiredIntegrationError();
      }
      return minted.authToken;
    });
  }

  /**
   * Sign a fresh challenge now, whatever token is on disk, and report what the
   * server says about the account: its user id and, for an integration
   * account, its class.
   *
   * For `teardown`, which deletes an account only when the SERVER says it is
   * an integration. The adoption shortcut `mint()` takes would answer from
   * the file, and the file is exactly what may not decide that. The server
   * reports the class from the account's own row on every sign-in, and a class
   * is fixed when the account is created, so it cannot change between this
   * answer and the deletion that follows it.
   *
   * The same locked body as `mint()`: the sign-in names the account it expects
   * (`expectedUserId`), an account that is gone answers `account_gone`, the
   * new token is merged into the profile on disk, and every other session of
   * the account is revoked by the server.
   *
   * The public identity key that signed is kept (`signedIdentityKey`), so a
   * record of what the server confirmed can name the exact key it confirmed.
   *
   * `account_gone` comes in two kinds, and they must stay apart: the
   * server's answer (HTTP 409, `status` set) says this server does not accept
   * this key for this account; this module's own check (no `status`) says
   * the server answered for a different account. Neither says the account
   * was deleted.
   */
  async signInNow(): Promise<{ userId: string; accountClass?: 'integration' }> {
    return withFileLockAsync(this.authLockPath(), async () => {
      let identityKey: string;
      try {
        identityKey = this.identityKeyB64();
      } catch (err) {
        // keychain.ts and the store classify their own refusals; anything
        // else here is a key that is not on this machine any more.
        if (err instanceof CliError) throw err;
        throw new CliError(
          EXIT.AUTH,
          "this machine's identity key for the account could not be read, so it cannot sign " +
            'in; nothing was sent',
          undefined,
          'identity_unreadable',
        );
      }
      const signed = await this.signInLocked(identityKey);
      this.signedKey = identityKey;
      return signed.accountClass === 'integration'
        ? { userId: signed.userId, accountClass: 'integration' }
        : { userId: signed.userId };
    });
  }

  /** The public identity key (base64) that signed the last `signInNow` that
   * succeeded; null before one has. */
  get signedIdentityKey(): string | null {
    return this.signedKey;
  }

  /**
   * The STORE's key, not `profile.identityKey`: the profile copy is recorded
   * "for display and for diagnosis, NOT as a credential" (profile.ts), and if
   * the two ever disagree only the store's key can produce a signature that
   * verifies.
   */
  private identityKeyB64(): string {
    return bytesToB64(this.stores.identity.getPublicIdentityKey().serialize());
  }

  /** One sign-in, under `auth.lock`: challenge, signature, auth, and the new
   * token merged into the profile on disk. */
  private async signInLocked(identityKey: string): Promise<AuthResponse> {
    const { challenge } = await apiAuthChallenge(identityKey);
    const signature = await signAuthChallenge(this.stores, challenge);
    let minted: AuthResponse;
    try {
      // Constraint 2, enforced by the server: the renewal names the account
      // it expects, so the server reads that exact row and never mints one.
      minted = await apiAuth(identityKey, challenge, signature, {
        expectedUserId: this.profile.userId,
      });
    } catch (err) {
      if (err instanceof CliError && err.code === 'account_gone') {
        throw new CliError(
          EXIT.AUTH,
          `account gone: the server no longer accepts this machine's key for the account ` +
            `"${this.name}" (${this.profile.userId}). It was deleted, revoked from the owner's ` +
            `phone, or its key changed. Nothing was created and nothing was overwritten. Check ` +
            `the device list on your phone; register a fresh client name to continue.`,
          'account_gone',
          'account_gone',
          err.status,
        );
      }
      throw err;
    }
    const { userId, authToken } = minted;

    // Constraint 2, the client's belt. Loud and terminal, never adopted.
    if (userId !== this.profile.userId) {
      throw new CliError(
        EXIT.AUTH,
        `account gone: re-authenticating "${this.name}" returned a NEW userId ` +
          `(${this.profile.userId} -> ${userId}). The account this client was ` +
          `registered as no longer exists, so its sessions and pinned peer keys ` +
          `address nobody. Nothing was overwritten. Register a fresh client name ` +
          `or restore this one's account.`,
        'account_gone',
      );
    }

    // MERGE ONE FIELD INTO WHAT IS ON DISK NOW — never re-save the snapshot.
    // `this.profile` was read in the constructor and refreshed only by
    // `adoptFromDisk`, and `saveProfile` writes the WHOLE record, so
    // `saveProfile({ ...this.profile, authToken })` would revert every field
    // another process wrote while this holder was alive without touching the
    // token — a change `adoptFromDisk` does not see, because it looks only at
    // the token. Every session is built per command today, so the window is
    // narrow, but it is a property of the callers, not of this class.
    //
    // THE READ IS CORRECT HERE because it is inside the auth lock, taken
    // after the round trips and immediately before the write, so no mint can
    // interleave between them. `readProfile` rather than `loadProfile`: a
    // stored token an older build wrote makes `loadProfile` THROW, and
    // throwing away a token we have just minted — over the very field we are
    // about to replace — would strand the account (profile.ts,
    // `UnusableTokenError`). Its `profile` carries the account's facts with
    // the credential emptied, which is precisely the record to merge into.
    const onDisk = readProfile(this.name);
    // Constraint 2 once more, for the file as it stands NOW. `register` runs
    // under `register.lock`, not this one, so a re-registration CAN land
    // between the adoption check above and here — and merging our token into
    // a stranger's record would be the corruption constraint 2 exists to
    // refuse, done quietly. Anything but a readable profile for the SAME
    // account: write this session's own record.
    const base =
      onDisk.kind === 'ok' && onDisk.profile.userId === this.profile.userId
        ? onDisk.profile
        : this.profile;
    // The server reads the class from the account's row on every sign-in. An
    // ordinary session that learns it holds an integration account records
    // that, so every later command refuses it before the network.
    const learnedIntegration =
      minted.accountClass === 'integration' && this.opts.allowIntegration !== true;
    this.profile = {
      ...base,
      authToken,
      ...(learnedIntegration ? { accountClass: 'integration' as const } : {}),
    };
    // Inside the lock on purpose: a save that landed after the NEXT mint
    // would put a token that mint had already revoked back on disk as the
    // shared value, and every later invocation would start dead.
    saveProfile(this.profile);
    this.minted += 1;
    return minted;
  }
}
