import * as crypto from 'tacendum-crypto';
import {
  GROUP_NAMES_FILE,
  PEER_NAMES_FILE,
  publishGroupNames,
  publishPeerNames,
  retractSelfId,
  SELF_ID_FILE,
} from '../src/nse';
import { armedMarker, PREVIEW_LEASE_MS, PREVIEWS_ARMED_FILE } from '../src/previews';
import { session } from '../src/session';

const shared = (crypto as unknown as { __sharedState: Map<string, string> })
  .__sharedState;

/** A real, armed session — the state in which publishing is permitted. */
function armRealSession(): void {
  session.setMode('real');
  shared.set(PREVIEWS_ARMED_FILE, armedMarker(Date.now()));
}

const deleteSharedState = jest.mocked(crypto.deleteSharedState);
const deleteSharedStateImpl = deleteSharedState.getMockImplementation()!;

beforeEach(() => {
  jest.clearAllMocks();
  deleteSharedState.mockImplementation(deleteSharedStateImpl);
  shared.clear();
  armRealSession();
});

afterEach(() => {
  session.setMode('real');
});

describe('publishGroupNames', () => {
  it('writes the map keyed by groupId, dropping rooms with no name', async () => {
    // Precondition, so the refusal tests below cannot pass vacuously: this
    // exact call in this exact state DOES write.
    await publishGroupNames([
      { groupId: 'G1', name: 'Kitchen' },
      { groupId: 'G2', name: '' },
    ]);

    expect(JSON.parse(shared.get(GROUP_NAMES_FILE)!)).toEqual({ G1: 'Kitchen' });
  });

  it('REFUSES outside a real session — a late fire-and-forget cannot rebuild the retracted list', async () => {
    session.setMode('duress');

    await publishGroupNames([{ groupId: 'G1', name: 'Kitchen' }]);

    expect(shared.has(GROUP_NAMES_FILE)).toBe(false);
  });

  it('REFUSES without an armed lease — the write in flight across a relock lands nowhere', async () => {
    // The race this pins: a room commit dispatched its fire-and-forget
    // publish, the owner relocked (mode STAYS 'real' — the mode gate cannot
    // see a relock), disarmPreviews deleted the lease and retractSelfId
    // emptied the mirror. The publish then lands. Without the lease gate the
    // room names would sit in the shared container for the whole locked
    // interval.
    shared.delete(PREVIEWS_ARMED_FILE);

    await publishGroupNames([{ groupId: 'G1', name: 'Kitchen' }]);

    expect(shared.has(GROUP_NAMES_FILE)).toBe(false);
  });

  it('rejects a still-live lease written by the previous release', async () => {
    shared.set(
      PREVIEWS_ARMED_FILE,
      JSON.stringify({ v: 1, deadline: Date.now() + PREVIEW_LEASE_MS }),
    );
    await publishGroupNames([{ groupId: 'G1', name: 'Kitchen' }]);
    await publishPeerNames([{ peerId: 'P1', name: 'Ana' }]);
    expect(shared.has(GROUP_NAMES_FILE)).toBe(false);
    expect(shared.has(PEER_NAMES_FILE)).toBe(false);
  });

  it("REFUSES on the disarm fallback's overwrite and on an expired lease", async () => {
    // disarmPreviews' second route overwrites with '0' when the delete
    // fails; anything that does not parse as a live lease must read as
    // disarmed here exactly as it does in the extension.
    shared.set(PREVIEWS_ARMED_FILE, '0');
    await publishGroupNames([{ groupId: 'G1', name: 'Kitchen' }]);
    expect(shared.has(GROUP_NAMES_FILE)).toBe(false);

    shared.set(
      PREVIEWS_ARMED_FILE,
      armedMarker(Date.now() - PREVIEW_LEASE_MS - 1),
    );
    await publishGroupNames([{ groupId: 'G1', name: 'Kitchen' }]);
    expect(shared.has(GROUP_NAMES_FILE)).toBe(false);
  });
});

describe('retractSelfId', () => {
  it('deletes the room names with the identity and the peer names', async () => {
    shared.set(SELF_ID_FILE, 'ME');
    shared.set(PEER_NAMES_FILE, '{"P1":"Ayana"}');
    shared.set(GROUP_NAMES_FILE, '{"G1":"Kitchen"}');

    await retractSelfId();

    expect(shared.has(SELF_ID_FILE)).toBe(false);
    expect(shared.has(PEER_NAMES_FILE)).toBe(false);
    expect(shared.has(GROUP_NAMES_FILE)).toBe(false);
  });

  it('a failing self-id delete does not spare the room names', async () => {
    shared.set(SELF_ID_FILE, 'ME');
    shared.set(GROUP_NAMES_FILE, '{"G1":"Kitchen"}');
    (crypto.deleteSharedState as jest.Mock).mockImplementation(
      async (name: string) => {
        if (name === SELF_ID_FILE) throw new Error('container unavailable');
        shared.delete(name);
      },
    );

    await expect(retractSelfId()).rejects.toThrow('container unavailable');

    expect(shared.has(GROUP_NAMES_FILE)).toBe(false);
  });

  it('a failing room-names delete still retracts the identity and the peer names', async () => {
    shared.set(SELF_ID_FILE, 'ME');
    shared.set(PEER_NAMES_FILE, '{"P1":"Ayana"}');
    shared.set(GROUP_NAMES_FILE, '{"G1":"Kitchen"}');
    (crypto.deleteSharedState as jest.Mock).mockImplementation(
      async (name: string) => {
        if (name === GROUP_NAMES_FILE) throw new Error('container unavailable');
        shared.delete(name);
      },
    );

    await expect(retractSelfId()).resolves.toBeUndefined();

    expect(shared.has(SELF_ID_FILE)).toBe(false);
    expect(shared.has(PEER_NAMES_FILE)).toBe(false);
  });
});

describe.each([
  { file: PEER_NAMES_FILE, publish: () => publishPeerNames([{ peerId: 'P1', name: 'Avery' }]) },
  { file: GROUP_NAMES_FILE, publish: () => publishGroupNames([{ groupId: 'G1', name: 'Kitchen' }]) },
])('withdrawal of $file', ({ file, publish }) => {
  it('refuses a write if withdrawal began during the lease read', async () => {
    let release!: (value: string) => void;
    jest.mocked(crypto.readSharedState).mockImplementationOnce(() =>
      new Promise(resolve => { release = resolve; }),
    );
    const lease = armedMarker(Date.now());
    const writing = publish();
    await retractSelfId();
    release(lease);
    await writing;

    expect(shared.has(file)).toBe(false);
  });

  it('removes a write that finishes after withdrawal', async () => {
    let release!: () => void;
    let started!: () => void;
    const writingStarted = new Promise<void>(resolve => { started = resolve; });
    jest.mocked(crypto.writeSharedState).mockImplementationOnce((name, value) =>
      new Promise(resolve => {
        release = () => { shared.set(name, value); resolve(); };
        started();
      }),
    );
    const writing = publish();
    await writingStarted;
    await retractSelfId();
    release();
    await writing;

    expect(shared.has(file)).toBe(false);
  });

  it('overwrites the mirror with an empty value if deletion fails', async () => {
    shared.set(file, '{"example":"Avery"}');
    const remove = jest.mocked(crypto.deleteSharedState);
    const original = remove.getMockImplementation()!;
    remove.mockImplementation(async name => {
      if (name === file) throw new Error('cannot unlink mirror');
      return original(name);
    });
    try {
      await expect(retractSelfId()).resolves.toBeUndefined();
      expect(shared.get(file)).toBe('');
    } finally {
      remove.mockImplementation(original);
    }
  });

  it('reports failure when neither deletion nor overwrite can withdraw the mirror', async () => {
    const remove = jest.mocked(crypto.deleteSharedState);
    const original = remove.getMockImplementation()!;
    remove.mockImplementation(async name => {
      if (name === file) throw new Error('cannot unlink mirror');
      return original(name);
    });
    shared.set(SELF_ID_FILE, 'ME');
    const write = jest.mocked(crypto.writeSharedState);
    const originalWrite = write.getMockImplementation()!;
    write.mockImplementation(async (name, value) => {
      if (name === file) throw new Error('cannot empty mirror');
      return originalWrite(name, value);
    });
    try {
      await expect(retractSelfId()).rejects.toThrow('cannot empty mirror');
      expect(shared.has(SELF_ID_FILE)).toBe(false);
    } finally {
      remove.mockImplementation(original);
      write.mockImplementation(originalWrite);
    }
  });
});
