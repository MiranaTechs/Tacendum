# @tacendum/cli

Tacendum's end-to-end encrypted proof client for the command line, included
in this repository as source. It registers an account from a keypair, sends
and receives messages and files, and takes part in rooms, speaking the same
protocol as the Tacendum app. Its calls are a signalling test: they carry
fixture media descriptions (SDP), and no microphone, camera or media playback
is involved. It is also the client the repository's end-to-end checks drive.

Message bodies are encrypted with the Signal protocol via
[libsignal](https://github.com/signalapp/libsignal), and the server relays
ordinary messages as ciphertext it cannot read. A file's bytes are encrypted
with AES-GCM, under a key that travels only inside the Signal-encrypted
message.

## Build and run from source

The package is private and is not published to a registry, so there is no
install from one: you build it from this repository, at the tag of the release
you want.

```
git clone --branch v1.2-b36 https://github.com/MiranaTechs/Tacendum
cd Tacendum
pnpm install
pnpm --filter @tacendum/cli build      # -> packages/cli/dist/main.js
node packages/cli/dist/main.js --help
```

`pnpm install` installs the whole workspace, whose app declares Node.js 22.11
or newer; this release was built and checked with Node.js 22.21.1 and pnpm
11.10.0. The built file itself runs on Node.js **20.12 or newer** (it uses
`process.loadEnvFile`, added in 20.12). `@signalapp/libsignal-client` ships
prebuilt native binaries for macOS, Linux and Windows on x64 and arm64; there
is nothing to compile.

The examples below write `tacendum`; with the build above, that is
`node packages/cli/dist/main.js` run from the clone, or
`node <clone>/packages/cli/dist/main.js` from anywhere.

Check what you built:

```
tacendum --version
```

It prints the version, the commit the build came from, and the AGPL source
URL — the licence obligation travels with the executable, not with the
repository you cloned. A commit ending in `-dirty` means the tree that built
that copy had uncommitted changes under `packages/cli`, `packages/shared` or
`LICENSE`, so it is not any published commit. The build writes the full
licence text beside the executable, as `dist/LICENSE`.

Supported operating systems: **macOS and Linux**. The credential backends
are the macOS Keychain and libsecret on Linux, with a `0600` file as the
headless fallback (see `tacendum credential` below). **Windows is not
supported**: no Windows credential backend exists, and the file fallback's
`0600` posture is a POSIX permission assumption that Windows does not honor,
so the CLI refuses to run there rather than store a credential it cannot
protect.

## Commands

```
tacendum register <name>
tacendum whoami <name>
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
tacendum room create|list|show|add|remove|accept|decline|leave|delete|send ...
tacendum safety <name> <peer>
tacendum trust <name> <peer>
tacendum credential <name> [--migrate [--remove-file]]
tacendum consent revoke <account> <agent-id>
tacendum consent list <account>
tacendum teardown [--dry-run] [--yes] [--purge-local] [<project-dir>...]
tacendum --version
```

`<name>`, `<from>` and `<account>` are local account names on this machine.
`<to>` and `<peer>` are a local account name or a bare 26-character user id.
Global flags: `--json` (machine-readable stdout), `--plain` (stable output,
no colour, no spinner; implied by `NO_COLOR`), `--help`, `--version`.
`tacendum --help` prints every option.

### `tacendum register` — an account is a keypair

```
tacendum register alice
tacendum whoami alice
```

There is no phone number and nothing to prompt for: the identity keypair
generated on this machine is the account. `register` signs a server
challenge with it, and the server mints a user id for a new key or returns the
existing one, so running `register` again is a sign-in. `whoami` prints the
account's user id, which is the address other people send to. The names
`state` and `locks`, in any mix of capitals, are reserved: they are the
folders a home's accounts share.

### `tacendum send`, `listen` and `sync` — messages and files

```
tacendum send alice 01ARZ3NDEKTSV4RRFFQ69G5FAV "the build is green"
make build 2>&1 | tail -n 20 | tacendum send alice bob --title "build log"
tacendum send alice bob --attach report.pdf
tacendum listen alice
```

A body given as an argument can be read back later from your shell history
and, while the command runs, from the process list other users of the machine
can see; give anything private on stdin instead. A body of exactly `-`, or an
omitted body when stdin is not a terminal, is read from stdin; to send a
literal `-`, pipe it: `printf -- - | tacendum send <from> <to>`. `--attach`
sends a file as an end-to-end encrypted attachment: its bytes are encrypted
with AES-GCM and uploaded once, and the key travels only inside the
Signal-encrypted message.

Messages sent while nothing is listening wait on the server as ciphertext.
The queue's expiry setting is 30 days: a message not delivered by then is no
longer offered for delivery, which says when it stops being delivered, not
when its stored bytes are erased. `listen` holds a connection open and prints
what arrives until it is stopped; `sync` drains the queue into the account's
local message log and exits, which is the whole cron shape:

```
*/10 * * * *  tacendum sync alice
```

Add `--save-dir <dir>` to either to fetch, decrypt and save, at receive time,
the files people send you in one-to-one messages. Without it, such a file
shows only as a line of output (`[file <name> (<size> bytes)]`) and cannot be
fetched later: the message log keeps no line, id or key for it. A file sent
in a room is not saved either way.

### `tacendum inbox` — read what arrived, and stop keeping it

```
tacendum inbox alice --unread
tacendum inbox alice --peek --limit 5
tacendum inbox alice --purge
```

What `listen` and `sync` receive is kept in the account's local message log
(`<TACENDUM_HOME>/state/<name>/messages.jsonl`) as decrypted text: the words
people sent you, readable by anyone who can read that file. `inbox` reads the
log newest-first and prints the bodies and the senders' ids, and
`inbox --json` prints them too, on purpose.

**Reading marks read, and marking read is not bookkeeping**: it starts the
retention clock that purges the body from disk on the first pass at least 24
hours later, leaving the routing metadata behind — id, peer, timestamp, byte
count, and the reply and room fields when the message carried them. `--peek`
prints without marking, so the same messages print again next time. `--purge`
skips the listing and removes consumed bodies now. `--peer <id>` filters,
`--limit N` bounds (default 20; `0` = all), `--unread` shows only what has not
been read.

Retention acts only during a pass, and a pass happens when `listen`, `sync`,
`inbox` or a call opens the log: there is no daemon. A pass purges each body read at
least 24 hours before and drops every row older than 30 days. A log that no
command opens keeps everything in it, bodies included, until the next pass.

### `tacendum room` — group chat

```
tacendum room create alice "release" <member-id> <member-id>
tacendum room list alice
tacendum room send alice <group-id> "shipping at five"
```

A room has no group key and no server roster; each client works out the
roster for itself. A new message goes as one pairwise-encrypted copy to each
eligible member: an AI agent that this machine's records or the room's own
records name gets none, and neither does an account this account granted
AI-agent consent to. Room-wide changes, such as membership and the room's
deletion, and retractions keep their own audiences. Adding and removing other
members, and `delete --everyone`, count only from the room's owner; `accept`
and `decline` answer an invitation. `tacendum room --help` has the detail.

### `tacendum call` — call signalling

A call here is a signalling test. `call <from> <to>` places one (`--video`
asks for video), `listen --calls` answers them (`--auto-answer` or
`--auto-decline` settles each without a person at the keyboard), and
`call --group` holds a small group call. The offers, answers and connection
candidates travel Signal-encrypted over the real socket, but they describe
fixture media: no microphone, camera or playback is opened, and no one's
voice or picture is sent. `listen --calls` stops after `--seconds N` (default
30; `0` waits until it is stopped); plain `listen` has no time limit. A live
call prints human-readable lines and does not honour `--json`; the machine
view of a call is `calllog` (one JSON row per finished call) and `gcall` (one
JSON object of the current group-call state).

### `tacendum safety` and `trust` — who you are talking to

The first time a peer's identity key is seen it is pinned (trust on first
use). If a pinned key changes, the peer's new messages are held unread and
sends to the peer are refused with exit 6. The server does not let an
account change its identity key, and a reinstall either keeps the old key or
gets a new user id (below), so a different key under the same user id needs
explaining before you accept it. To go on:

1. Raise the change with the peer, in person or on a channel you already
   trust, before you accept the new key.
2. Run `tacendum trust <name> <peer>`. It removes the old pin and the session
   built on it, and it refuses when no key change is pending.
3. Exchange one message with nothing sensitive in it. That pins the new key
   and sets up a new session.
4. Compare the new safety number, `tacendum safety <name> <peer>`, with the
   peer out of band.
5. Only then send anything sensitive again.

Someone who reinstalls the app without keeping its old identity key gets a new
account with a new user id. That is not a key change: they reach you as a new
contact, to verify as one. A reinstall that keeps the old key keeps the
account, while it still exists, and its user id.

### `tacendum doctor` — the first thing to run when something goes quiet

```
tacendum doctor alice
```

Prints one PASS/FAIL line per check with a specific remedy on each failure,
and exits non-zero if any check failed. The checks are the store directory and
its permissions, the identity key, the credential backend's ability to
answer, the API's reachability, the machine clock's skew against the server,
the session token's validity, and the WebSocket dial. A check that cannot run
is reported as a FAIL that says why — never a skip and never a pass. It
observes and never repairs: running it cannot renew a token that was about to
fail tonight at cron time.

### `tacendum credential` — where the account key lives

```
tacendum credential alice            # report the storage backend in use
tacendum credential alice --migrate  # move it into the OS keychain
```

The credential is the identity keypair that _is_ the account. It starts as a
`0600` file under `~/.tacendum/<name>/`. The first time a command that names
the account runs where an OS keychain (macOS Keychain, or libsecret on Linux)
can be used, the credential is moved into it automatically, read back to
check it, and the file is kept as a fallback. `--migrate` does the same on
request and reports any failure; the file stays as the fallback for a locked
or unreachable keychain unless you add `--remove-file`. Set
`TACENDUM_CREDENTIAL_STORE=file` to keep the credential in the file. Headless
machines without a keychain keep the file — the same posture as an ssh key.

### `tacendum consent` — withdraw a consent you gave an agent

```
tacendum consent list alice
tacendum consent revoke alice <agent-id>
```

Earlier versions of this CLI could let an ordinary account consent to
exchange messages with an AI agent account. Granting is no longer offered;
withdrawing is. `consent list` prints this machine's own record of the
consents it granted (the server keeps no readable list, and a consent given
from another machine is not in it), and `consent revoke` withdraws one. The
server then refuses new messages between you and that agent that only the
consent allowed. A revoke does not end a relationship the server knows
separately: if you own the agent, or your account is linked with its owner's,
messages between you still go through. Messages already queued before the
revoke, and notifications already on their way, can still arrive until the
queue's 30-day expiry setting lets them go. A consent belongs to the account
that gave it: an account on a new installation never had it.

While this machine holds the record of a consent an account gave an agent
with an earlier build, this CLI does not send that agent messages, call it,
answer its calls or add it to rooms from that account, until `consent revoke`
removes the record; what the agent sends you still arrives. In the same way, this CLI
refuses, before anything is sent, to message an account this machine's
records name as an AI agent — a machine the account adopted, or an
integration account kept in this home — and in a room it also leaves out the
members the owner recorded as agents and anyone it has seen post words marked
as an agent's. With no such record, it sends, and the server decides.

## Retiring an agent install

Earlier versions of this CLI could also install AI-agent integrations: hooks
and MCP server entries in the configuration of Claude Code, Claude desktop,
Codex, Cursor and Gemini, login services, and integration accounts.
`tacendum teardown` removes what those installs put on a machine and retires
their accounts.

**If you previously asked Tacendum to delete your own account, retiring your
last machine can let that deletion finish the next time you unlock the app.
Your account and its local data can be deleted without another question.**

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
`state` or `locks`, which only an older version could create, has a folder
the home's other accounts share, so teardown does not act on it: its owner's
phone can disconnect it, and its own files are removed by hand from that
folder, never the folder itself. An account whose profile changes while
teardown runs, or whose key is not the one its profile records, is not
deleted.

`--json` prints one JSON record for the plan, then one for the result
(`--dry-run`: the plan only). Both name the server's whole address in `api`;
the result lists the host files and services it changed in `completed`, and
gives each account a `status` — among them `not-confirmed`, `unconfirmed`,
`changed`, `linked` and `reserved`.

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

| Code | Meaning for `teardown`                                              |
| ---: | ------------------------------------------------------------------- |
|    0 | Nothing teardown can act on is left; what it only reports is listed under next steps (for `--dry-run`: nothing stands in the way) |
|    1 | Something was left; the report says what and why                    |
|    3 | Auth: a sign-in was refused, or this server could not confirm an account's retirement; its key and local files were kept |
|    4 | Network: the server could not be reached, or a deletion's answer was lost; run it again against the same server |
|    7 | Timeout: as for 4                                                   |
|    8 | Rate-limited: wait, then run it again                               |
|    9 | Usage: a bad argument, or the plan was not confirmed                |

Integration accounts are no longer supported by any other command of this
CLI.

## Exit codes

The numbers are a published contract: appended to, never renumbered.

| Code | Slug (`--json`) | Meaning                                                                                                                                                                                                                                                                                              | Retry?             |
| ---: | --------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------ |
|    0 | `ok`            | Success                                                                                                                                                                                                                                                                                              | —                  |
|    1 | `error`         | Unclassified failure                                                                                                                                                                                                                                                                                 | May help           |
|    3 | `auth`          | The credential is unusable: the server no longer accepts the account (deleted, revoked, a refused handshake), or the local credential is gone or is not one this CLI wrote. The error names the remedy — restore `identity.json` from backup when the credential itself is lost or corrupt (the key IS the account and cannot be re-minted). Do not loop | No                 |
|    4 | `network`       | Server unreachable, the transport failed, or the server answered 5xx                                                                                                                                                                                                                                 | May help           |
|    5 | `recipient`     | The recipient could not be addressed: no such user, no prekeys to open a session with, or the argument is neither a full 26-character id nor a known local name                                                                                                                                      | No                 |
|    6 | `safety`        | Peer's safety number changed; send refused — see `tacendum safety` and `trust` above                                                                                                                                                                                                                | Not until verified |
|    7 | `timeout`       | A bounded wait expired with nothing decided: no receipt (or other awaited server frame) arrived in time                                                                                                                                                                                             | May help           |
|    8 | `rate_limited`  | Rate limited — an HTTP 429, or the server's `rate_limited` WebSocket error frame. Wait, then retry the same thing                                                                                                                                                                                    | Yes, after waiting |
|    9 | `usage`         | The command line was wrong                                                                                                                                                                                                                                                                           | No                 |
|   10 | `refused`       | Refused permanently: the server said no (for example, a message to an AI agent account that has no consent from you), or this CLI refused the command before sending anything                                                                                                                       | No                 |

**2 is deliberately never used.** Claude Code, Cursor and Gemini CLI treat a
hook's exit code 2 as "block the action", and earlier versions of this CLI ran
inside those hooks. The code stays unused, so a hook that still calls this
CLI can never be turned into a block by one of its failures — not even a
mistyped flag.

## Security posture, in plain language

- **End-to-end encrypted messages.** Message bodies are encrypted on your
  machine with the Signal protocol via libsignal and decrypted only by the
  recipient's device. The server stores and relays ordinary messages as
  ciphertext, with the public keys and routing metadata (who sent to whom, and
  when) it needs to deliver them. A file's bytes are encrypted with AES-GCM,
  under a key that travels only inside the Signal-encrypted message.
- **Keys stay on your machines.** An account is its keypair. Nothing here
  ever asks the server (or you) for a password, and the private key is never
  passed on a process argument list.
- **A sender is a key, not a label.** Each peer's identity key is pinned on
  first contact; if it changes, sends are refused (exit 6) until you follow
  the steps under `tacendum safety` and `trust` above.
- **Plaintext is where you asked to read it.** Decrypted messages are kept in
  the account's local message log; `listen`, `sync` and `inbox` print them,
  and their `--json` records carry message bodies and peer ids on purpose.
  Protect the machine and its `TACENDUM_HOME` accordingly, and give private
  text on stdin rather than as an argument.
- **Credentials stay out of output.** The credential is kept out of output,
  error messages and subprocess argument lists by design. The local account
  names you chose do appear in the CLI's own output (they are how it talks
  about your accounts) and in the OS keychain item coordinates — so name
  accounts like accounts, not like secrets.
- **Credential at rest**: a `0600` file. Where an OS keychain can be used
  and `TACENDUM_CREDENTIAL_STORE=file` is not set, a command that names the
  account copies the credential into the keychain and reads the copy back;
  once that succeeds the credential is kept in both, and the file stays as a
  fallback unless `--migrate --remove-file` deletes it (see `tacendum
  credential` above).
- **Where it connects.** Every request goes to the configured API, or, for a
  file's bytes, to the object-storage URL that API issued for that one file;
  the socket goes to the configured WebSocket. A redirect is refused, never
  followed.

Threat-model honesty: the server operator can see traffic metadata, and
anyone holding an account's credential file can send messages as that
account.

## Configuration

| Variable                    | Meaning                                        | Default                    |
| --------------------------- | ---------------------------------------------- | -------------------------- |
| `TACENDUM_API`              | REST base URL                                  | `https://api.tacendum.com` |
| `TACENDUM_WS`               | WebSocket URL                                  | `wss://ws.tacendum.com`    |
| `TACENDUM_HOME`             | Client store root                              | `~/.tacendum`              |
| `TACENDUM_CREDENTIAL_STORE` | `file` keeps the credential in its `0600` file | the OS keychain, if any    |
| `NO_COLOR`                  | Implies `--plain`                              | —                          |

## License

**AGPL-3.0-only.** The build writes the full licence text beside the
executable (`dist/LICENSE`), and `tacendum --version` prints the source
repository URL: <https://github.com/MiranaTechs/Tacendum>. The CLI links
`@signalapp/libsignal-client` (Copyright Signal Messenger, LLC), which is
itself AGPL-3.0-only and is installed as a regular npm dependency, not
bundled into this package's code.

This is an independent project; it is not affiliated with or endorsed by
Signal Messenger, LLC.
