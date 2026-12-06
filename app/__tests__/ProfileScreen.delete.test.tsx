/**
 * Delete account, the last row of Settings › Account (it was on the
 * profile, and the flow came with it unchanged).
 *
 * It re-authenticates with the App Lock code when the lock is on. Deletion
 * is the one irreversible verb here, and an unlocked phone handed over for a
 * moment must not be enough to fire it. A REAL session accepts only the real
 * verdict (the give-away code opens nothing real); a DURESS session accepts
 * either, and `deleteAccount` itself runs the decoy-wipe branch there. */

jest.mock('react-native-image-picker', () => ({
  launchImageLibrary: jest.fn(),
  launchCamera: jest.fn(),
}));
jest.mock('../src/registration', () => ({
  createOrRestoreAccount: jest.fn(),
  deleteAccount: jest.fn(async () => undefined),
  // Where the stored deletion stands after a failed delete: none by default.
  pendingDeletionPhase: jest.fn(async () => null),
}));
// What earlier versions left, read and acted on for the deletion panel.
// The rest of the module is the real one.
jest.mock('../src/legacyAgents', () => ({
  ...jest.requireActual('../src/legacyAgents'),
  loadLeftovers: jest.fn(),
  disconnectAllMachines: jest.fn(),
  disconnectMachine: jest.fn(),
}));

import React from 'react';
import ReactTestRenderer from 'react-test-renderer';
import { ApiRequestError } from '../src/api';
import * as lock from '../src/lock';
import { SettingsScreen } from '../src/screens/SettingsScreen';
import { session } from '../src/session';

const reg = jest.requireMock('../src/registration') as {
  deleteAccount: jest.Mock;
  pendingDeletionPhase: jest.Mock;
};
const keychain = (
  jest.requireMock('tacendum-crypto') as { __keychain: Map<string, string> }
).__keychain;

let onSignedOut: jest.Mock;
let onDeletionPending: jest.Mock;
let onDeletionRunning: jest.Mock;

async function render(): Promise<ReactTestRenderer.ReactTestRenderer> {
  onSignedOut = jest.fn();
  onDeletionPending = jest.fn();
  onDeletionRunning = jest.fn();
  let tree!: ReactTestRenderer.ReactTestRenderer;
  await ReactTestRenderer.act(async () => {
    tree = ReactTestRenderer.create(
      <SettingsScreen
        initialSection="account"
        onOpenLinkedDevices={jest.fn()}
        onOpenAccountEmail={jest.fn()}
        onSignedOut={onSignedOut}
        onDeletionPending={onDeletionPending}
        onDeletionRunning={onDeletionRunning}
      />,
    );
  });
  return tree;
}

/** The control itself: a Pressable's host View carries no `onPress`. */
function control(tree: ReactTestRenderer.ReactTestRenderer, id: string) {
  return tree.root.find(n => n.props.testID === id && typeof n.props.onPress === 'function');
}

const has = (tree: ReactTestRenderer.ReactTestRenderer, id: string): boolean =>
  tree.root.findAllByProps({ testID: id }).length > 0;

async function press(tree: ReactTestRenderer.ReactTestRenderer, id: string) {
  await ReactTestRenderer.act(async () => {
    control(tree, id).props.onPress();
  });
}

async function typeDigits(tree: ReactTestRenderer.ReactTestRenderer, code: string) {
  for (const digit of code) await press(tree, `pin-key-${digit}`);
}

/** Two taps in the same tick — the `signingOut` STATE cannot have re-rendered
 * yet, so only a synchronous latch can stop the second (the LockScreen
 * precedent, and the same latch the App Lock flow carries). */
async function doubleTap(tree: ReactTestRenderer.ReactTestRenderer, id: string) {
  const node = control(tree, id);
  await ReactTestRenderer.act(async () => {
    node.props.onPress();
    node.props.onPress();
  });
}

beforeEach(() => {
  keychain.clear();
  session.setMode('real');
  reg.deleteAccount.mockClear();
  reg.pendingDeletionPhase.mockReset().mockResolvedValue(null);
});

afterEach(() => {
  jest.restoreAllMocks();
});

test('Delete account is the last row of Account, and the row is there only when the app can finish a deletion', async () => {
  const tree = await render();
  const rows = tree.root
    .findAll(
      n =>
        typeof n.props.testID === 'string' &&
        typeof n.props.onPress === 'function' &&
        n.props.accessibilityRole === 'button' &&
        /^(settings-account-(email|username|phone)$|profile-sign-out$)/.test(n.props.testID),
    )
    .map(n => n.props.testID as string)
    .filter((id, i, all) => all.indexOf(id) === i);
  expect(rows[rows.length - 1]).toBe('profile-sign-out');
  expect(control(tree, 'profile-sign-out').props.accessibilityLabel).toBe('Delete account');
  tree.unmount();

  let bare!: ReactTestRenderer.ReactTestRenderer;
  await ReactTestRenderer.act(async () => {
    bare = ReactTestRenderer.create(
      <SettingsScreen
        initialSection="account"
        onOpenLinkedDevices={jest.fn()}
        onOpenAccountEmail={jest.fn()}
      />,
    );
  });
  expect(has(bare, 'profile-sign-out')).toBe(false);
  bare.unmount();
});

test('start, then Keep my account: the explanation shows, nothing is deleted, and the question closes', async () => {
  const tree = await render();
  expect(has(tree, 'profile-sign-out-confirm')).toBe(false);
  await press(tree, 'profile-sign-out');
  expect(control(tree, 'profile-sign-out').props.accessibilityState).toEqual({ expanded: true });
  expect(JSON.stringify(tree.toJSON())).toContain('Deleting your account erases');
  expect(JSON.stringify(tree.toJSON())).toContain('There is no backup.');
  expect(has(tree, 'profile-keep-signed-in')).toBe(true);
  await press(tree, 'profile-keep-signed-in');
  expect(has(tree, 'profile-sign-out-confirm')).toBe(false);
  expect(reg.deleteAccount).not.toHaveBeenCalled();
  expect(onSignedOut).not.toHaveBeenCalled();
  tree.unmount();
});

describe('with App Lock on', () => {
  test('the confirm panel asks for the code; "Delete my account" waits for it, and its keypad submit says what it does', async () => {
    await lock.setup('123456');
    const tree = await render();
    expect(has(tree, 'pin-submit')).toBe(false);
    await press(tree, 'profile-sign-out');
    expect(has(tree, 'pin-submit')).toBe(true);
    expect(JSON.stringify(tree.toJSON())).toContain('Enter your code to delete.');
    expect(control(tree, 'pin-submit').props.accessibilityLabel).toBe('Delete my account');
    expect(control(tree, 'profile-sign-out-confirm').props.disabled).toBe(true);
    await typeDigits(tree, '1234');
    expect(control(tree, 'profile-sign-out-confirm').props.disabled).toBe(false);
    tree.unmount();
  });

  test('a REAL session refuses a wrong code and the give-away code alike; the real code deletes', async () => {
    await lock.setup('123456');
    const tree = await render();
    await press(tree, 'profile-sign-out');

    await typeDigits(tree, '111111');
    await press(tree, 'profile-sign-out-confirm');
    expect(reg.deleteAccount).not.toHaveBeenCalled();
    expect(has(tree, 'sign-out-error')).toBe(true);
    expect(JSON.stringify(tree.toJSON())).toContain('Wrong code.');

    await typeDigits(tree, '654321'); // the duress code is not the real code
    await press(tree, 'pin-submit');
    expect(reg.deleteAccount).not.toHaveBeenCalled();
    expect(onSignedOut).not.toHaveBeenCalled();

    await typeDigits(tree, '123456');
    await press(tree, 'pin-submit');
    expect(reg.deleteAccount).toHaveBeenCalledTimes(1);
    expect(onSignedOut).toHaveBeenCalledTimes(1);
    tree.unmount();
  });

  test('a DURESS session accepts either code (rule 16): the coerced delete looks like it worked', async () => {
    await lock.setup('123456');
    session.setMode('duress');
    const tree = await render();
    await press(tree, 'profile-sign-out');
    await typeDigits(tree, '654321');
    await press(tree, 'profile-sign-out-confirm');
    // `deleteAccount` runs its decoy-wipe branch in duress (registration.ts);
    // this screen only has to hand the verb on as if nothing were unusual.
    expect(reg.deleteAccount).toHaveBeenCalledTimes(1);
    expect(onSignedOut).toHaveBeenCalledTimes(1);
    tree.unmount();
  });

  test('a cooldown verdict is said as a cooldown, and deletes nothing', async () => {
    await lock.setup('123456');
    jest.spyOn(lock, 'verify').mockResolvedValue({ verdict: 'cooldown', retryInMs: 30_000 });
    const tree = await render();
    await press(tree, 'profile-sign-out');
    await typeDigits(tree, '1111');
    await press(tree, 'profile-sign-out-confirm');
    expect(reg.deleteAccount).not.toHaveBeenCalled();
    expect(JSON.stringify(tree.toJSON())).toContain('Too many tries.');
    tree.unmount();
  });

  test('a double-tap on the keypad submit runs exactly one verify, and deletes once', async () => {
    await lock.setup('123456');
    let release!: (verdict: lock.LockVerdict) => void;
    const verify = jest
      .spyOn(lock, 'verify')
      .mockImplementation(() => new Promise(resolve => (release = resolve)));
    try {
      const tree = await render();
      await press(tree, 'profile-sign-out');
      await typeDigits(tree, '123456');
      await doubleTap(tree, 'pin-submit');
      release({ verdict: 'real' });
      await ReactTestRenderer.act(async () => {});

      // Two verifies would burn two of the five free attempts on one
      // mistyped code — and, on the right one, delete twice.
      expect(verify).toHaveBeenCalledTimes(1);
      expect(reg.deleteAccount).toHaveBeenCalledTimes(1);
      expect(onSignedOut).toHaveBeenCalledTimes(1);
      tree.unmount();
    } finally {
      verify.mockRestore();
    }
  });
});

describe('with App Lock off', () => {
  test('no keypad: the confirm deletes as before', async () => {
    const tree = await render();
    await press(tree, 'profile-sign-out');
    expect(has(tree, 'pin-submit')).toBe(false);
    expect(control(tree, 'profile-sign-out-confirm').props.disabled).toBe(false);
    await press(tree, 'profile-sign-out-confirm');
    expect(reg.deleteAccount).toHaveBeenCalledTimes(1);
    expect(onSignedOut).toHaveBeenCalledTimes(1);
    tree.unmount();
  });

  test('a double-tap on the confirm deletes exactly once', async () => {
    const tree = await render();
    await press(tree, 'profile-sign-out');
    await doubleTap(tree, 'profile-sign-out-confirm');
    expect(reg.deleteAccount).toHaveBeenCalledTimes(1);
    expect(onSignedOut).toHaveBeenCalledTimes(1);
    tree.unmount();
  });
});

describe('an account that still has machines', () => {
  const legacy = jest.requireMock('../src/legacyAgents') as {
    loadLeftovers: jest.Mock;
    disconnectAllMachines: jest.Mock;
    disconnectMachine: jest.Mock;
  };
  const pad = (seed: string): string => (seed + '0'.repeat(26)).slice(0, 26);
  const LAPTOP = pad('01LAPT0P');
  const DESK = pad('01DESK');
  const MAYBE = pad('01MAYBE');
  type MachineState = 'connected' | 'disconnected' | 'possible';
  const leftovers = (machines: Array<[string, string, MachineState]>) => ({
    machines: machines.map(([id, name, state]) => ({
      id,
      name,
      state,
      ...(state === 'possible' ? { evidence: 'records' } : {}),
    })),
    sharing: [],
    prompts: [],
  });
  /** registration's CrewNotEmptyError, as deleteAccount throws it after
   * `DELETE /v1/account` answers 409 crew_not_empty. */
  const crewRefusal = (serverCount: number | null) =>
    Object.assign(new Error('crew_not_empty'), { name: 'CrewNotEmptyError', serverCount });
  const textOf = (tree: ReactTestRenderer.ReactTestRenderer): string => JSON.stringify(tree.toJSON());

  beforeEach(() => {
    onSignedOut = jest.fn();
    legacy.loadLeftovers.mockReset().mockResolvedValue(
      leftovers([
        [LAPTOP, 'Laptop', 'connected'],
        [DESK, 'Desk', 'connected'],
        [MAYBE, 'Maybe', 'possible'],
      ]),
    );
    legacy.disconnectAllMachines.mockReset();
    legacy.disconnectMachine.mockReset();
  });

  async function refusedOnce(serverCount: number | null = 2) {
    reg.deleteAccount.mockRejectedValueOnce(crewRefusal(serverCount));
    const tree = await render();
    await press(tree, 'profile-sign-out');
    await press(tree, 'profile-sign-out-confirm');
    return tree;
  }

  test('the refusal opens the panel: recorded machines under Disconnect all, possible ones below with their own Disconnect', async () => {
    const tree = await refusedOnce();
    expect(onSignedOut).not.toHaveBeenCalled();
    expect(has(tree, 'sign-out-error')).toBe(false);
    expect(has(tree, 'machine-deletion-panel')).toBe(true);
    const text = textOf(tree);
    expect(text).toContain('Disconnect your machines first');
    expect(text).toContain(
      'This account still has machines connected. Disconnect them, then delete your account.',
    );
    expect(has(tree, `deletion-machine-${LAPTOP}`)).toBe(true);
    expect(has(tree, `deletion-machine-${DESK}`)).toBe(true);
    expect(has(tree, 'machine-deletion-all')).toBe(true);
    expect(has(tree, `legacy-machine-${MAYBE}-disconnect`)).toBe(true);
    expect(text).toContain('May be one of your machines');
    // Nothing is said about machines this list cannot show yet.
    expect(text).not.toContain('this list');
    tree.unmount();
  });

  test('Disconnect all shows each machine’s progress, waits as the server asks, and never takes the possible one', async () => {
    let report!: (id: string, progress: unknown) => void;
    let finish!: (result: { disconnected: string[]; remaining: string[] }) => void;
    legacy.disconnectAllMachines.mockImplementation(
      (onProgress: typeof report) =>
        new Promise(resolve => {
          report = onProgress;
          finish = resolve;
        }),
    );
    const tree = await refusedOnce();
    await press(tree, 'machine-deletion-all');
    await press(tree, 'machine-deletion-all-confirm');
    expect(legacy.disconnectAllMachines).toHaveBeenCalledTimes(1);
    await ReactTestRenderer.act(async () => {
      report(LAPTOP, { state: 'disconnected' });
      report(DESK, { state: 'disconnecting' });
    });
    expect(textOf(tree)).toContain('Disconnecting…');
    await ReactTestRenderer.act(async () => {
      report(DESK, { state: 'waiting', seconds: 30 });
    });
    expect(textOf(tree)).toContain('Waiting 30 s before retrying.');
    legacy.loadLeftovers.mockResolvedValue(
      leftovers([
        [LAPTOP, 'Laptop', 'disconnected'],
        [DESK, 'Desk', 'disconnected'],
        [MAYBE, 'Maybe', 'possible'],
      ]),
    );
    await ReactTestRenderer.act(async () => {
      report(DESK, { state: 'disconnected' });
      finish({ disconnected: [LAPTOP, DESK], remaining: [] });
    });
    expect(legacy.disconnectMachine).not.toHaveBeenCalled();
    expect(textOf(tree)).toContain('The listed machines are disconnected. Try deleting your account again.');

    // Delete again: the same confirm, and this time the server deletes.
    await press(tree, 'profile-sign-out-confirm');
    expect(reg.deleteAccount).toHaveBeenCalledTimes(2);
    expect(onSignedOut).toHaveBeenCalledTimes(1);
    tree.unmount();
  });

  test('with App Lock on, the done line asks for the code', async () => {
    await lock.setup('123456');
    legacy.disconnectAllMachines.mockImplementation(async () => {
      legacy.loadLeftovers.mockResolvedValue(
        leftovers([
          [LAPTOP, 'Laptop', 'disconnected'],
          [DESK, 'Desk', 'disconnected'],
        ]),
      );
      return { disconnected: [LAPTOP, DESK], remaining: [] };
    });
    reg.deleteAccount.mockRejectedValueOnce(crewRefusal(2));
    const tree = await render();
    await press(tree, 'profile-sign-out');
    await typeDigits(tree, '123456');
    await press(tree, 'pin-submit');
    await press(tree, 'machine-deletion-all');
    await press(tree, 'machine-deletion-all-confirm');
    expect(textOf(tree)).toContain(
      'The listed machines are disconnected. Enter your code and try deleting your account again.',
    );
    tree.unmount();
  });

  test('a possible machine is disconnected on its own, from its own row', async () => {
    legacy.disconnectMachine.mockResolvedValue({ ok: true });
    const tree = await refusedOnce();
    await press(tree, `legacy-machine-${MAYBE}-disconnect`);
    await press(tree, `legacy-machine-${MAYBE}-confirm`);
    expect(legacy.disconnectMachine).toHaveBeenCalledWith(MAYBE);
    expect(legacy.disconnectAllMachines).not.toHaveBeenCalled();
    tree.unmount();
  });

  test.each([
    [3, 'The server still counts 3 machines that this list doesn’t show. Retire them from the computer they run on — the steps are in Tacendum’s source code: Settings › About › Source code. If you can’t, deleting this account has to wait for a change on Tacendum’s side.'],
    [1, 'The server still counts 1 machine that this list doesn’t show. Retire it from the computer it runs on — the steps are in Tacendum’s source code: Settings › About › Source code. If you can’t, deleting this account has to wait for a change on Tacendum’s side.'],
    [null, 'A machine this list doesn’t show is still connected. Retire it from the computer it runs on — the steps are in Tacendum’s source code: Settings › About › Source code. If you can’t, deleting this account has to wait for a change on Tacendum’s side.'],
  ] as const)(
    'refused with nothing here left to disconnect (server count %s): it says what to do about a machine it cannot show',
    async (count, sentence) => {
      legacy.loadLeftovers.mockResolvedValue(
        leftovers([[LAPTOP, 'Laptop', 'disconnected']]),
      );
      const tree = await refusedOnce(count);
      expect(textOf(tree)).toContain(sentence);
      reg.deleteAccount.mockRejectedValueOnce(crewRefusal(count));
      await press(tree, 'profile-sign-out-confirm');
      expect(textOf(tree)).toContain(sentence);
      tree.unmount();
    },
  );

  test('the sentence about unseen machines waits while a recorded machine is still connected', async () => {
    const tree = await refusedOnce(2);
    reg.deleteAccount.mockRejectedValueOnce(crewRefusal(2));
    await press(tree, 'profile-sign-out-confirm');
    expect(textOf(tree)).not.toContain('this list');
    tree.unmount();
  });

  test.each([
    [40, 'Wait 40 s before deleting again.'],
    [0, 'Wait 1 s before deleting again.'],
    [null, 'Wait 60 s before deleting again.'],
  ] as const)('a 429 that left no request stored says how long to wait (Retry-After %s)', async (retryAfter, sentence) => {
    // handlers/http.ts `rateLimitedResult`, as the API layer hands it over.
    reg.deleteAccount.mockRejectedValueOnce(
      new ApiRequestError('too many requests; slow down', 429, 'rate_limited', retryAfter),
    );
    const tree = await render();
    await press(tree, 'profile-sign-out');
    await press(tree, 'profile-sign-out-confirm');
    expect(textOf(tree)).toContain(sentence);
    // The shared allowance starts at three and refills one a minute, so the
    // sentence says nothing about how many fit in a minute.
    expect(textOf(tree)).not.toContain('a minute');
    expect(has(tree, 'machine-deletion-panel')).toBe(false);
    expect(onSignedOut).not.toHaveBeenCalled();
    expect(onDeletionPending).not.toHaveBeenCalled();
    tree.unmount();
  });
});

describe('a delete that leaves its request stored is handed to the protected cover', () => {
  // The next unlock would carry a stored request on, so closing the panel
  // with "Keep my account" would not keep anything.
  const textOf = (tree: ReactTestRenderer.ReactTestRenderer): string => JSON.stringify(tree.toJSON());
  test.each([
    ['no answer', () => new TypeError('Network request failed')],
    ['a rate limit', () =>
      new ApiRequestError('too many requests; slow down', 429, 'rate_limited', 40)],
    ['a server failure', () => new ApiRequestError('unavailable', 503, 'internal')],
  ])('%s, with the request still stored, hands it over with what it failed with', async (_label, failure) => {
    const error = failure();
    reg.deleteAccount.mockRejectedValueOnce(error);
    reg.pendingDeletionPhase.mockResolvedValue('requested');
    const tree = await render();
    await press(tree, 'profile-sign-out');
    await press(tree, 'profile-sign-out-confirm');
    expect(onDeletionPending).toHaveBeenCalledTimes(1);
    expect(onDeletionPending).toHaveBeenCalledWith(error);
    expect(onSignedOut).not.toHaveBeenCalled();
    expect(has(tree, 'machine-deletion-panel')).toBe(false);
    tree.unmount();
  });

  test('a stored request that cannot be read is handed over too', async () => {
    reg.deleteAccount.mockRejectedValueOnce(new TypeError('Network request failed'));
    reg.pendingDeletionPhase.mockRejectedValue(new Error('secure storage did not answer'));
    const tree = await render();
    await press(tree, 'profile-sign-out');
    await press(tree, 'profile-sign-out-confirm');
    expect(onDeletionPending).toHaveBeenCalledTimes(1);
    tree.unmount();
  });

  test('a failure before any request was stored stays here, with nothing handed over', async () => {
    reg.deleteAccount.mockRejectedValueOnce(new Error('secure storage refused'));
    const tree = await render();
    await press(tree, 'profile-sign-out');
    await press(tree, 'profile-sign-out-confirm');
    expect(onDeletionPending).not.toHaveBeenCalled();
    expect(textOf(tree)).toContain(
      'Tacendum couldn’t confirm deletion. Your local data is still here. Try again when you’re back on.',
    );
    tree.unmount();
  });

  test('a refusal for machines this device could not record offers no machine action and is handed over', async () => {
    const refusal = Object.assign(new Error('crew_not_empty'), {
      name: 'CrewNotEmptyError',
      serverCount: 1,
      disarmed: false,
    });
    reg.deleteAccount.mockRejectedValueOnce(refusal);
    const tree = await render();
    await press(tree, 'profile-sign-out');
    await press(tree, 'profile-sign-out-confirm');
    expect(has(tree, 'machine-deletion-panel')).toBe(false);
    expect(has(tree, 'machine-deletion-all')).toBe(false);
    expect(onDeletionPending).toHaveBeenCalledWith(refusal);
    tree.unmount();
  });
});

describe('the delete goes out only for the session that asked, and the app is told while it runs', () => {
  const ACCOUNT = '01SYNTHET1CACC0VNT0000000A';
  const OTHER = '01SYNTHET1CACC0VNT0000000B';

  afterEach(() => {
    session.setAccountId(null);
  });

  test.each([
    ['a relock or another opening', () => session.advanceEpoch()],
    ['another account on screen', () => session.setAccountId(OTHER)],
    ['a change of workspace', () => session.setMode('duress')],
  ])('%s while the code is checked: nothing is deleted and nothing is reported', async (_label, change) => {
    await lock.setup('123456');
    session.setAccountId(ACCOUNT);
    let release!: (verdict: lock.LockVerdict) => void;
    const verify = jest
      .spyOn(lock, 'verify')
      .mockImplementation(() => new Promise(resolve => (release = resolve)));
    const tree = await render();
    await press(tree, 'profile-sign-out');
    await typeDigits(tree, '123456');
    await press(tree, 'pin-submit');
    expect(verify).toHaveBeenCalledTimes(1);
    change();
    await ReactTestRenderer.act(async () => {
      release({ verdict: 'real' });
    });
    expect(reg.deleteAccount).not.toHaveBeenCalled();
    expect(onDeletionRunning).not.toHaveBeenCalled();
    expect(onSignedOut).not.toHaveBeenCalled();
    tree.unmount();
  });

  test('the same session after the code check: the delete goes out', async () => {
    await lock.setup('123456');
    session.setAccountId(ACCOUNT);
    let release!: (verdict: lock.LockVerdict) => void;
    jest
      .spyOn(lock, 'verify')
      .mockImplementation(() => new Promise(resolve => (release = resolve)));
    const tree = await render();
    await press(tree, 'profile-sign-out');
    await typeDigits(tree, '123456');
    await press(tree, 'pin-submit');
    await ReactTestRenderer.act(async () => {
      release({ verdict: 'real' });
    });
    expect(reg.deleteAccount).toHaveBeenCalledTimes(1);
    expect(onSignedOut).toHaveBeenCalledTimes(1);
    tree.unmount();
  });

  test('the app hears that the delete is running before it goes out, and that it ended when it deleted nothing', async () => {
    let fail!: (error: unknown) => void;
    reg.deleteAccount.mockImplementationOnce(
      () => new Promise<void>((_resolve, reject) => (fail = reject)),
    );
    const tree = await render();
    await press(tree, 'profile-sign-out');
    await press(tree, 'profile-sign-out-confirm');
    expect(onDeletionRunning.mock.calls).toEqual([[true]]);
    expect(onDeletionRunning.mock.invocationCallOrder[0]).toBeLessThan(
      reg.deleteAccount.mock.invocationCallOrder[0]!,
    );
    await ReactTestRenderer.act(async () => {
      fail(new Error('secure storage refused'));
    });
    expect(onDeletionRunning.mock.calls).toEqual([[true], [false]]);
    expect(onSignedOut).not.toHaveBeenCalled();
    tree.unmount();
  });

  test('a delete that succeeds is reported as done, not as ended without deleting', async () => {
    const tree = await render();
    await press(tree, 'profile-sign-out');
    await press(tree, 'profile-sign-out-confirm');
    expect(onDeletionRunning.mock.calls).toEqual([[true]]);
    expect(onSignedOut).toHaveBeenCalledTimes(1);
    tree.unmount();
  });
});
