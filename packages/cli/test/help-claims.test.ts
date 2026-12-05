import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';

/**
 * What `tacendum --help` and `tacendum teardown --help` say, read from the
 * source that prints them: main.ts cannot be imported here, because importing
 * it runs the CLI. Each claim below is one the code makes true; the comment on
 * each names where.
 */
const mainSrc = readFileSync(fileURLToPath(new URL('../src/main.ts', import.meta.url)), 'utf8');

/** The text of a `const NAME = \`…\`;` help block, its escaped backticks undone. */
function helpBlock(name: string): string {
  const start = mainSrc.indexOf(`const ${name} = \``);
  expect(start, `${name} is not in main.ts`).toBeGreaterThan(-1);
  const end = mainSrc.indexOf('`;\n', start);
  expect(end, `${name} has no end`).toBeGreaterThan(start);
  return mainSrc.slice(start, end).replace(/\\`/g, '`');
}

/** Whitespace collapsed, so a re-wrapped line cannot turn a true claim red. */
const prose = (text: string): string => text.replace(/\s+/g, ' ');

const help = helpBlock('HELP');
const teardownHelp = helpBlock('TEARDOWN_HELP');

describe('tacendum --help', () => {
  it('gives plain listen and listen --calls their own usage lines: --seconds bounds only the call listener', () => {
    // main.ts `listen`: `--seconds` reaches `cmdListenCalls` only; plain
    // `cmdListen` runs until it is stopped.
    expect(help).toContain('  tacendum listen <name> [--save-dir <dir>]\n');
    expect(help).toContain(
      '  tacendum listen <name> --calls [--group] [--auto-answer|--auto-decline]\n' +
        '                         [--seconds N] [--leave-after N]\n',
    );
    expect(help).not.toContain('[--seconds N] [--leave-after N] [--save-dir <dir>]');
    expect(prose(help)).toContain(
      'listen --calls stops after --seconds N (default 30; 0 = until stopped); plain listen runs ' +
        'until it is stopped.',
    );
  });

  it('says a call is a signalling test with fixture SDP (call.ts `fixtureSdp`)', () => {
    expect(prose(help)).toContain(
      'call and listen --calls are a signalling test with fixture SDP: no microphone, camera or ' +
        'playback.',
    );
  });

  it('says --save-dir saves the files of 1:1 messages and that the file line is output only', () => {
    // inbound.ts saves a top-level `file` body only; render.ts `maySpool`
    // keeps no row for it (attachment-output.test.ts).
    expect(prose(help)).toContain('files sent to you in 1:1 messages are fetched');
    expect(prose(help)).toContain('Without it the output shows [file <name> (<size> bytes)]');
    expect(prose(help)).toContain('the message log keeps no line, id or key for it');
    expect(prose(help)).toContain('Files sent in rooms are not saved.');
  });

  it('says how a file is encrypted (attachments.ts: AES-GCM, the key inside the Signal message)', () => {
    expect(prose(help)).toContain(
      'its bytes are encrypted with AES-GCM and uploaded once, and the key travels only inside ' +
        'the Signal-encrypted message',
    );
  });

  it('says where plaintext is on purpose: the log, inbox and the --json records', () => {
    expect(prose(help)).toContain(
      'The log holds decrypted text. inbox reads it newest-first, prints bodies and peer ids ' +
        '(so does --json)',
    );
    expect(prose(help)).toContain(
      'the records of listen, sync and inbox carry message bodies and peer ids',
    );
    expect(prose(help)).toContain(
      'a body given as an argument can show in shell history and in process listings; give ' +
        'private text on stdin',
    );
  });

  it('says retention acts when a command opens the log (main.ts and call-session.ts `applyRetention`)', () => {
    expect(prose(help)).toContain(
      'retention acts only when listen, sync, inbox or a call opens the log',
    );
  });

  it('says commands move the credential into a keychain on their own (main.ts `requireAccount`)', () => {
    expect(prose(help)).toContain(
      'as other commands also do once on their own when a keychain can be used',
    );
  });

  it('says a new room message reaches the eligible members and leaves out the agents and consent grantees this machine’s or the room’s records name', () => {
    // room-commands.ts `sendRoomMessage`: `roomAgentIds` (the room's classes
    // and AI-marked authors, and this machine's agents) and the grants.
    expect(prose(help)).toContain(
      'A new message goes as one encrypted copy to each eligible member, leaving out the AI ' +
        "agents this machine's records or the room's own records name, and the accounts this " +
        'account granted AI-agent consent to; membership changes and retractions keep their own ' +
        'audiences.',
    );
    expect(help).not.toContain('never to an AI agent');
    expect(help).not.toContain('A room is N pairwise-encrypted legs');
  });

  it('says what a consent record on this machine still restricts (retired-agents.ts)', () => {
    expect(prose(help)).toContain(
      'While this machine holds the record of that consent, this CLI does not message that ' +
        'account, call it, answer its calls or add it to a room, and leaves it out of new room ' +
        'messages; room membership changes and retractions keep their own audiences. What it ' +
        'sends you still arrives.',
    );
  });

  it('says where requests go and that a redirect is never followed (api.ts `NO_REDIRECTS`)', () => {
    expect(prose(help)).toContain(
      'Requests go only to the configured API and WebSocket, and to the storage URL the API ' +
        'issues for an attachment; a redirect is refused, never followed.',
    );
  });

  it('says --purge-local acts only on accounts this machine set out to delete on that server, once the server has answered for them', () => {
    expect(prose(help)).toContain(
      'With --purge-local it also removes the local files of each account this machine set out ' +
        'to delete on that server, once the server has answered that the deletion succeeded or ' +
        "has refused a later sign-in with the account's key, and of no other.",
    );
  });
});

describe('tacendum teardown --help', () => {
  it('says --purge-local needs this machine’s record and this server’s answer, and what happens without them', () => {
    // teardown.ts: only a deleted receipt for this server, account and key
    // lets the purge act; keychain.ts reports the item's fate.
    const text = prose(teardownHelp);
    expect(text).toContain(
      'account this machine set out to delete on this server: exactly that account (same server ' +
        'address and path, same account id, same key), once the server has answered that the ' +
        'deletion succeeded or has refused a later sign-in with that key for that account, in ' +
        'this run or an earlier one. Without both, no local file or keychain item of the account ' +
        'is removed ("This server could not confirm retirement"); host entries and login ' +
        'services are removed either way.',
    );
    expect(text).toContain(
      'It says what happened to each keychain item: removed; none; or not removed, because the ' +
        "keychain could not be reached or cleaned, and then nothing in the account's folder is " +
        'removed and a later run can finish.',
    );
    expect(text).toContain('left for you to inspect');
    expect(text).not.toContain('phone no longer lists');
  });

  it('says it runs as the user whose install this is, never as root (teardown.ts root refusal)', () => {
    expect(prose(teardownHelp)).toContain(
      'run it as the user whose agent install this is: it does not run as root.',
    );
  });

  it('gives the sentence a lost answer prints, and what to do', () => {
    expect(prose(teardownHelp)).toContain(
      '"Retirement could not be confirmed. Local account files were kept. Retry on the same ' +
        'server." Run it again against the same server.',
    );
  });
});
