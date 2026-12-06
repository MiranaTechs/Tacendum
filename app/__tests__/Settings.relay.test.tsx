import React from 'react';
import ReactTestRenderer from 'react-test-renderer';
import { SettingsScreen } from '../src/screens/SettingsScreen';
import * as calling from '../src/call';
import { relayForPeer } from '../src/call/policy';

/**
 * Settings → CALLS: the app-wide always-relay switch.
 *
 * `setAlwaysRelay` shipped, worked, and was called from NO screen. The
 * published terms and privacy policy both describe "an app-wide always-relay
 * switch that overrides every per-person memory" — a control a person could
 * read about and never find. A setting with no surface is the same defect as a
 * surface with no setting, and neither shows up in a unit test of the piece
 * that does exist.
 *
 * FALSIFIERS, run at authoring time, restored, with what went red:
 *  - have `chooseRelay` set React state and NOT call `setAlwaysRelay`: 3 of 5
 *    fail while the switch still moves — exactly the shape of a switch that
 *    appears to work and changes nothing.
 *  - remove the row's testIDs, i.e. no row at all — the shipped state this
 *    file exists to make impossible: 4 of 5 fail.
 *  - drop `testID="settings-relay-note"` (the visible line under the switch)
 *    or the row's ⓘ (`settings-relay-info`): 1 fails, the disclosure. */

const keychain = (
  jest.requireMock('tacendum-crypto') as { __keychain: Map<string, string> }
).__keychain;

jest.mock('../src/api', () => ({
  apiDeletePushToken: jest.fn(async () => undefined),
  apiRegisterPushToken: jest.fn(async () => undefined),
  apiTurnCredentials: jest.fn(async () => ({
    iceServers: [],
    ttlSeconds: 3600,
  })),
}));

/** Open a row's ⓘ: the testID lands on the disclosure composite first, so
 * the press names the node that actually carries onPress. */
async function openInfo(
  tree: ReactTestRenderer.ReactTestRenderer,
  testID: string,
): Promise<void> {
  const node = tree.root
    .findAllByProps({ testID })
    .find(n => n.props.onPress !== undefined)!;
  await ReactTestRenderer.act(async () => {
    node.props.onPress();
  });
}

async function render(): Promise<ReactTestRenderer.ReactTestRenderer> {
  let tree!: ReactTestRenderer.ReactTestRenderer;
  await ReactTestRenderer.act(async () => {
    tree = ReactTestRenderer.create(
      <SettingsScreen
        onBack={() => {}}
        onOpenLinkedDevices={() => {}}
        onOpenAccountEmail={() => {}}
      />,
    );
  });
  await press(tree, 'settings-category-chats');
  return tree;
}

async function press(
  tree: ReactTestRenderer.ReactTestRenderer,
  testID: string,
): Promise<void> {
  await ReactTestRenderer.act(async () => {
    tree.root.findByProps({ testID }).props.onPress();
  });
}

/** Whether the row's switch reads On. */
function isOn(tree: ReactTestRenderer.ReactTestRenderer): boolean {
  return tree.root.findByProps({ testID: 'settings-relay-switch' }).props
    .accessibilityState.checked as boolean;
}

beforeEach(async () => {
  keychain.clear();
  calling.resetCallingForTests();
  await calling.loadAlwaysRelay();
});

afterEach(() => {
  calling.resetCallingForTests();
});

describe('Settings → CALLS', () => {
  it('offers the switch, and starts from the loaded preference', async () => {
    const tree = await render();
    expect(isOn(tree)).toBe(false);
  });

  it('turning it on changes what the call module will actually do', async () => {
    // The assertion that matters: not that the switch is drawn On, but that
    // the module the controller reads per call now says yes.
    const tree = await render();
    await press(tree, 'settings-relay-switch');

    expect(calling.alwaysRelayEnabled()).toBe(true);
    expect(isOn(tree)).toBe(true);
  });

  it('persists the choice past a relaunch', async () => {
    const tree = await render();
    await press(tree, 'settings-relay-switch');

    // The process ends; the module's in-memory value goes with it.
    calling.resetCallingForTests();
    expect(calling.alwaysRelayEnabled()).toBe(false);
    await calling.loadAlwaysRelay();

    expect(calling.alwaysRelayEnabled()).toBe(true);
    expect(keychain.get('tacendum.alwaysRelay')).toBe('1');
  });

  it('turns back off, and that persists too', async () => {
    const tree = await render();
    await press(tree, 'settings-relay-switch');
    await press(tree, 'settings-relay-switch');
    expect(isOn(tree)).toBe(false);

    calling.resetCallingForTests();
    await calling.loadAlwaysRelay();
    expect(calling.alwaysRelayEnabled()).toBe(false);
    expect(keychain.get('tacendum.alwaysRelay')).toBe('0');
  });

  it('states the cost before the switch is thrown, not after', async () => {
    // Every claim in this note is one the Privacy Policy also makes. The
    // three that must survive an edit: relaying costs latency, the relay sees
    // traffic but not content, and the first call is protected either way —
    // without that last one, "Off" reads as "hand my address to strangers".
    const tree = await render();
    // The trade — the address against call quality — stays VISIBLE in the
    // one line under the switch; both sides of it in full, and the
    // machinery, sit behind the row's ⓘ, closed until opened, and directly
    // under its own row rather than after the sheet.
    const caption = tree.root.findByProps({ testID: 'settings-relay-note' })
      .props.children as string;
    expect(caption).toBe(
      'Hides your IP address from the other person. Call quality may be lower.',
    );
    expect(JSON.stringify(tree.toJSON())).not.toMatch(/hear none of it/i);
    expect(JSON.stringify(tree.toJSON())).not.toMatch(/On: every call/);

    await openInfo(tree, 'settings-relay-info');
    const note = JSON.stringify(tree.toJSON());
    expect(note).toMatch(/On: every call goes through our relay/);
    expect(note).toMatch(/Off: /);
    expect(note).toMatch(/IP address/);
    expect(note).toMatch(/first call/i);
    expect(note).toMatch(/longer to connect/i);
    expect(note).toMatch(/how much you send/i);
    expect(note).toMatch(/hear none of it/i);
  });

  it('says that someone you allowed direct calls with is called directly even the first time', async () => {
    // The exception, from the function each call asks: with this switch off,
    // a person's "Allow direct" wins on the very first call.
    expect(
      relayForPeer({ global: false, remembered: false, hasCalledBefore: false }),
    ).toBe(false);
    // With the switch on, nothing a person chose can make a call go direct.
    expect(
      relayForPeer({ global: true, remembered: false, hasCalledBefore: false }),
    ).toBe(true);

    const tree = await render();
    await openInfo(tree, 'settings-relay-info');
    const note = JSON.stringify(tree.toJSON());
    // Both the line that was under the switch and the full note say so…
    expect(note).toContain(
      'Off: after your first call with someone, later calls may go direct and ' +
        'show the other person’s device your IP address. If you chose ' +
        '“Allow direct” for someone, even your first call with them may go direct.',
    );
    expect(note).toContain(
      'your first call with someone new is still relayed, unless you chose ' +
        '“Allow direct” for them, which lets even a first call go direct.',
    );
    // …and neither promises the first call is relayed whatever happens.
    expect(note).not.toMatch(/whichever way this is set/);
    expect(note).not.toMatch(/never learns/);
  });
});
