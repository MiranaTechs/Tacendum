import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

/**
 * TRANSPORT BEFORE RATCHET, FOR EVERY SENDER — the parity gate.
 *
 * The account-bricking order is encrypt, then connect: every failed attempt
 * durably advances the sender chain, libsignal 0.98.0 caps the receiver's
 * forward jump at 25,000 messages, and `hasSession` blocks rebootstrap — so
 * enough offline retries make the peer permanently unreachable. The sequence
 * that prevents it lives once, in `sendEncrypted` (send.ts), and this suite
 * drives every caller THROUGH ITS OWN ENTRY POINT: a sender with its own
 * deliver path can repeat that order whatever the others do, and a test of
 * one caller says nothing about another. `cmdSend` is the one such caller in
 * this package; a new one belongs in this file beside it.
 *
 * Method: the REAL caller runs with the protocol modules mocked (socket,
 * libsignal, HTTP, auth), so the order of operations is observable.
 * `encryptCalls` counts sender-ratchet advances; the property under test is
 * that a refused socket costs ZERO of them, and that the caller's own
 * failure contract still holds (send throws NETWORK).
 */

const h = vi.hoisted(() => ({
  /** Behavior of WsClient.connect; tests script refusal or success. */
  connect: undefined as undefined | (() => Promise<void>),
  /** How many times encryptText ran — i.e. sender-ratchet advances. */
  encryptCalls: 0,
  /** How many times establishSession ran — bootstrap is ratchet work too. */
  establishCalls: 0,
  /** Every frame handed to WsClient.send. */
  sentFrames: [] as Record<string, unknown>[],
  /** Whether hasSession answers true (session exists) or false (bootstrap). */
  hasSession: true,
}));

vi.mock('../src/wsclient.js', () => ({
  WsClient: class {
    handlers: ((frame: unknown) => void)[] = [];
    async connect(): Promise<void> {
      if (!h.connect) throw new Error('test provided no connect behavior');
      return h.connect();
    }
    onFrame(handler: (frame: unknown) => void): void {
      this.handlers.push(handler);
    }
    send(frame: Record<string, unknown>): void {
      h.sentFrames.push(frame);
    }
    async waitFor(): Promise<Record<string, unknown>> {
      const last = h.sentFrames[h.sentFrames.length - 1];
      return { type: 'receipt', msgId: last?.msgId, state: 'sent' };
    }
    close(): void {}
  },
}));

vi.mock('../src/messaging.js', () => ({
  hasSession: async () => h.hasSession,
  establishSession: async () => {
    h.establishCalls += 1;
  },
  isIdentityChange: () => false,
  decryptEnvelope: async () => '',
  encryptText: async () => {
    h.encryptCalls += 1;
    return { msgType: 'ciphertext', payload: 'AAAA' };
  },
}));

vi.mock('../src/api.js', () => ({
  apiGetPrekeyBundle: async () => ({ lowPrekeyCount: false }),
}));

vi.mock('../src/session.js', () => ({
  AuthSession: class {
    readonly userId = '01HQXW0000000000000000TEST';
    constructor(_account: string, _stores: unknown) {}
  },
}));

import { cmdSend } from '../src/send.js';
import { CliError, EXIT } from '../src/exit.js';
import { Reporter } from '../src/output.js';
import { saveProfile } from '../src/profile.js';

const OWNER = '01ARZ3NDEKTSV4RRFFQ69G5FAV';

let home: string;
let report: Reporter;

function seedAccount(name: string): void {
  saveProfile({
    name,
    identityKey: 'test-key',
    userId: '01HQXW0000000000000000TEST',
    authToken: 'test-token',
    registrationId: 1,
    deviceId: 1,
  });
}

const refuse = (): Promise<void> => {
  throw new CliError(EXIT.NETWORK, 'websocket refused');
};

beforeEach(() => {
  home = mkdtempSync(join(tmpdir(), 'tacendum-send-unify-'));
  process.env.TACENDUM_HOME = home;
  report = new Reporter({ json: false, plain: true });
  seedAccount('ci');
  h.connect = undefined;
  h.encryptCalls = 0;
  h.establishCalls = 0;
  h.sentFrames.length = 0;
  h.hasSession = true;
});
afterEach(() => {
  delete process.env.TACENDUM_HOME;
  rmSync(home, { recursive: true, force: true });
  vi.restoreAllMocks();
});

describe('cmdSend: a refused socket costs zero ratchet advances', () => {
  it('refused connect → NETWORK error out, no encrypt, no bootstrap, no frame', async () => {
    h.connect = refuse;
    await expect(
      cmdSend('ci', OWNER, 'the build is green', { title: undefined, drain: false }, report),
    ).rejects.toSatisfy(
      (err: unknown) => err instanceof CliError && err.exitCode === EXIT.NETWORK,
    );
    expect(h.encryptCalls).toBe(0);
    expect(h.establishCalls).toBe(0);
    expect(h.sentFrames).toHaveLength(0);
  });

  it('refused connect with NO session: the bundle bootstrap is also never started', async () => {
    // Bootstrap consumes the peer's one-time prekey and writes a session —
    // ratchet work by any name. Connect-first must gate it too.
    h.hasSession = false;
    h.connect = refuse;
    await expect(
      cmdSend('ci', OWNER, 'x', { title: undefined, drain: false }, report),
    ).rejects.toSatisfy((err: unknown) => err instanceof CliError);
    expect(h.establishCalls).toBe(0);
    expect(h.encryptCalls).toBe(0);
  });

  it('live socket → exactly one encrypt, one frame, receipt reported', async () => {
    h.connect = async () => {};
    const emitted: Record<string, unknown>[] = [];
    vi.spyOn(report, 'emit').mockImplementation(((record: Record<string, unknown>) => {
      emitted.push(record);
    }) as typeof report.emit);
    await cmdSend('ci', OWNER, 'the build is green', { title: undefined, drain: false }, report);
    expect(h.encryptCalls).toBe(1);
    expect(h.sentFrames).toHaveLength(1);
    const frame = h.sentFrames[0] as { type: string; to: string; msgId: string };
    expect(frame.type).toBe('send');
    expect(frame.to).toBe(OWNER);
    expect(frame.msgId).toMatch(/^[0-9A-HJKMNP-TV-Z]{26}$/);
    // The interactive contract survives the extraction: ok record, receipt
    // state, byte count.
    expect(emitted[0]).toMatchObject({ ok: true, to: OWNER, state: 'sent' });
    expect(emitted[0]?.bytes).toBe(Buffer.byteLength('the build is green', 'utf8'));
  });
});
