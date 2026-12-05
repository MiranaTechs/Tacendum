/**
 * Settings' "Old AI connections": what earlier versions set up with AI
 * agents, and the way to undo each, on the model in legacyAgents.ts (whose
 * own behaviour legacyAgents.model.test.ts pins; here it is spied, and the
 * question is what the screen offers and says).
 *
 *  - Only the groups that have something are drawn; with nothing, one line.
 *  - Disconnect asks first and says what it did; a linked device's machine
 *    and a retired one offer nothing to press.
 *  - Stop sharing needs no confirmation and says what happened.
 *  - A saved prompt can be shown, copied (the confirmation promises no
 *    clearing time) and deleted after a confirmation.
 *  - The teaching lines sit behind the ⓘ.
 */

import React from 'react';
import ReactTestRenderer from 'react-test-renderer';
import { Text } from 'react-native';
import * as legacyAgents from '../src/legacyAgents';
import type { Leftovers } from '../src/legacyAgents';
import { LEGACY_AGENTS_COPY, LegacyAgentsSection } from '../src/ui/LegacyAgentsSection';

const COPY = LEGACY_AGENTS_COPY;

const ALL: Leftovers = {
  machines: [
    { id: 'm-connected', name: 'Build box', state: 'connected' },
    { id: 'm-possible', name: 'Old helper', state: 'possible', evidence: 'records' },
    { id: 'm-elsewhere', name: 'Tablet helper', state: 'elsewhere' },
    { id: 'm-retired', name: 'Laptop helper', state: 'disconnected' },
  ],
  sharing: [{ id: 'a-granted', name: 'Notes agent' }],
  prompts: [
    {
      id: 7,
      peerId: 'm-connected',
      name: 'Morning brief',
      prompt: 'Summarise what changed overnight.',
      forName: 'Build box',
    },
  ],
};

let current: Leftovers;
/** The accounts rooms here name as AI agents with no sharing recorded. */
let candidates: legacyAgents.WithdrawalCandidate[];

beforeEach(() => {
  current = ALL;
  candidates = [];
  jest.spyOn(legacyAgents, 'loadLeftovers').mockImplementation(async () => current);
  jest
    .spyOn(legacyAgents, 'loadWithdrawalCandidates')
    .mockImplementation(async () => candidates);
});

afterEach(() => {
  jest.restoreAllMocks();
});

async function render(onChanged = jest.fn()) {
  let tree!: ReactTestRenderer.ReactTestRenderer;
  // Async, so the first read's answer lands inside act.
  await ReactTestRenderer.act(async () => {
    tree = ReactTestRenderer.create(<LegacyAgentsSection onChanged={onChanged} />);
  });
  await ReactTestRenderer.act(async () => {});
  return { tree, onChanged };
}
function byId(tree: ReactTestRenderer.ReactTestRenderer, id: string) {
  return tree.root.findAll(n => n.props.testID === id);
}
function has(tree: ReactTestRenderer.ReactTestRenderer, id: string): boolean {
  return byId(tree, id).length > 0;
}
/** The host element a testID lands on: it carries the accessibility props. */
function host(tree: ReactTestRenderer.ReactTestRenderer, id: string) {
  const found = byId(tree, id).filter(n => typeof n.type === 'string');
  if (found.length === 0) throw new Error(`no host element ${id}`);
  return found[0]!;
}
function texts(tree: ReactTestRenderer.ReactTestRenderer): string[] {
  return tree.root.findAllByType(Text).map(n => {
    const kids = n.props.children;
    return Array.isArray(kids) ? kids.join('') : String(kids ?? '');
  });
}
async function press(tree: ReactTestRenderer.ReactTestRenderer, id: string) {
  await ReactTestRenderer.act(async () => {
    byId(tree, id)
      .find(n => typeof n.props.onPress === 'function')!
      .props.onPress();
  });
  await ReactTestRenderer.act(async () => {});
}

test('every group that has something is drawn, with its header, lead and states', async () => {
  const { tree } = await render();
  const shown = texts(tree);
  expect(shown).toContain(COPY.lead);
  for (const header of [COPY.machinesHeader, COPY.sharingHeader, COPY.promptsHeader]) {
    expect(shown).toContain(header);
  }
  for (const state of Object.values(COPY.machineState)) expect(shown).toContain(state);
  expect(shown).toContain(COPY.sharingState);
  expect(shown).toContain(COPY.promptFor('Build box'));
  expect(shown).toContain('Morning brief');
  // The prompt's words are not on screen until asked for.
  expect(shown).not.toContain('Summarise what changed overnight.');
  expect(shown).not.toContain(COPY.empty);
});

test('only the groups that have something are drawn', async () => {
  current = { machines: [ALL.machines[0]!], sharing: [], prompts: [] };
  const { tree } = await render();
  const shown = texts(tree);
  expect(shown).toContain(COPY.machinesHeader);
  expect(shown).not.toContain(COPY.sharingHeader);
  expect(shown).not.toContain(COPY.promptsHeader);
});

test('with nothing left, one line says so', async () => {
  current = { machines: [], sharing: [], prompts: [] };
  const { tree } = await render();
  expect(texts(tree)).toContain(COPY.empty);
  expect(texts(tree)).not.toContain(COPY.machinesHeader);
});

test('the teaching lines sit behind the ⓘ', async () => {
  const { tree } = await render();
  for (const line of COPY.info) expect(texts(tree)).not.toContain(line);
  await press(tree, 'legacy-agents-info');
  for (const line of COPY.info) expect(texts(tree)).toContain(line);
});

test("a linked device's machine and a retired one offer nothing to press; the others offer Disconnect", async () => {
  const { tree } = await render();
  expect(has(tree, 'legacy-machine-m-connected-disconnect')).toBe(true);
  expect(has(tree, 'legacy-machine-m-possible-disconnect')).toBe(true);
  expect(has(tree, 'legacy-machine-m-elsewhere-disconnect')).toBe(false);
  expect(has(tree, 'legacy-machine-m-retired-disconnect')).toBe(false);
});

test('Disconnect asks first; Not now changes nothing; confirming retires the key and says so', async () => {
  const disconnect = jest
    .spyOn(legacyAgents, 'disconnectMachine')
    .mockResolvedValue({ ok: true });
  const { tree, onChanged } = await render();

  await press(tree, 'legacy-machine-m-connected-disconnect');
  expect(texts(tree)).toContain(COPY.disconnectQuestion);
  await press(tree, 'legacy-machine-m-connected-cancel');
  expect(disconnect).not.toHaveBeenCalled();
  expect(texts(tree)).not.toContain(COPY.disconnectQuestion);

  await press(tree, 'legacy-machine-m-connected-disconnect');
  await press(tree, 'legacy-machine-m-connected-confirm');
  expect(disconnect).toHaveBeenCalledWith('m-connected');
  expect(texts(tree)).toContain(COPY.disconnected);
  expect(onChanged).toHaveBeenCalled();
});

test('a failed Disconnect shows the sentence the model chose', async () => {
  jest
    .spyOn(legacyAgents, 'disconnectMachine')
    .mockResolvedValue({ ok: false, message: 'Not a machine you paired — nothing changed.' });
  const { tree } = await render();

  await press(tree, 'legacy-machine-m-possible-disconnect');
  await press(tree, 'legacy-machine-m-possible-confirm');
  expect(texts(tree)).toContain('Not a machine you paired — nothing changed.');
  expect(texts(tree)).not.toContain(COPY.disconnected);
});

test('Stop sharing needs no confirmation and says what happened', async () => {
  const stop = jest.spyOn(legacyAgents, 'stopSharing').mockResolvedValue({ ok: true });
  const { tree, onChanged } = await render();

  await press(tree, 'legacy-sharing-a-granted-stop');
  expect(stop).toHaveBeenCalledWith('a-granted');
  expect(texts(tree)).toContain(legacyAgents.STOP_SHARING_COPY.done);
  expect(onChanged).toHaveBeenCalled();
});

test('a Stop sharing that did not complete says so, and is not reported as done', async () => {
  jest
    .spyOn(legacyAgents, 'stopSharing')
    .mockResolvedValue({ ok: false, message: legacyAgents.STOP_SHARING_COPY.notRecorded });
  const { tree, onChanged } = await render();

  await press(tree, 'legacy-sharing-a-granted-stop');
  expect(texts(tree)).toContain(legacyAgents.STOP_SHARING_COPY.notRecorded);
  expect(texts(tree)).not.toContain(legacyAgents.STOP_SHARING_COPY.done);
  expect(onChanged).not.toHaveBeenCalled();
});

test('a saved prompt can be shown and hidden', async () => {
  const { tree } = await render();
  await press(tree, 'legacy-prompt-7-show');
  expect(texts(tree)).toContain('Summarise what changed overnight.');
  await press(tree, 'legacy-prompt-7-show');
  expect(texts(tree)).not.toContain('Summarise what changed overnight.');
});

test('Copy says "Copied." and promises no time for clearing it', async () => {
  const copy = jest.spyOn(legacyAgents, 'copySavedPrompt').mockImplementation(() => {});
  const { tree } = await render();
  await press(tree, 'legacy-prompt-7-copy');
  expect(copy).toHaveBeenCalledWith('Summarise what changed overnight.');
  const notice = texts(tree).filter(line => line.startsWith('Copied'));
  expect(notice).toEqual([COPY.copied]);
  expect(COPY.copied).toBe('Copied.');
});

describe('a result stays on screen when its row changes or leaves the list', () => {
  test('a machine just disconnected keeps its result after the reload marks it Disconnected', async () => {
    jest.spyOn(legacyAgents, 'disconnectMachine').mockImplementation(async () => {
      current = {
        ...ALL,
        machines: ALL.machines.map(m =>
          m.id === 'm-connected' ? { ...m, state: 'disconnected' as const } : m,
        ),
      };
      return { ok: true };
    });
    const { tree } = await render();
    await press(tree, 'legacy-machine-m-connected-disconnect');
    await press(tree, 'legacy-machine-m-connected-confirm');

    expect(texts(tree)).toContain(COPY.machineState.disconnected);
    expect(texts(tree)).toContain(COPY.disconnected);
    const done = host(tree, 'legacy-machine-m-connected-done');
    expect(done.props.accessibilityRole).toBe('alert');
    expect(has(tree, 'legacy-machine-m-connected-disconnect')).toBe(false);
  });

  test('a possible machine the server refused leaves the list, and its reason stays with its name', async () => {
    jest.spyOn(legacyAgents, 'disconnectMachine').mockImplementation(async () => {
      current = { ...ALL, machines: ALL.machines.filter(m => m.id !== 'm-possible') };
      return { ok: false, message: 'Not a machine you paired — nothing changed.' };
    });
    const { tree } = await render();
    await press(tree, 'legacy-machine-m-possible-disconnect');
    await press(tree, 'legacy-machine-m-possible-confirm');

    expect(texts(tree)).toContain('Old helper');
    expect(texts(tree)).toContain('Not a machine you paired — nothing changed.');
    // Nothing left to press, and no claim it may still be a machine.
    expect(has(tree, 'legacy-machine-m-possible-disconnect')).toBe(false);
    expect(texts(tree)).not.toContain(COPY.machineState.possible);
  });

  test('a Stop sharing that worked keeps its result after the agent leaves the list', async () => {
    jest.spyOn(legacyAgents, 'stopSharing').mockImplementation(async () => {
      current = { ...ALL, sharing: [] };
      return { ok: true };
    });
    const { tree } = await render();
    await press(tree, 'legacy-sharing-a-granted-stop');

    expect(texts(tree)).toContain('Notes agent');
    expect(texts(tree)).toContain(legacyAgents.STOP_SHARING_COPY.done);
    const done = host(tree, 'legacy-sharing-a-granted-done');
    expect(done.props.accessibilityRole).toBe('alert');
    expect(has(tree, 'legacy-sharing-a-granted-stop')).toBe(false);
    expect(texts(tree)).not.toContain(COPY.sharingState);
  });

  test('the last thing undone leaves its result beside the line saying nothing is left', async () => {
    current = { machines: [], sharing: [ALL.sharing[0]!], prompts: [] };
    jest.spyOn(legacyAgents, 'stopSharing').mockImplementation(async () => {
      current = { machines: [], sharing: [], prompts: [] };
      return { ok: true };
    });
    const { tree } = await render();
    await press(tree, 'legacy-sharing-a-granted-stop');
    expect(texts(tree)).toContain(COPY.empty);
    expect(texts(tree)).toContain(legacyAgents.STOP_SHARING_COPY.done);
  });
});

describe('a double tap sends one request', () => {
  test('on the Disconnect confirmation', async () => {
    let release!: (result: { ok: true }) => void;
    const disconnect = jest
      .spyOn(legacyAgents, 'disconnectMachine')
      .mockImplementation(() => new Promise(resolve => (release = resolve)));
    const { tree } = await render();
    await press(tree, 'legacy-machine-m-connected-disconnect');
    const confirm = byId(tree, 'legacy-machine-m-connected-confirm').find(
      n => typeof n.props.onPress === 'function',
    )!;
    await ReactTestRenderer.act(async () => {
      confirm.props.onPress();
      confirm.props.onPress();
    });
    expect(disconnect).toHaveBeenCalledTimes(1);
    await ReactTestRenderer.act(async () => release({ ok: true }));
  });

  test('on Stop sharing', async () => {
    let release!: (result: { ok: true }) => void;
    const stop = jest
      .spyOn(legacyAgents, 'stopSharing')
      .mockImplementation(() => new Promise(resolve => (release = resolve)));
    const { tree } = await render();
    const action = byId(tree, 'legacy-sharing-a-granted-stop').find(
      n => typeof n.props.onPress === 'function',
    )!;
    await ReactTestRenderer.act(async () => {
      action.props.onPress();
      action.props.onPress();
    });
    expect(stop).toHaveBeenCalledTimes(1);
    await ReactTestRenderer.act(async () => release({ ok: true }));
  });
});

test('Delete asks first; Not now keeps the prompt; confirming deletes it', async () => {
  const remove = jest.spyOn(legacyAgents, 'deleteSavedPrompt').mockResolvedValue(true);
  const { tree, onChanged } = await render();

  await press(tree, 'legacy-prompt-7-delete');
  expect(texts(tree)).toContain(COPY.deleteQuestion);
  await press(tree, 'legacy-prompt-7-cancel');
  expect(remove).not.toHaveBeenCalled();

  await press(tree, 'legacy-prompt-7-delete');
  await press(tree, 'legacy-prompt-7-confirm');
  expect(remove).toHaveBeenCalledWith(7);
  expect(onChanged).toHaveBeenCalled();
});

/**
 * Sharing an earlier version granted that this device never recorded: an
 * account a room here names as an AI agent is offered a withdrawal, and any
 * other account can be named by its Tacendum ID. Both only withdraw (the
 * model's withdrawSharing / withdrawSharingById, pinned in
 * legacyAgents.withdraw.test.ts): nothing is recorded, nobody is marked.
 */
describe('turning off sharing this device never recorded', () => {
  const WREN: legacyAgents.WithdrawalCandidate = {
    id: '01WRENAGENT000000000000000',
    name: 'Wren',
    rooms: [
      { groupId: '01R00MB00KS000000000000000', name: 'Book club' },
      { groupId: '01R00MK1TCHEN0000000000000', name: 'Kitchen' },
    ],
  };
  const NOTHING: Leftovers = { machines: [], sharing: [], prompts: [] };

  test('a room’s agent is listed with its rooms; Turn off sharing withdraws and says only that sharing is off', async () => {
    candidates = [WREN];
    const withdraw = jest.spyOn(legacyAgents, 'withdrawSharing').mockResolvedValue({ ok: true });
    const { tree } = await render();
    expect(texts(tree)).toContain(COPY.candidatesHeader);
    expect(texts(tree)).toContain('Wren');
    expect(texts(tree)).toContain('In Book club, Kitchen');

    await press(tree, `legacy-candidate-${WREN.id}-turn-off`);
    expect(withdraw).toHaveBeenCalledWith(WREN.id);
    expect(texts(tree)).toContain(legacyAgents.WITHDRAW_COPY.done);
    expect(host(tree, `legacy-candidate-${WREN.id}-done`).props.accessibilityRole).toBe('alert');
    // Repeating it is safe, and offered.
    await press(tree, `legacy-candidate-${WREN.id}-turn-off`);
    expect(withdraw).toHaveBeenCalledTimes(2);
  });

  test('a withdrawal that did not go through says why', async () => {
    candidates = [WREN];
    jest
      .spyOn(legacyAgents, 'withdrawSharing')
      .mockResolvedValue({ ok: false, message: legacyAgents.STOP_SHARING_COPY.offline });
    const { tree } = await render();
    await press(tree, `legacy-candidate-${WREN.id}-turn-off`);
    expect(texts(tree)).toContain(legacyAgents.STOP_SHARING_COPY.offline);
    expect(texts(tree)).not.toContain(legacyAgents.WITHDRAW_COPY.done);
  });

  test('the ID form is always there, and sends what was typed', async () => {
    const withdrawById = jest
      .spyOn(legacyAgents, 'withdrawSharingById')
      .mockResolvedValue({ ok: true, id: WREN.id });
    const { tree } = await render();
    expect(texts(tree)).toContain(COPY.byIdHeader);
    const submit = host(tree, 'legacy-withdraw-id-submit');
    // Nothing typed: nothing to send.
    expect(submit.props.accessibilityState.disabled).toBe(true);

    await type(tree, 'legacy-withdraw-id-input', ` ${WREN.id} `);
    await press(tree, 'legacy-withdraw-id-submit');
    expect(withdrawById).toHaveBeenCalledWith(` ${WREN.id} `);
    expect(texts(tree)).toContain(legacyAgents.WITHDRAW_COPY.done);
  });

  test.each([
    ['text that holds no ID', legacyAgents.WITHDRAW_COPY.notAnId],
    ['this user’s own ID', legacyAgents.WITHDRAW_COPY.ownId],
  ] as const)('the form says so for %s', async (_label, message) => {
    jest
      .spyOn(legacyAgents, 'withdrawSharingById')
      .mockResolvedValue({ ok: false, id: null, message });
    const { tree } = await render();
    await type(tree, 'legacy-withdraw-id-input', 'something');
    await press(tree, 'legacy-withdraw-id-submit');
    expect(texts(tree)).toContain(message);
    expect(host(tree, 'legacy-withdraw-id-error').props.accessibilityRole).toBe('alert');
  });

  test('with nothing recorded, one line says so, and the ID form is still offered', async () => {
    current = NOTHING;
    const { tree } = await render();
    expect(texts(tree)).toContain(COPY.empty);
    expect(texts(tree)).not.toContain(COPY.candidatesHeader);
    expect(has(tree, 'legacy-withdraw-id-input')).toBe(true);
    // The teaching sits behind the ⓘ, not on the page.
    for (const line of COPY.info) expect(texts(tree)).not.toContain(line);
  });

  test('candidates that cannot be read say so, and never "nothing left"', async () => {
    current = NOTHING;
    jest
      .spyOn(legacyAgents, 'loadWithdrawalCandidates')
      .mockRejectedValue(new Error('records unreadable'));
    const { tree } = await render();
    expect(texts(tree)).toContain(COPY.loadFailed);
    expect(texts(tree)).not.toContain(COPY.empty);
    expect(has(tree, 'legacy-withdraw-id-input')).toBe(true);
  });
});

async function type(tree: ReactTestRenderer.ReactTestRenderer, id: string, text: string) {
  await ReactTestRenderer.act(async () => {
    host(tree, id).props.onChangeText(text);
  });
}

describe('what the section says about sharing and other devices', () => {
  test('a machine another of this user’s devices recorded is described as recorded there, with nothing to press', async () => {
    const { tree } = await render();
    expect(COPY.machineState.elsewhere).toBe('Recorded on your other device — disconnect it there');
    expect(texts(tree)).toContain(COPY.machineState.elsewhere);
    expect(has(tree, 'legacy-machine-m-elsewhere-disconnect')).toBe(false);
  });

  test('behind the ⓘ: Stop sharing tries to tell the shared rooms, older versions there may show it, and only no other record reopens the conversation', async () => {
    const { tree } = await render();
    expect(COPY.info[1]).toBe(
      'Stop sharing takes back your permission for an agent to receive your messages. Tacendum tries to tell the rooms you share with it; people there on earlier versions may see a notice. You can write to it again only if no other record here marks it as an AI agent.',
    );
    await press(tree, 'legacy-agents-info');
    expect(texts(tree)).toContain(COPY.info[1]);
  });
});
