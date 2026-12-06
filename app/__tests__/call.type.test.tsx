/**
 * The words on the call surfaces take their roles from the type table, so
 * they follow the system text size the way the rest of the app does and a
 * look changes them by changing the table.
 *
 * Each text is found by what it says and its style is held to the table
 * entry of its role, never to a number: the other person's name is the
 * display title on one line, the call's state and its timer are secondary
 * (the timer in tabular figures), notices and small print are the compact
 * body, a name on a tile or in the minimized call is the compact strong role,
 * and a button's label is the button role. Letters drawn inside a tile's disc
 * or across a video surface are sized from that element and do not scale.
 */

import React from 'react';
import { AccessibilityInfo, StyleSheet, Text } from 'react-native';
import ReactTestRenderer from 'react-test-renderer';
import { SafeAreaProvider } from 'react-native-safe-area-context';
import type { CallState } from '@tacendum/shared';
import type { GroupCallView, GroupLegView } from '../src/call/group';
import { ControlButton } from '../src/components/CallControls';
import { CallScreen } from '../src/screens/CallScreen';
import { CALL_CAP_COPY, GroupCallScreen } from '../src/screens/GroupCallScreen';
import { IncomingCallScreen } from '../src/screens/IncomingCallScreen';
import { CallOverlay, OVERLAY_AUDIO_BOX } from '../src/screens/CallOverlay';
import { CallTile } from '../src/ui/CallTile';
import { themeTokens, type TypeRole } from '../src/theme';

const t = themeTokens('light');
const T = 1_800_000_000_000;
const originalReduceMotion = AccessibilityInfo.isReduceMotionEnabled;

beforeAll(() => {
  AccessibilityInfo.isReduceMotionEnabled = jest.fn(
    () => new Promise<boolean>(() => undefined),
  );
});

afterAll(() => {
  AccessibilityInfo.isReduceMotionEnabled = originalReduceMotion;
});

const mounted: ReactTestRenderer.ReactTestRenderer[] = [];
afterEach(() => {
  ReactTestRenderer.act(() => {
    for (const tree of mounted.splice(0)) tree.unmount();
  });
});

function mount(node: React.JSX.Element): ReactTestRenderer.ReactTestRenderer {
  let tree!: ReactTestRenderer.ReactTestRenderer;
  ReactTestRenderer.act(() => {
    tree = ReactTestRenderer.create(
      <SafeAreaProvider
        initialMetrics={{
          frame: { x: 0, y: 0, width: 390, height: 844 },
          insets: { top: 47, left: 0, right: 0, bottom: 34 },
        }}
      >
        {node}
      </SafeAreaProvider>,
    );
  });
  mounted.push(tree);
  return tree;
}

/** The Text that says exactly `words`. */
function text(
  tree: ReactTestRenderer.ReactTestRenderer,
  words: string,
): ReactTestRenderer.ReactTestInstance {
  const found = tree.root.findAll(
    n => n.type === Text && [n.props.children].flat().join('') === words,
  );
  expect(found).toHaveLength(1);
  return found[0]!;
}

function flat(node: ReactTestRenderer.ReactTestInstance): Record<string, unknown> {
  return StyleSheet.flatten(node.props.style) as Record<string, unknown>;
}

/** The node's style carries every value of the role's table entry. */
function expectRole(node: ReactTestRenderer.ReactTestInstance, role: TypeRole): void {
  expect(flat(node)).toMatchObject(t.type[role]);
}

function expectTabular(node: ReactTestRenderer.ReactTestInstance): void {
  expect(flat(node).fontVariant).toEqual(['tabular-nums']);
}

/** A display title (24 points and larger) on one line: it shrinks to fit
 * rather than breaking, and stops growing at 1.3 times. */
function expectOneLineTitle(node: ReactTestRenderer.ReactTestInstance): void {
  expectRole(node, 'display');
  expect(t.type.display.fontSize).toBeGreaterThanOrEqual(24);
  expect(node.props.numberOfLines).toBe(1);
  expect(node.props.adjustsFontSizeToFit).toBe(true);
  expect(node.props.minimumFontScale).toBe(0.7);
  expect(node.props.maxFontSizeMultiplier).toBe(1.3);
}

function callState(
  over: Partial<NonNullable<CallState['call']>> & {
    name?: CallState['name'];
  } = {},
): CallState {
  const { name = 'connected', ...call } = over;
  return {
    name,
    call: {
      cid: '01J0000000000000000000000A',
      peerId: 'P1',
      direction: 'out',
      video: false,
      peerAudio: true,
      peerVideo: false,
      startedAt: T - 60_000,
      connectedAt: T - 65_000,
      remoteOfferSdp: '',
      pendingIce: [],
      remoteReady: true,
      ...call,
    },
  } as CallState;
}

function callScreen(over: Partial<React.ComponentProps<typeof CallScreen>> = {}) {
  return mount(
    <CallScreen
      state={callState()}
      peerName="Dana"
      muted={false}
      videoEnabled={false}
      speakerOn={false}
      onToggleMute={jest.fn()}
      onToggleVideo={jest.fn()}
      onFlipCamera={jest.fn()}
      onToggleSpeaker={jest.fn()}
      onHangup={jest.fn()}
      now={() => T}
      {...over}
    />,
  );
}

describe('the 1:1 call screen', () => {
  it('draws the name as the display title on one line, the state and the timer as secondary', () => {
    const tree = callScreen();
    expectOneLineTitle(text(tree, 'Dana'));
    expectRole(text(tree, 'Connected'), 'secondary');
    const timer = text(tree, '1:05');
    expectRole(timer, 'secondary');
    expectTabular(timer);
    expectRole(text(tree, 'Checking connection…'), 'compactBody');
  });

  it('draws a video call’s waiting line in secondary and its notices in the compact body', () => {
    const tree = callScreen({
      state: callState({ video: true, peerVideo: true }),
      videoEnabled: true,
      pressureNotice: 'Video paused to cool down',
      offerVoice: true,
      onSwitchToVoice: jest.fn(),
    });
    expectRole(text(tree, 'Video starting…'), 'secondary');
    expectRole(text(tree, 'Video paused to cool down'), 'compactBody');
    const offer = text(tree, 'Low battery · Switch to voice');
    expectRole(offer, 'compactBody');
    expect(offer.props.maxFontSizeMultiplier).toBe(1.6);
  });

  it('draws the reconnect notice and its action in the compact body', () => {
    const tree = callScreen({
      state: callState({ name: 'reconnecting', video: true, peerVideo: true }),
      videoEnabled: true,
    });
    expectRole(
      text(
        tree,
        'Connection interrupted. Audio and video may pause while Tacendum reconnects.',
      ),
      'compactBody',
    );
    const action = text(tree, 'Turn camera off while reconnecting');
    expectRole(action, 'compactBody');
    expect(action.props.maxFontSizeMultiplier).toBe(1.6);
  });

  it('draws a refused control’s sentence in the compact body', async () => {
    const tree = callScreen({ onToggleMute: jest.fn(() => 'refused' as const) });
    const mute = tree.root.findAll(
      n => n.props.accessibilityLabel === 'Mute' && typeof n.props.onPress === 'function',
    )[0]!;
    await ReactTestRenderer.act(async () => {
      mute.props.onPress();
    });
    expectRole(text(tree, 'Couldn’t mute the microphone. Try again.'), 'compactBody');
  });

  it('sizes the letters across a video surface from the surface, in the row title’s weight, without scaling', () => {
    const tree = callScreen({
      state: callState({ video: true, peerVideo: true }),
    });
    const letters = text(tree, 'D');
    expect(letters.props.allowFontScaling).toBe(false);
    expect(flat(letters).fontWeight).toBe(t.type.rowTitle.fontWeight);
  });
});

const ME = '01ME000000000000000000000A';
const ANA = '01ANA00000000000000000000A';
const BEN = '01BEN00000000000000000000A';
const NAMES: Record<string, string> = { [ANA]: 'Ana', [BEN]: 'Ben' };

const leg = (peerId: string, phase: GroupLegView['phase']): GroupLegView => ({
  peerId,
  phase,
  skipped: null,
  invitedAt: null,
});

function groupView(over: Partial<GroupCallView> = {}): GroupCallView {
  return {
    sid: '01SESSION00000000000000000',
    sessionKey: 1,
    starterId: ME,
    selfId: ME,
    roomId: null,
    roster: [ME, ANA, BEN],
    video: false,
    phase: 'live',
    legs: [leg(ANA, 'connected'), leg(BEN, 'ringing')],
    startedAt: T - 60_000,
    connectedAt: T - 65_000,
    muted: false,
    speakerOn: false,
    ...over,
  };
}

function groupScreen(over: Partial<React.ComponentProps<typeof GroupCallScreen>> = {}) {
  return mount(
    <GroupCallScreen
      view={groupView()}
      nameFor={id => NAMES[id] ?? null}
      onToggleMute={jest.fn()}
      onToggleSpeaker={jest.fn()}
      onEnd={jest.fn()}
      now={() => T}
      {...over}
    />,
  );
}

describe('the group call screen', () => {
  it('draws who the call is with as the display title, the state and the timer as secondary', () => {
    const tree = groupScreen({ view: groupView({ muted: true }) });
    expectOneLineTitle(text(tree, 'Ana and Ben'));
    const header = tree.root.findAll(
      n => n.type === Text && [n.props.children].flat().join('') === 'Connected',
    );
    // The header's state line, and the tile that says the same of Ana.
    expect(header).toHaveLength(2);
    expectRole(header[0]!, 'secondary');
    const timer = text(tree, '1:05');
    expectRole(timer, 'secondary');
    expectTabular(timer);
    expectRole(text(tree, 'Muted'), 'compactBody');
  });

  it('draws the cap and a dropped person’s sentence in the compact body', async () => {
    const six = ['01C', '01D', '01E'].map(p => (p + '0'.repeat(26)).slice(0, 26));
    const tree = groupScreen({
      view: groupView({ roster: [ME, ANA, BEN, ...six] }),
      onAdd: jest.fn(),
      onToggleMute: jest.fn(async () => [
        { peerId: BEN, cid: '01CIDBEN000000000000000000', applied: false, closed: true },
      ]),
    });
    expectRole(text(tree, CALL_CAP_COPY), 'compactBody');
    const mute = tree.root.findAll(
      n => n.props.testID === 'group-call-mute' && typeof n.props.onPress === 'function',
    )[0]!;
    await ReactTestRenderer.act(async () => {
      mute.props.onPress();
    });
    expectRole(
      text(tree, 'Ben was disconnected because Tacendum couldn’t apply the change for them.'),
      'compactBody',
    );
  });
});

describe('a group call tile', () => {
  it('draws the name in the compact strong role on one line and the state in the compact body', () => {
    const tree = mount(<CallTile leg={leg(ANA, 'ringing')} name="Ana" />);
    const name = text(tree, 'Ana');
    expectRole(name, 'compactStrong');
    expect(name.props.numberOfLines).toBe(1);
    expect(name.props.adjustsFontSizeToFit).toBe(true);
    expect(name.props.minimumFontScale).toBe(0.7);
    expectRole(text(tree, 'Ringing…'), 'compactBody');
  });

  it('sizes the disc’s letters from the disc, as Avatar does, and does not scale them', () => {
    const tree = mount(<CallTile leg={leg(ANA, 'connected')} name="Ana" />);
    const letters = text(tree, 'A');
    const disc = flat(letters.parent!);
    expect(typeof disc.width).toBe('number');
    expect(disc.height).toBe(disc.width);
    expect(flat(letters).fontSize).toBe(Math.round((disc.width as number) * 0.34));
    expect(flat(letters).fontWeight).toBe(t.type.rowTitle.fontWeight);
    expect(letters.props.allowFontScaling).toBe(false);
  });
});

function incoming(over: Partial<React.ComponentProps<typeof IncomingCallScreen>> = {}) {
  return mount(
    <IncomingCallScreen
      peerId="P1"
      peerName="Dana"
      withVideo={false}
      onAccept={jest.fn()}
      onAcceptAudioOnly={jest.fn()}
      onDecline={jest.fn()}
      {...over}
    />,
  );
}

describe('the incoming call screen', () => {
  it('draws the caller as the display title, the call’s state as secondary, and the labels in the button role', () => {
    const tree = incoming();
    expectOneLineTitle(text(tree, 'Dana'));
    expectRole(text(tree, 'Incoming call'), 'secondary');
    for (const label of ['Answer', 'Decline']) {
      const node = text(tree, label);
      expectRole(node, 'button');
      expect(node.props.maxFontSizeMultiplier).toBe(1.6);
    }
  });

  it('draws the no-camera note in the compact body', () => {
    const tree = incoming({ withVideo: true, cameraAvailable: false });
    expectRole(text(tree, 'Incoming video call'), 'secondary');
    expectRole(
      text(tree, 'Video isn’t available right now, so this will connect as audio.'),
      'compactBody',
    );
  });
});

describe('the minimized call', () => {
  it('draws the pill’s name in the compact strong role and its time in the compact body, both stopping where they fit the pill', () => {
    const tree = mount(
      <CallOverlay state={callState()} peerName="Dana" onRestore={jest.fn()} now={() => T} />,
    );
    const name = text(tree, 'Dana');
    const time = text(tree, '1:05');
    expectRole(name, 'compactStrong');
    expectRole(time, 'compactBody');
    expectTabular(time);
    for (const node of [name, time]) {
      expect(node.props.numberOfLines).toBe(1);
      expect(node.props.adjustsFontSizeToFit).toBe(true);
      expect(node.props.minimumFontScale).toBe(0.7);
    }
    const limit = name.props.maxFontSizeMultiplier as number;
    expect(time.props.maxFontSizeMultiplier).toBe(limit);
    expect(limit).toBeGreaterThan(1);
    expect(
      limit * (t.type.compactStrong.lineHeight + t.type.compactBody.lineHeight),
    ).toBeLessThanOrEqual(OVERLAY_AUDIO_BOX.height);
  });

  it('draws the video window’s time in the compact strong role, tabular and fixed', () => {
    const tree = mount(
      <CallOverlay
        state={callState({ video: true, peerVideo: true })}
        peerName="Dana"
        onRestore={jest.fn()}
        now={() => T}
      />,
    );
    const time = text(tree, '1:05');
    expectRole(time, 'compactStrong');
    expectTabular(time);
    expect(time.props.allowFontScaling).toBe(false);
  });
});

describe('a call control', () => {
  it('draws a glyph it has no icon for in the body role', () => {
    const tree = mount(
      <ControlButton
        label="Hold"
        glyph="H"
        active={false}
        onPress={jest.fn()}
        theme={t}
      />,
    );
    expectRole(text(tree, 'H'), 'body');
  });
});
