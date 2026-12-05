/**
 * The account-deletion panel: shown when the server refused to delete an
 * account that still has machines. What it offers and says, on the model in
 * legacyAgents.ts (mocked here; legacyAgents.model.test.ts and
 * legacyAgents.disconnect-all.test.ts pin the model itself).
 *
 *  - The first refusal already says where to retire a machine this device
 *    cannot list, when the list holds nothing to disconnect.
 *  - "Disconnect all" says what it does and how many keys it retires, and
 *    acts only once confirmed. Not now changes nothing; a double tap starts
 *    one run; a run whose records cannot be read leaves the button usable.
 *  - Once the listed machines are retired it says exactly that, and asks for
 *    another try: never that every machine is gone, and never a delete of
 *    its own.
 *  - A result stays on screen when its row's data changes or the row leaves
 *    the list.
 */

jest.mock('../src/legacyAgents', () => ({
  ...jest.requireActual('../src/legacyAgents'),
  loadLeftovers: jest.fn(),
  disconnectAllMachines: jest.fn(),
  disconnectMachine: jest.fn(),
}));
jest.mock('../src/registration', () => ({
  deleteAccount: jest.fn(async () => undefined),
}));

import React from 'react';
import ReactTestRenderer from 'react-test-renderer';
import { Text } from 'react-native';
import * as api from '../src/api';
import type { Leftovers, LeftoverMachineState, MachineProgress } from '../src/legacyAgents';
import { LEGACY_AGENTS_COPY, MACHINE_DELETION_COPY, MachineDeletionPanel } from '../src/ui/LegacyAgentsSection';

const legacy = jest.requireMock('../src/legacyAgents') as {
  loadLeftovers: jest.Mock;
  disconnectAllMachines: jest.Mock;
  disconnectMachine: jest.Mock;
};
const registration = jest.requireMock('../src/registration') as { deleteAccount: jest.Mock };

const pad = (seed: string): string => (seed + '0'.repeat(26)).slice(0, 26);
const LAPTOP = pad('01LAPT0P');
const DESK = pad('01DESK');
const MAYBE = pad('01MAYBE');
const TABLET = pad('01TABLET');

const leftovers = (machines: Array<[string, string, LeftoverMachineState]>): Leftovers => ({
  machines: machines.map(([id, name, state]) => ({
    id,
    name,
    state,
    ...(state === 'possible' ? { evidence: 'records' as const } : {}),
  })),
  sharing: [],
  prompts: [],
});

let deleteRequest: jest.SpyInstance;

beforeEach(() => {
  legacy.loadLeftovers.mockReset();
  legacy.disconnectAllMachines.mockReset();
  legacy.disconnectMachine.mockReset();
  registration.deleteAccount.mockClear();
  deleteRequest = jest.spyOn(api, 'apiDeleteAccount').mockRejectedValue(new Error('not in this test'));
});

afterEach(() => {
  jest.restoreAllMocks();
});

type PanelProps = React.ComponentProps<typeof MachineDeletionPanel>;

function panel(props: Partial<PanelProps>): React.JSX.Element {
  return (
    <MachineDeletionPanel serverCount={2} lockOn={false} refusals={1} {...props} />
  );
}

async function render(props: Partial<PanelProps> = {}) {
  let tree!: ReactTestRenderer.ReactTestRenderer;
  await ReactTestRenderer.act(async () => {
    tree = ReactTestRenderer.create(panel(props));
  });
  await ReactTestRenderer.act(async () => {});
  return tree;
}

/** The server refused again: the host counts one more refusal. */
async function refusedAgain(
  tree: ReactTestRenderer.ReactTestRenderer,
  props: Partial<PanelProps>,
) {
  await ReactTestRenderer.act(async () => {
    tree.update(panel(props));
  });
  await ReactTestRenderer.act(async () => {});
}

const has = (tree: ReactTestRenderer.ReactTestRenderer, id: string): boolean =>
  tree.root.findAll(n => n.props.testID === id).length > 0;

function control(tree: ReactTestRenderer.ReactTestRenderer, id: string) {
  return tree.root.find(n => n.props.testID === id && typeof n.props.onPress === 'function');
}

async function press(tree: ReactTestRenderer.ReactTestRenderer, id: string) {
  await ReactTestRenderer.act(async () => {
    control(tree, id).props.onPress();
  });
  await ReactTestRenderer.act(async () => {});
}

function texts(tree: ReactTestRenderer.ReactTestRenderer): string[] {
  return tree.root.findAllByType(Text).map(n => {
    const kids = n.props.children;
    return Array.isArray(kids) ? kids.join('') : String(kids ?? '');
  });
}

const everything = (tree: ReactTestRenderer.ReactTestRenderer): string => texts(tree).join('\n');

/** The host element a testID lands on: it carries the accessibility props. */
function host(tree: ReactTestRenderer.ReactTestRenderer, id: string) {
  const found = tree.root.findAll(n => n.props.testID === id && typeof n.type === 'string');
  if (found.length === 0) throw new Error(`no host element ${id}`);
  return found[0]!;
}

/** A run the test drives: progress reports, then the end of the run. */
function heldRun() {
  const run: {
    report: (id: string, progress: MachineProgress) => void;
    finish: (result: { disconnected: string[]; remaining: string[] }) => void;
    fail: (error: Error) => void;
  } = {
    report: () => undefined,
    finish: () => undefined,
    fail: () => undefined,
  };
  legacy.disconnectAllMachines.mockImplementation(
    (onProgress: (id: string, progress: MachineProgress) => void) =>
      new Promise((resolve, reject) => {
        run.report = onProgress;
        run.finish = resolve;
        run.fail = reject;
      }),
  );
  return run;
}

describe('a machine this device cannot list', () => {
  test.each([
    [1, MACHINE_DELETION_COPY.unseenCounted(1)],
    [null, MACHINE_DELETION_COPY.unseenUncounted],
  ] as const)(
    'server count %s, nothing on the list to disconnect: the first refusal already says where it is retired',
    async (serverCount, sentence) => {
      // A linked device's machine and one retired from here: neither is
      // anything this panel can act on.
      legacy.loadLeftovers.mockResolvedValue(
        leftovers([
          [TABLET, 'Tablet helper', 'elsewhere'],
          [LAPTOP, 'Laptop', 'disconnected'],
        ]),
      );
      const tree = await render({ serverCount, refusals: 1 });
      expect(texts(tree)).toContain(sentence);
      expect(has(tree, 'machine-deletion-unseen')).toBe(true);
      expect(has(tree, 'machine-deletion-all')).toBe(false);
      expect(has(tree, 'machine-deletion-done')).toBe(false);
      expect(registration.deleteAccount).not.toHaveBeenCalled();
      expect(deleteRequest).not.toHaveBeenCalled();
    },
  );

  test('while a listed machine is left to disconnect, it is not said', async () => {
    legacy.loadLeftovers.mockResolvedValue(leftovers([[LAPTOP, 'Laptop', 'connected']]));
    const tree = await render({ serverCount: 2, refusals: 1 });
    expect(has(tree, 'machine-deletion-unseen')).toBe(false);
    expect(everything(tree)).not.toContain('this list doesn’t show');
  });

  test('records that cannot be read say so, and claim nothing about unseen machines', async () => {
    legacy.loadLeftovers.mockRejectedValue(new Error('records unreadable'));
    const tree = await render({ serverCount: 1, refusals: 1 });
    expect(texts(tree)).toContain(LEGACY_AGENTS_COPY.loadFailed);
    expect(has(tree, 'machine-deletion-unseen')).toBe(false);
  });
});

describe('Disconnect all', () => {
  test('server count two, one listed: it says what it retires and how many, and acts only when confirmed', async () => {
    legacy.loadLeftovers.mockResolvedValue(leftovers([[LAPTOP, 'Laptop', 'connected']]));
    const tree = await render({ serverCount: 2 });
    await press(tree, 'machine-deletion-all');
    expect(legacy.disconnectAllMachines).not.toHaveBeenCalled();
    expect(texts(tree)).toContain(
      'This permanently retires the key of the listed connected machine.',
    );
    expect(host(tree, 'machine-deletion-all-confirm').props.accessibilityLabel).toBe(
      'Disconnect 1 machine',
    );
  });

  test('two listed: the confirmation counts both', async () => {
    legacy.loadLeftovers.mockResolvedValue(
      leftovers([
        [LAPTOP, 'Laptop', 'connected'],
        [DESK, 'Desk', 'connected'],
        [MAYBE, 'Maybe', 'possible'],
      ]),
    );
    const tree = await render();
    await press(tree, 'machine-deletion-all');
    expect(texts(tree)).toContain(
      'This permanently retires the keys of the listed connected machines.',
    );
    expect(host(tree, 'machine-deletion-all-confirm').props.accessibilityLabel).toBe(
      'Disconnect 2 machines',
    );
  });

  test('Not now changes nothing, and Disconnect all is offered again', async () => {
    legacy.loadLeftovers.mockResolvedValue(leftovers([[LAPTOP, 'Laptop', 'connected']]));
    const tree = await render();
    await press(tree, 'machine-deletion-all');
    await press(tree, 'machine-deletion-all-cancel');
    expect(legacy.disconnectAllMachines).not.toHaveBeenCalled();
    expect(has(tree, 'machine-deletion-all-confirm')).toBe(false);
    expect(control(tree, 'machine-deletion-all').props.disabled).toBeFalsy();
  });

  test('a double tap on the confirmation starts one run', async () => {
    legacy.loadLeftovers.mockResolvedValue(leftovers([[LAPTOP, 'Laptop', 'connected']]));
    const run = heldRun();
    const tree = await render();
    await press(tree, 'machine-deletion-all');
    const confirm = control(tree, 'machine-deletion-all-confirm');
    await ReactTestRenderer.act(async () => {
      confirm.props.onPress();
      confirm.props.onPress();
    });
    expect(legacy.disconnectAllMachines).toHaveBeenCalledTimes(1);
    await ReactTestRenderer.act(async () => run.finish({ disconnected: [], remaining: [LAPTOP] }));
  });

  test('a run whose records cannot be read says so and can be started again', async () => {
    legacy.loadLeftovers.mockResolvedValue(leftovers([[LAPTOP, 'Laptop', 'connected']]));
    legacy.disconnectAllMachines.mockRejectedValueOnce(new Error('records unreadable'));
    const tree = await render();
    await press(tree, 'machine-deletion-all');
    await press(tree, 'machine-deletion-all-confirm');
    expect(has(tree, 'machine-deletion-run-error')).toBe(true);
    expect(texts(tree)).toContain(LEGACY_AGENTS_COPY.loadFailed);
    const again = control(tree, 'machine-deletion-all');
    expect(again.props.disabled).toBeFalsy();

    legacy.disconnectAllMachines.mockResolvedValueOnce({ disconnected: [], remaining: [LAPTOP] });
    await press(tree, 'machine-deletion-all');
    await press(tree, 'machine-deletion-all-confirm');
    expect(legacy.disconnectAllMachines).toHaveBeenCalledTimes(2);
  });

  test('a pause the server asks for is shown as a wait before the retry', async () => {
    legacy.loadLeftovers.mockResolvedValue(leftovers([[LAPTOP, 'Laptop', 'connected']]));
    const run = heldRun();
    const tree = await render();
    await press(tree, 'machine-deletion-all');
    await press(tree, 'machine-deletion-all-confirm');
    await ReactTestRenderer.act(async () => run.report(LAPTOP, { state: 'waiting', seconds: 30 }));
    expect(texts(tree)).toContain('Waiting 30 s before retrying.');
    await ReactTestRenderer.act(async () => run.finish({ disconnected: [], remaining: [LAPTOP] }));
  });
});

describe('after the listed machines are retired', () => {
  test('server count two, one listed: it says the listed ones are disconnected, never that every one is, and deletes nothing', async () => {
    legacy.loadLeftovers.mockResolvedValue(leftovers([[LAPTOP, 'Laptop', 'connected']]));
    const run = heldRun();
    const onAllDisconnected = jest.fn();
    const tree = await render({ serverCount: 2, onAllDisconnected });
    await press(tree, 'machine-deletion-all');
    await press(tree, 'machine-deletion-all-confirm');
    legacy.loadLeftovers.mockResolvedValue(leftovers([[LAPTOP, 'Laptop', 'disconnected']]));
    await ReactTestRenderer.act(async () => {
      run.report(LAPTOP, { state: 'disconnected' });
      run.finish({ disconnected: [LAPTOP], remaining: [] });
    });
    await ReactTestRenderer.act(async () => {});

    expect(texts(tree)).toContain(
      'The listed machines are disconnected. Try deleting your account again.',
    );
    const done = host(tree, 'machine-deletion-done');
    expect(done.props.accessibilityRole).toBe('alert');
    expect(everything(tree)).not.toMatch(/delete your account now/i);
    expect(everything(tree)).not.toMatch(/^Machines disconnected/m);
    expect(has(tree, 'machine-deletion-unseen')).toBe(false);
    expect(onAllDisconnected).toHaveBeenCalledTimes(1);
    expect(registration.deleteAccount).not.toHaveBeenCalled();
    expect(deleteRequest).not.toHaveBeenCalled();

    // The next try is refused again for the machine this list never showed:
    // the done line gives way to where that machine is retired.
    await refusedAgain(tree, { serverCount: 1, refusals: 2, onAllDisconnected });
    expect(has(tree, 'machine-deletion-done')).toBe(false);
    expect(texts(tree)).toContain(MACHINE_DELETION_COPY.unseenCounted(1));
    expect(deleteRequest).not.toHaveBeenCalled();
  });

  test('with App Lock on, it keeps the code-entry instruction', async () => {
    legacy.loadLeftovers.mockResolvedValue(leftovers([[LAPTOP, 'Laptop', 'connected']]));
    legacy.disconnectAllMachines.mockImplementation(async () => {
      legacy.loadLeftovers.mockResolvedValue(leftovers([[LAPTOP, 'Laptop', 'disconnected']]));
      return { disconnected: [LAPTOP], remaining: [] };
    });
    const tree = await render({ lockOn: true });
    await press(tree, 'machine-deletion-all');
    await press(tree, 'machine-deletion-all-confirm');
    expect(texts(tree)).toContain(
      'The listed machines are disconnected. Enter your code and try deleting your account again.',
    );
  });

  test('a partial run keeps the failed machine, its reason and Disconnect all, and claims no success', async () => {
    legacy.loadLeftovers.mockResolvedValue(
      leftovers([
        [LAPTOP, 'Laptop', 'connected'],
        [DESK, 'Desk', 'connected'],
      ]),
    );
    const run = heldRun();
    const tree = await render();
    await press(tree, 'machine-deletion-all');
    await press(tree, 'machine-deletion-all-confirm');
    legacy.loadLeftovers.mockResolvedValue(
      leftovers([
        [LAPTOP, 'Laptop', 'disconnected'],
        [DESK, 'Desk', 'connected'],
      ]),
    );
    await ReactTestRenderer.act(async () => {
      run.report(LAPTOP, { state: 'disconnected' });
      run.report(DESK, {
        state: 'failed',
        message: 'Couldn’t reach the server — this may not have gone through. Trying again is safe.',
      });
      run.finish({ disconnected: [LAPTOP], remaining: [DESK] });
    });
    await ReactTestRenderer.act(async () => {});

    const reason = host(tree, `deletion-machine-${DESK}-error`);
    expect(reason.props.accessibilityRole).toBe('alert');
    expect(has(tree, 'machine-deletion-done')).toBe(false);
    expect(has(tree, 'machine-deletion-unseen')).toBe(false);
    expect(everything(tree)).not.toContain('The listed machines are disconnected.');
    await press(tree, 'machine-deletion-all');
    expect(texts(tree)).toContain('This permanently retires the key of the listed connected machine.');
  });
});

describe('a contact that may be a machine', () => {
  test('a refusal that takes it off the list leaves its reason on screen, with nothing to press', async () => {
    legacy.loadLeftovers.mockResolvedValue(
      leftovers([
        [LAPTOP, 'Laptop', 'connected'],
        [MAYBE, 'Maybe', 'possible'],
      ]),
    );
    legacy.disconnectMachine.mockImplementation(async () => {
      // The server said it is not a machine of this account: the next read
      // no longer lists it.
      legacy.loadLeftovers.mockResolvedValue(leftovers([[LAPTOP, 'Laptop', 'connected']]));
      return { ok: false, message: 'Not a machine you paired — nothing changed.' };
    });
    const tree = await render();
    await press(tree, `legacy-machine-${MAYBE}-disconnect`);
    await press(tree, `legacy-machine-${MAYBE}-confirm`);

    expect(texts(tree)).toContain('Not a machine you paired — nothing changed.');
    const reason = host(tree, `legacy-machine-${MAYBE}-error`);
    expect(reason.props.accessibilityRole).toBe('alert');
    expect(has(tree, `legacy-machine-${MAYBE}-disconnect`)).toBe(false);
  });

  test('a success that changes its row keeps the result', async () => {
    legacy.loadLeftovers.mockResolvedValue(leftovers([[MAYBE, 'Maybe', 'possible']]));
    legacy.disconnectMachine.mockImplementation(async () => {
      legacy.loadLeftovers.mockResolvedValue(leftovers([[MAYBE, 'Maybe', 'disconnected']]));
      return { ok: true };
    });
    const tree = await render({ serverCount: 1 });
    await press(tree, `legacy-machine-${MAYBE}-disconnect`);
    await press(tree, `legacy-machine-${MAYBE}-confirm`);

    expect(texts(tree)).toContain(LEGACY_AGENTS_COPY.disconnected);
    // It was the one machine left: the next step is to try deleting again,
    // not the advice about machines this list cannot show.
    expect(texts(tree)).toContain(
      'The listed machines are disconnected. Try deleting your account again.',
    );
    expect(has(tree, 'machine-deletion-unseen')).toBe(false);
    expect(deleteRequest).not.toHaveBeenCalled();
  });
});
