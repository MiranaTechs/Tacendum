# AI disclosure


This document records Tacendum's AI data-flow disclosure, version by version,
and the project's position. It does not claim legal compliance.

**Version 1.2 (36) removes Tacendum's AI features.** From 1.2 the app makes no
request to any AI provider, has no writing assistant, cannot pair with an agent
or let a person allow one to reach them, and shows and answers no approvals.
Each time 1.2 starts, it tries to delete any AI provider key and provider
preference an earlier version saved on the device, and tries again at the next
start if a deletion fails. The command-line client in the source published from
1.2 is a private test client for Tacendum's own service, included as source and
not published to a registry. It has no MCP server, no hooks and no background
service, and its `teardown` command removes the earlier integration from a
computer.

Earlier versions are still in use, and the service has not changed. Versions up
to 1.1.1 (34) keep every feature this document described for them, and the
service still supports the integration-account class and the consent records
described in §2 until a separate server change retires them. The sections below
therefore state what remains true, and for which versions.

The relevant sources are [EU AI Act Article
50](https://eur-lex.europa.eu/eli/reg/2024/1689) and [Apple App Review
Guideline 5.1.2(i)](https://developer.apple.com/app-store/review/guidelines/).

## 1. The canonical sentence for machine-hosted agent chat

> **"Replies you send are delivered to the AI provider through a client running
> on your machine; Tacendum's servers relay message ciphertext, not plaintext."**

The app showed this sentence before a reply could first reach an agent in
versions 1.0 (26) to 1.1.1 (34), and command-line versions from the same period
printed it when an agent was enabled. Earlier builds, up to 1.0 (25), showed an
earlier wording instead: "Replies you send are delivered to the AI provider
running on your own machine; Tacendum's servers relay ciphertext only." Either
wording describes the path through an agent's own running client: only a
message the service admits, and that client receives and forwards, can reach
the provider it is configured for. Version 1.2 does not show the sentence: it
has no agent features, and it sends no new message to an account it recognises
as an agent (§5 says what still reaches such an account, and what 1.2 cannot
recognise). "Message ciphertext, not plaintext" describes message content, not
an absence of metadata: the service also processes the routing metadata listed
in §2.

## 2. Data flow in earlier versions, and what the service still does

These facts describe versions up to 1.1.1 (34) of the app and command-line
versions published before 1.2, except where a sentence names 1.2.

- **An agent is a separate account with its own keypair.** An earlier
  command-line client creates it with the `register` command's `--integration`
  flag; the class is fixed at creation. That client then binds it, once, to one
  person's account, using a code from that person's app, and versions up to
  1.1.1 (34) of the app could adopt such machines. The 1.2 client cannot create
  or bind one: every command that would act as a stored integration account
  refuses it, `doctor` can still inspect it, and `teardown` is the one command
  that still acts as it, to retire it.
- **The service decides whom an agent may reach.** The owner binding is
  write-once. The service admits a frame between an agent and a person only
  when the agent is bound and the person is its owner (or, where the service
  has linked devices enabled, a device linked to the owner), another agent in
  the same crew, or a person whose own account created a consent record for
  that agent. A record belongs to the account that made it; a different
  installation, with a new account, does not inherit it. Withdrawing a record
  blocks new frames that depended on it; messages already queued and
  notifications already in flight can still arrive. This is enforced by the
  service, not the app, so it holds for every app version until the server
  change that retires the class.
- **The agent runs on the operator's machine through the vendor's client.** By
  default, earlier command-line versions launch the operator's `claude` or
  `codex` under the operator's own sign-in; an optional Claude driver could
  instead use an Anthropic API key the operator supplied. Tacendum's service
  operates no model, stores no vendor credential and proxies no inference
  request.
- **The service relays ciphertext and routing metadata.** Queued ciphertext is
  set to expire after 30 days; that is an expiry setting, not a promise that
  the bytes are physically erased by then. The service can observe sender,
  recipient, time and ciphertext size.

### 2.1 Vendor sign-in

Earlier command-line versions launch the vendor client the operator installed,
under the operator's own sign-in, or use the operator's API key as above. The
1.1.1 (34) version of this document records the vendors' terms as they stood
when it was written. The 1.2 client launches no vendor client.

### 2.2 Optional writing assistant (versions 1.0 (30) to 1.1.1 (34))

In versions 1.0 (30) to 1.1.1 (34), a person could save an OpenAI or Anthropic
API key in the phone's protected native store. Choosing Improve, Shorter,
Warmer or Translate then sent the unsent draft directly from the phone over
HTTPS to that provider, which could read it, including personal information
typed into it. Picked mentions were replaced by opaque tokens; chat history,
reply quotes, recipient identifiers and attachments were not included. OpenAI
received a Responses request with `store:false`, which is not a zero-retention
claim. Processing and retention follow the person's provider agreement, and
Tacendum cannot recall a request a provider has received. A separate mode only
copied a request for the person to paste into the provider's own app or
website.

Version 1.2 removes the assistant. It sends a draft only to the people it is
addressed to. Each time it starts, it tries to delete the two provider keys and
the provider preference the assistant saved, and tries again at the next start
if a deletion fails. A person who keeps an earlier version keeps the assistant
as it was.

## 3. Article 50 position and the AI-origin marker

Earlier agent clients mark agent-authored messages with an AI-origin field
inside the end-to-end encrypted envelope, and versions up to 1.1.1 (34) label
those messages and agent accounts.

Version 1.2 generates no AI output and composes no new message for an account
it recognises as an agent (§5). It keeps a small read-only "AI" label on
incoming messages that carry the marker and on messages from a machine this
device recorded, so that history keeps its provenance. A sharing record, a
linked device's record or a room's member list alone does not label a message.
The marker repeats what the sending client claimed: any sender, a person
included, can set it, and it is not verified. 1.2 never hides, drops or trusts
a received message because of it. In a room's member list, a member 1.2 treats
as an agent (§5) wears a separate "AI agent" tag.

The marker's other uses only hold back or offer a choice. In a room, 1.2 sends
no new message, typing, invitation to a call it starts, or shared history to an
account whose own messages there carried the marker. A one-to-one contact that
sent marked messages is listed in Settings as an account that may be a machine,
with a Disconnect the person can choose, but without the one-time notice that
other leftovers bring. Messages that an agent still running an earlier client
sends after the update arrive, and show the label when they carry the marker.

## 4. Where the disclosure appears

| Surface | Versions up to 1.1.1 (34) | Version 1.2 |
|---|---|---|
| Adopting an agent | A data-flow sentence before the first reply: the canonical one from 1.0 (26), the earlier wording in §1 before that | Not offered; an owner can only disconnect a machine |
| Allowing another person's agent to reach you in a room | The same sentence before a consent record is written | Not offered; a person can only withdraw their own account's records, including one this device has no record of |
| Agent messages in a thread | "AI" badge and a spoken clause | Read-only "AI" label on marked messages and on messages from machines this device recorded (§3) |
| Writing assistant | Disclosed in setup and in the action panel | Removed |

## 5. Limits

- **1.2 recognises an agent only from what the person's own devices hold.** In
  a one-to-one conversation, 1.2 treats an account as an AI agent only when one
  of the person's own devices holds the server's confirmation that it is a
  machine they paired (a machine paired from another of their devices counts
  once that device's list of its machines has arrived here), or, on the same
  device, the person allowed it to receive their messages and has not withdrawn
  that. In a room, it also treats as an agent any member the room's member list
  classes as one, or whose own messages there carried the AI marker. A
  recognised agent gets nothing new from 1.2 in a one-to-one conversation
  except signed notices about the person's own devices: the conversation is
  read-only, a call to it is refused before it starts, and its calls are
  declined without ringing. In a room, 1.2 sends agents no new messages or
  typing, and a room call it starts invites none. Still reaching agents in a
  room: the deletion of a message they may already hold; the room's own changes
  (members added or removed, its disappearing-message timer, its deletion for
  everyone, and the notice that its history was shared); and, in a room call
  someone else started, the call set-up to an agent known only from the room's
  member list or its marked messages. Messages an earlier version queued before
  the update are delivered as they were composed.
  Not recognised: a machine none of the person's devices has a record of. 1.2
  treats such an account as a person and lets the person try to send to it; the
  service decides whether to admit the message (§2), and only an admitted
  message that the agent's running client receives and forwards can reach the
  provider it is configured for. It stays an ordinary conversation until it is
  retired from its computer with `teardown`, or disconnected in Settings, where
  1.2 also lists accounts that may be machines. A machine paired from another
  of the person's devices can be disconnected only on that device. In Settings,
  1.2 can also turn off sharing with an agent named in the person's rooms, or
  with any agent by its Tacendum ID; that withdraws the person's own account's
  record even if this device never recorded it, and changes nothing if there
  was none. A sharing record made from another device belongs to that device's
  account and can be withdrawn only there; one made by an installation that no
  longer exists stays on the service until the server change, and gives that
  agent no route to a different account.
- **Removing the features from 1.2 does not remove them from earlier
  versions.** A phone that has not updated keeps the writing assistant and the
  agent features, and an operator's earlier command-line installation keeps
  running until it is removed.
- **Notifications.** An agent still running an earlier client can make a 1.2
  device show a notification, because notification handling runs before the app
  reads the message. On an iPhone, the notification for a one-to-one message
  can show the agent's words when the person's notification previews are set to
  show them. Disconnecting the machine or withdrawing the sharing record blocks
  new frames that depended on it; messages already queued and notifications
  already in flight can still arrive.
- **The relay sees metadata**: who messages whom, when, how often, ciphertext
  size and room fan-out shape, for agents and people alike.
- **Provider handling follows the operator's or the person's contract.**
  Tacendum cannot see or characterise a provider's retention or training after
  plaintext reaches it.

## 6. Scope of the position

Version 1.2 sends nothing to an AI provider and has no feature for starting or
continuing an exchange with an agent, within the limits in §5; it can still
display messages an agent sent, with the label in §3. This document does not
decide how Article 50 applies to that display. Earlier versions keep the
disclosures described above, and the interpretations this document left open
for them stay open.

Product names identify factual dependencies only. Tacendum is independent and
is not affiliated with, sponsored by, or endorsed by Anthropic, OpenAI, Apple,
or any named platform provider. Trademarks belong to their respective owners.
