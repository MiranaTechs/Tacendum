# Tacendum

Tacendum is an end-to-end encrypted messenger for 1:1 conversations and small
groups. Message and attachment cryptography uses
[libsignal](https://github.com/signalapp/libsignal). The same Lambda-shaped
handlers run behind a local Node adapter or API Gateway, so the full stack can
run locally without an AWS account. Clients include a React Native app for iOS
and Android and a command-line test client.

## Retiring a machine

Versions before 1.2 could connect a computer to Tacendum as a "machine": a
command-line install with an account of its own, hooks and MCP server entries
in the configuration of Claude Code, Claude desktop, Codex, Cursor and Gemini,
and login services. Version 1.2 and later of the app no longer work with them. Remove
the install from that computer before you update your phone: `tacendum
teardown` removes what those installs put on a machine and retires their
accounts.

**If you previously asked Tacendum to delete your own account, retiring your
last machine can let that deletion finish the next time you unlock the app.
Your account and its local data can be deleted without another question.**

While a machine is still connected, the service refuses that deletion; the app
then stops the pending request for good and opens your account (if it cannot
save that, it keeps your chats closed until it can). If the app shows its
deletion cover instead, **Keep my account** appears only for a request the
service has not confirmed and that names your account, and it keeps the account
only when the service answers, live, for that same account. It stops this
device's own retries; it cannot recall a deletion the service already accepted.

A command-line client installed before 1.2 has no `teardown` command, so build
the one from this release, at its tag. `pnpm install` installs the whole
workspace, whose app declares Node.js 22.11 or newer; this release was built
and checked with Node.js 22.21.1 and pnpm 11.10.0.

```sh
git clone --branch v1.3-b37 https://github.com/MiranaTechs/Tacendum
cd Tacendum
pnpm install
pnpm --filter @tacendum/cli build      # -> packages/cli/dist/main.js
```

Below, `<clone>` is the folder that clone made.

1. Quit Claude Code, Claude desktop, Codex, Cursor and Gemini, and keep them
   closed until teardown has finished. A session that loaded the hooks keeps
   running them, and the permission hook denies every request once its
   account is gone; after your phone updates, that hook can also wait for an
   answer that never comes and then deny.
2. Build the CLI from the release, as above, and run the built file. Do not
   use `pnpm --filter @tacendum/cli cli teardown`, which runs from another
   directory, and do not use `sudo`: run it as the user who set the machine
   up. Started as root, it refuses and changes nothing. Run it once for each
   `TACENDUM_HOME` the old installs used (the default is `~/.tacendum`), with
   that variable set as it was then.
3. Run it from the folder of each project where an old install wrote a
   `.mcp.json`, or name those folders as paths (`./my-project`,
   `/work/app`): a fresh clone is not one of them.

   ```sh
   node <clone>/packages/cli/dist/main.js teardown --dry-run
   node <clone>/packages/cli/dist/main.js teardown
   ```

   Read the plan before you confirm. Its first line names the server
   (`tacendum: api <host>`): for accounts made with the Tacendum app it must
   be `tacendum: api api.tacendum.com (aws)`, and the plan must list the
   accounts under `accounts (on https://api.tacendum.com):`, the server those
   accounts were registered on. The accounts it shows are the local profiles
   it detected in this home; a profile it could not read is skipped and
   named, and needs your own follow-up. `--dry-run` prints the plan and
   changes nothing. Without `--dry-run`, teardown prints the same plan and
   asks before it changes anything; when it cannot ask, it changes nothing.
   `--yes` confirms without being asked, for scripts. If the permission
   settings change while it waits for your answer, it changes nothing and
   asks you to run it again for a fresh plan.

   Run teardown straight after the build. Once a checkout is rebuilt to this
   version, the hooks an earlier install pointed at it, and the services it
   ran there for agents, run code that no longer carries out their commands:
   the hooks fail, and those services exit and are restarted every 60
   seconds, until teardown removes them.
4. Remove the local files and keychain items of the retired accounts:

   ```sh
   node <clone>/packages/cli/dist/main.js teardown --purge-local
   ```

   `--purge-local` removes a machine account's local files and keychain item
   only when this machine holds a record that it set out to delete exactly
   that account on that server — the same server address and path, the same
   account id and the same key — and that the server has since answered in
   one of two ways: the deletion request succeeded, or a later sign-in with
   that key was refused because the server no longer accepts that key for
   that account. Without that record, teardown removes none of the account's
   local files and not its keychain item; removing the hook and MCP entries
   and the login services (step 3) does not depend on it. The record is a
   receipt in each account's folder (`teardown.json`) naming that server,
   account and key: teardown writes it as pending just before it asks the
   server to delete the account, and marks it deleted on either of those
   answers.

   It says what happened to each account's keychain item: removed; none
   (the account was kept in its file, or no item was found); or, for an item
   under the older shared name, left for you to inspect — delete it only if
   no other Tacendum home on this machine uses that account name. When the
   keychain cannot be reached or cleaned, teardown stops removing that
   account there, before it removes anything from the account's folder, so a
   later run can finish; the account's local message state may already be
   removed. A run that finishes a removal an earlier run began may find some
   of the account's files already gone.

   - When the server it signs in to does not know the account — another
     server, another path on the same host, a key that is not the
     account's, or a copy of the account's folder made before the deletion —
     teardown says "This server could not confirm retirement", keeps the
     profile, the key, the local state and the keychain item, and exits 3.
     Run it against the server the account was registered on.
   - When the deletion was sent and its answer did not come back, teardown
     says "Retirement could not be confirmed. Local account files were kept.
     Retry on the same server." and exits 4 (7 when it timed out, 8 with the
     wait the server asked for). Run it again against the same server: it
     resends the deletion with the account's saved sign-in token, or signs in
     afresh with the same key and sends it again if the server still has the
     account. Once the server has answered that a deletion succeeded, or has
     refused a sign-in with that key for the account, a run with
     `--purge-local` can remove the local files.

**It takes no account name.** It retires every agent install in this home;
`tacendum teardown <name>` is refused. Extra arguments are project
directories, written as paths (`./app`, `/work/app`); teardown checks each
one's `.mcp.json`, as it does the current directory's and those of the
projects Claude Code lists.

**What it removes, and what it deletes for good:**

- the hook, MCP server and instruction entries an install wrote into the
  configuration of Claude Code, Claude desktop, Codex, Cursor and Gemini —
  only entries that match what an install wrote; each file it edits is first
  backed up beside itself (`<file>.tacendum-teardown-<time>.bak`), and files
  an install created whole are deleted; a Codex notifier the install wrapped
  is put back;
- the login services an install created (launchd or systemd), including one
  that serves an ordinary account; that account is kept;
- with its own key, every **integration** account in this home
  (`TACENDUM_HOME`) on the server — each one only after the server, in a
  fresh sign-in, confirms the account is an integration. A deleted account's
  key can never sign in again. Ordinary accounts are never deleted.

Some accounts are left alone, and the plan says why. An account folder that
is a symbolic link is not acted on: teardown looks through the link only to
see whether a profile is there, and does not sign in as that account, delete
it or remove its local files, though the hook and MCP entries and login
services that name it are removed like any other; run teardown with
`TACENDUM_HOME` set to the home the link points into. An account named
`state` or `locks`, which
only an older version could create, has a folder the home's other accounts
share, so teardown does not act on it: its owner's phone can disconnect it,
and its own files are removed by hand from that folder, never the folder
itself. An account whose profile changes while teardown runs, or whose key
is not the one its profile records, is not deleted.

It never edits `~/.claude.json`; a `tacendum` MCP entry there that runs the
Tacendum CLI's `mcp` command is listed for you to remove by hand. When
something cannot be removed safely (a file that changed while it ran, a
symbolic link to a file with Tacendum entries, an entry or service that
differs from what an install wrote, a service that will not stop), it leaves
that file or service as it is, keeps the accounts it names, says why, and
exits 1. A few states stop the whole run before it changes anything: a Claude
Code settings file it cannot read, a permission hook there in a form it does
not recognize, a Codex notifier that still runs a hand-installed notifier
script, or a home or service folder it cannot list. Running it again is safe:
it acts only on what is still there.

### Removing what teardown left, by hand

If teardown cannot run at all, the same forms below tell you what an earlier
install wrote.

Teardown leaves anything that differs from what an install wrote, names it,
and keeps the account it belongs to. If you remove such things yourself,
remove only what an earlier install wrote, by what it runs rather than by its
name, and back up each file first:

- **MCP server entries and hooks.** One is an install's only if its command
  runs a Tacendum CLI entry file (`…/packages/cli/dist/main.js`) with the
  arguments an install wrote: `mcp --account <account>` for an MCP server;
  `notify --hook <host> --account <account>` or
  `claude-permission --account <account> …` for a hook. An entry named
  `tacendum` that runs any other program is not Tacendum's: leave it. In
  `~/.codex/config.toml`, remove the whole `[mcp_servers.tacendum]` table and
  any `[mcp_servers.tacendum.*]` table under it.
- **Login services.** A service file is an install's only if the program it
  runs is such an entry file with `listen <account>`, `attend run <account>`
  or `review-peer run <account>`. Check a file that runs anything else before
  you touch it.
- **The skill.** In `~/.claude/skills/crew-chat`, the skill file an install
  wrote carries the line
  `<!-- installed by tacendum setup; hand edits here are overwritten on re-run -->`.
  Delete that file if you no longer want it, then the folder only if nothing
  else is left in it.
- **The Codex notifier.** A `notify` line that runs `codex-notify-dispatch`
  took the place of the notifier you had before. Its `--plan-v1` value is
  base64-encoded JSON whose `previous` entry holds that notifier's command
  (`argv`) and any environment it ran with (`env`). Put it back as
  `notify = [<argv>]`, or as `notify = ["/usr/bin/env", "<NAME>=<value>", …,
  <argv>]` when it had environment settings.
- **Instruction blocks.** In `~/.codex/AGENTS.md` and `~/.gemini/GEMINI.md`,
  remove a Tacendum block from its `<!-- tacendum:crew-voice:begin -->` line
  through its `<!-- tacendum:crew-voice:end -->` line.
- **Pasted comments.** A block pasted by hand from the form an older CLI
  printed leaves comment lines behind once its table is gone: they begin
  `# merge into:` or `# As configured here the tacendum MCP server` (older
  copies: `# The tacendum MCP server`). Teardown removes a comment line only
  between the table's header and its last setting; delete those lines
  yourself.

Removing entries by hand does not delete the machine's account on the server.
Disconnect it in the app under Settings › Privacy and security › Old AI connections. A machine paired from another
of your devices can be disconnected only on that device. If a machine you
paired is listed nowhere and you cannot run teardown, the app cannot delete
your account until a change on Tacendum's side; you can write to
tc-support@tacendum.com. The client's command reference, with every exit code,
is in [`packages/cli/README.md`](packages/cli/README.md).

## License

Tacendum is **AGPL-3.0-only** (`LICENSE`; the CLI package declares the same
license). The app, CLI, and server authentication function link libsignal,
which is also AGPL-3.0-only. The published terms, privacy policy, and developers
page state the license, a three-year written offer for the complete
Corresponding Source, and an AGPL Section 7 additional permission for App Store
distribution of code whose copyright is ours. See `THIRD-PARTY-NOTICES.md` for
dependency attribution.

## Repository layout

This repository is the complete Corresponding Source for the client and
service code in this tree.

| Path | Contents |
|---|---|
| `app/` | React Native 0.86 iOS and Android app, with Swift and Kotlin TurboModules |
| `packages/shared/` | Wire DTOs, WebSocket frames, auth-signature payloads, table names, group membership folding, group envelopes, timestamp-free message IDs, and call state machines |
| `packages/server/` | Pure handlers, the local HTTP/WebSocket host, and eight Lambda entry points |
| `packages/cli/` | A private libsignal command-line test client, included here as source and not published to a registry, with a `teardown` command that removes the integration earlier versions installed |

Every handler in `packages/server/src/handlers/` is a function of
`(event, deps)` using API Gateway HTTP or WebSocket event shapes. The local
adapter and a cloud deployment host the same handlers without changing handler
code.

Deployment infrastructure, release tooling, the website, and brand assets are
maintained separately. The source here is sufficient to build and run the
system locally.

## Requirements

- **Node:** 20.19+, 22.13+, or 24.3+ (tested on 22); **pnpm:** 11.
- **Local services:** Docker for DynamoDB Local and MinIO. coturn is an
  optional Docker Compose profile.
- **iOS:** macOS, Xcode 26+, CocoaPods 1.13+, and watchman.
- **Android:** Android SDK platform 36, build-tools 36.0.0, NDK
  27.1.12297006, and `ANDROID_HOME`. Gradle uses JDK 17; the host-JVM crypto
  suites require JDK 21 because libsignal classes use class-file version 65.
  `minSdk` is 26, and Gradle commands run from `app/android/`.
- **macOS 26:** Node can segfault while reading the system keychain with
  `NODE_USE_SYSTEM_CA=1`. Project scripts set `NODE_USE_SYSTEM_CA=0`.

## Quick start

From the repository root:

```sh
cp .env.example .env
pnpm install
pnpm infra:up
pnpm tables:create
pnpm dev
```

The local HTTP adapter listens on port 8080 and the WebSocket adapter on 8081.
Use `pnpm turn:up` when the optional local coturn service is needed.

Copying `.env.example` first keeps checkout commands on the local backend.
Backend selection follows these rules:

- `TACENDUM_ENV` accepts `local` or `aws`; any other value is refused.
- Non-empty `TACENDUM_API` and `TACENDUM_WS` values override the selected
  environment individually.
- The CLI loads the root `.env` of the checkout it was built in, with
  exported environment variables taking precedence. Without a `.env` or those
  variables it uses the hosted service at `api.tacendum.com`.
- Debug app builds inline the root `.env` through `react-native-dotenv`.
  `TACENDUM_API` and `TACENDUM_WS` must exist in an `.env` file, even when
  empty; empty means unset, and a non-empty shell export can then override it.
  Restart Metro after changing the file.
- Release app builds always use `aws` and ignore these environment settings.

Before its first request, each CLI process prints the selected backend to
stderr, for example `tacendum: api localhost:8080 (local)`.

The server emits structured JSON logs. Its logging boundary is absolute: no
message payloads, plaintext, tokens, or key material
(`packages/server/src/log.ts`). Account registration is proved by signature
and requires no phone number or verification code. The tree also contains an
optional phone attach and recovery path; its app UI is disabled by default
(`PHONE_UI_ENABLED=false`), and its server routes require a separate feature
flag before they can send SMS verification codes.

## CLI demo

With the local server running, define a copyable shorthand and use two shells:

```sh
cli() { pnpm --filter @tacendum/cli cli "$@"; }

cli register alice
cli register bob

# One shell
cli listen bob

# Another shell
cli send alice bob "hello, bob"

# Compare these out of band; both ends must match
cli safety alice bob
cli safety bob alice

# If bob's identity key changes, sending to bob is refused until alice
# accepts it. trust clears the old pin and session; send something
# nonsensitive to set up the new session, then compare the new number
# out of band before sending anything sensitive.
cli trust alice bob
cli send alice bob "checking the new key"
cli safety alice bob
```

Each client-generated keypair is the account. Registration needs no phone
number, email address, or verification code. A peer who reinstalls without
keeping the old identity key gets a new account ID and appears as a new
contact; a reinstall that keeps the key keeps the account and its ID, while
the account exists. A changed key under the same ID is what blocks sending
until it is accepted with `trust`.

See [`packages/cli/README.md`](packages/cli/README.md) for building the
test client, its core commands and `teardown`. `tacendum --help` is the
complete command reference.

## Mobile app

Install iOS dependencies from the repository root:

```sh
cd app
bundle install
cd ios
bundle exec pod install
cd ../..
```

Simulator builds need no signing configuration. For a device build, copy the
signing template and set `TACENDUM_DEVELOPMENT_TEAM`:

```sh
cp app/ios/Tacendum.xcconfig.example app/ios/Tacendum.local.xcconfig
```

Start Metro on port 8083 in shell 1:

```sh
pnpm --dir app start
```

Launch a client from shell 2:

```sh
pnpm --dir app ios
# or
pnpm --dir app android
```

Registration is one screen: the phone generates a keypair, signs a server nonce,
and uses that key as the account. An email address or username can be linked
later, optionally and revocably, for discovery. To see a safety number, tap
the conversation's name; the profile shows it under **Safety number**. On Android a reinstall
starts without the old identity key, so it creates a new account ID and
appears as a new contact; on iOS the key can survive a reinstall, and the app
then signs back in to the same account while that account exists. Identity
keys are immutable server-side, so a changed key on an existing conversation
has no benign explanation and blocks sending until reviewed. After accepting a
changed key,
compare the new number out of band before sending anything sensitive.

See [`app/README.md`](app/README.md) for platform-specific setup and checks.

## Groups

A new group message is sent as one ordinary pairwise libsignal message to each
eligible member; since version 1.2, the app leaves out members it treats as AI
agents. Retractions, group-wide changes (membership, the disappearing-message
timer, deleting the group for everyone, the history-shared notice), messages
queued by earlier versions and the set-up of a call another member started keep
their own audiences. There is no group key and no server-side roster; server
handlers receive ordinary pairwise sends and have no group model. Contents remain end-to-end encrypted, but the
server and Apple can infer group membership from traffic shape. Each leg's
26-character wire ID is pure CSPRNG output with no timestamp
(`packages/shared/src/msgid.ts`), so the legs do not provide an exact,
30-day-durable join key.

- The creator controls additions and removals. Anyone can leave, and leaving
  cannot be blocked or undone. Each phone folds membership claims locally;
  disagreement is shown rather than silently repaired
  (`packages/shared/src/group-fold.ts`).
- Text, photos, documents, voice notes, locations, replies, edits, deletes,
  and reactions use the same envelopes as 1:1 messages. Groups send no read
  receipts.
- The owner may share history. A visible row records who shared how much and
  with whom, while the disappearing-message timer prevents expired content
  from returning.
- A group shows a people icon where a person shows initials. Full notification previews use the
  group name; reduced previews reveal the sender but not content or the group
  name. Either level applies only while App Lock is off.
- The CLI supports `tacendum room
  create|list|show|add|remove|leave|accept|decline|send|delete`.

## Cryptographic boundary

There is no hand-written content cryptography. The main runtime uses, as
illustration:

- **libsignal:** X3DH/PQXDH key agreement, Double Ratchet messaging,
  ML-KEM/Kyber prekeys, identity and session operations, message and attachment
  encryption, the sign-in challenge signature verified by the server, and the
  Argon2 `PinHash` used by the registration-PIN verifier retained for encrypted
  backups.
- **Platform APIs:** secure randomness and credential storage, plus CryptoKit
  SHA-256 for group roster digests.
- **libwebrtc with BoringSSL:** DTLS-SRTP call media. Every DTLS fingerprint is
  authenticated through libsignal before use.
- **`node:crypto`, never for content:** the TURN relay-credential HMAC, a
  keyed relay pseudonym (the operator holds its secret, so the operator can
  link it to an account), session token digests, constant-time comparison of the waitlist origin secret, the
  ES256 signature on APNs provider tokens, and CSPRNG entropy for opaque IDs,
  nonces, and claim tokens on the server and CLI.
- **AWS SDK request signing:** S3 presigned URLs and CloudFront signed URLs,
  which are capability links to bytes already encrypted by the client.
- **`ws`:** standard WebSocket handshake SHA-1 and frame masking in the CLI
  and local host.

The list is illustrative, not complete. Test-only throwaway key generation
and digests also exist, and transport TLS is outside this
application-cryptography inventory. Any new cryptographic use should be
reviewed, and this inventory updated from the source tree rather than copied
from documentation.

## Tests

```sh
pnpm test
pnpm typecheck
pnpm lint
```

Some Vitest suites use DynamoDB Local and the active Docker context. Review
`vitest.config.ts` and run the
full suite only in an isolated development environment. Integration suites
require the relevant local services described above. Deployment end-to-end
verification uses infrastructure that is not included here. Mobile Jest
commands are documented in `app/README.md`.

## Threat model

### Server visibility and stored data

The server sees account identity public keys, sender and recipient metadata,
timing, and ciphertext sizes. A linked email address or username is stored only
as a keyed scrambling, never in plaintext. Clients generate private keys; the
server relays sealed envelopes.

Stored data includes public identity, signed, one-time, and Kyber prekeys;
queued message and attachment ciphertext; account rows containing a random
user ID, creation time, and account class; identity-key claims; SHA-256 session
token digests; pending sign-in challenges containing an identity key and
server nonce; single-use WebSocket tickets; live connection IDs; rate-limit
counters keyed by user ID or source IP; and APNs device-token rows.

An APNs device token is the capability to ring a phone. The client-facing
push-token API is write-only. Stored data never includes the plaintext of
ordinary relayed messages or private keys, and session tokens are stored only
as SHA-256 digests. Two things are stored differently: a report a person
chooses to send keeps the message excerpts they selected, for up to 180 days,
and a WebSocket ticket is a usable credential for its sixty-second, single-use
life. A plaintext-leak check sends a canary and asserts that it appears in no
retained log or stored payload.

### Active server compromise

A database dump yields no plaintext of ordinary relayed messages and no
session token, only digests; it does include any report excerpts people chose
to send, and any WebSocket ticket still within its minute. An actively
compromised server can substitute identity and prekey material when
two people first connect and can therefore intercept that new session from its
start. Safety numbers defend against this: they derive from both identity keys
and will not match when compared out of band after substitution.

Established sessions cannot be read retroactively or taken over silently. A
changed identity key blocks sending until it is reviewed.

### Network attacker

- Duplicated frames are dropped by `msgId` deduplication and an idempotent
  drain, and failed sends use bounded retries. This does not guarantee that
  every reordered or dropped group message is recovered.
- Ciphertext tampering causes libsignal decryption to fail; the message is
  rejected and never rendered.
- Identity substitution is exposed by trust-on-first-use pinning and safety
  numbers; a changed key blocks sending until it is accepted, and comparing
  the new number out of band is what verifies it.
- Sign-in requires a signature over a domain-tagged, API-origin-bound server
  nonce. Challenges expire after two minutes, are consumed atomically, and
  both auth routes are rate-limited per source IP. A signature induced by a
  hostile endpoint cannot be redeemed at the real service.
- Accounts cannot be enumerated through a phone directory. Accounts are named
  by public key, `/v1/auth` gives one generic response for absent and incorrect
  challenges, and identity keys are excluded from retained logs.
- Per-token, per-IP, and per-(caller,target) limits, transport payload caps,
  and a per-sender WebSocket send limit bound resource use.

### App lock and duress

An optional passcode gates the UI. A duress entry at the same lock screen opens
a decoy workspace with invented contacts, garbled messages, and the user's real
profile, rendered by the normal screens without network activity. The user
chooses one code, with no independently chosen second secret. Recognition is
explained by the app during setup and implemented in `app/src/lock.ts`, but is
not described here.

The decoy uses platform randomness and a bundled name corpus and derives
nothing from real chats. It is a presentation gate, not an encryption
boundary; at-rest protection remains iOS Data Protection. It can mislead a
coercer who does not know the feature exists, but not an informed adversary who
demands the real conversations. There is no passcode recovery; forgetting it
means deleting and reinstalling the app, which loses this device's local
history. On Android the reinstall also loses the identity, so the app starts
again as a new account with a new ID. On iOS the identity key can survive a
reinstall, and while it does, App Lock stays on with the forgotten code.

### Known residuals

- `decryptEnvelope` advances the native ratchet before writing plaintext to
  SQLite. A crash in that narrow window loses one message.
- iOS at-rest encryption is iOS Data Protection, which the simulator does not
  enforce.
- `challenge_expired` remains distinct from `invalid_challenge`, revealing
  that a challenge had been pending so the client can request a new one rather
  than retry blindly.

### Identity scope

Sealed sender is not implemented. Linked devices are separately keyed accounts
joined by verified device-linking certificates; identity private keys are not
shared between devices.

Calls use libwebrtc DTLS-SRTP and authenticate every DTLS fingerprint through
libsignal. Groups use pairwise ratchets and expose the traffic-shape limitation
described above.

### Push notifications

The iOS app declares the `voip` and `audio` background modes. PushKit wakes a
locked phone for calls. Alert pushes carry queued ciphertext to a notification
service extension, which decrypts a preview on-device under the lock and
duress policy. While App Lock is on, no message or missed-call notification
shows a name or any message words, at any time; the preview level you choose
applies only while App Lock is off. With Field Mode on, or in a session opened
with a duress code, notifications are generic. A missed-call notice names the
caller only when a message notice would name its sender. Each time the app
labels a ringing call on the system's incoming-call screen, it names the caller
only if a message notice would name its sender at that moment, and otherwise
shows no name; a name already showing is not taken back if that changes while
the phone rings.

The server exposes write-only `PUT` and `DELETE /v1/push-token` routes, stores
device tokens separately, and gives only the dedicated push-worker role access
to the APNs signing key. A fresh deployment contains a placeholder secret;
pushes remain disabled until an operator supplies the APNs `.p8` key. SMS is
limited to the feature-gated account phone-verification path described above;
it is not a message transport.

## Reporting a security problem

Do not open a public issue. Email **security@tacendum.com** and see
[`SECURITY.md`](SECURITY.md) for scope and reporting terms.

## Commercial deployments and independence

Mirana Technologies Inc. offers commercial self-hosted and private
infrastructure deployments. Contact
[hello@tacendum.com](mailto:hello@tacendum.com).

Product names identify factual dependencies only. Tacendum is independent
and is not affiliated with, sponsored by, or endorsed by Signal Messenger or
any named platform provider. Trademarks belong to their respective owners.
