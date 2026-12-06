/**
 * The call surfaces read their shapes and distances from the theme's tables:
 * the 44-point target, the spacing scale, the circle, the card, the small
 * avatar. A table read is only visible when the table changes, so every
 * surface here is drawn with a theme whose values are moved off today's
 * numbers, and each size, radius and distance must follow it. A number
 * written into a component stays where it was and fails.
 *
 * The switch-to-voice offer, which was shorter than the 44-point target, is
 * held to it here like every other control on these screens.
 */

jest.mock('../src/theme', () => {
  const actual = jest.requireActual('../src/theme');
  const base = actual.themeTokens('light');
  const moved = {
    ...base,
    space: {
      s0: 0.5, s1: 3, s2: 5, s3: 7, s4: 9, s5: 13, s6: 17, s7: 21,
      s8: 25, s9: 33, s10: 41, s11: 49, s12: 65, s13: 81,
    },
    radius: { ...base.radius, circle: 997, field: 11, card: 15 },
    layout: {
      ...base.layout,
      touchTarget: 46,
      avatar: { ...base.layout.avatar, room: 30 },
    },
  };
  return {
    ...actual,
    useTheme: () => moved,
    themeTokens: () => moved,
  };
});

import React from 'react';
import { AccessibilityInfo, StyleSheet, Text, View } from 'react-native';
import ReactTestRenderer from 'react-test-renderer';
import { SafeAreaProvider } from 'react-native-safe-area-context';
import type { CallState } from '@tacendum/shared';
import type { GroupCallView, GroupLegView } from '../src/call/group';
import { ControlButton } from '../src/components/CallControls';
import { CallScreen } from '../src/screens/CallScreen';
import { GroupCallScreen } from '../src/screens/GroupCallScreen';
import { IncomingCallScreen } from '../src/screens/IncomingCallScreen';
import { CallOverlay } from '../src/screens/CallOverlay';
import { Avatar } from '../src/ui/Avatar';
import { CallTile } from '../src/ui/CallTile';
import { card } from '../src/ui/recipes';
import { themeTokens } from '../src/theme';

/** The moved tables every component below is drawn with. */
const m = themeTokens('light');
const TOP = 47;
const BOTTOM = 34;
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
          insets: { top: TOP, left: 0, right: 0, bottom: BOTTOM },
        }}
      >
        {node}
      </SafeAreaProvider>,
    );
  });
  mounted.push(tree);
  return tree;
}

type Node = ReactTestRenderer.ReactTestInstance;
type Style = Record<string, unknown>;

function styleOf(node: Node): Style {
  const style = node.props.style;
  return (StyleSheet.flatten(
    typeof style === 'function' ? style({ pressed: false }) : style,
  ) ?? {}) as Style;
}

/** The one native element matching `pick`. */
function host(tree: ReactTestRenderer.ReactTestRenderer, pick: (n: Node) => boolean): Node {
  const found = tree.root.findAll(n => typeof n.type === 'string' && pick(n));
  expect(found).toHaveLength(1);
  return found[0]!;
}

/** The native element that lays out the Text saying `words`. */
function textHost(tree: ReactTestRenderer.ReactTestRenderer, words: string): Node {
  const found = tree.root.findAll(
    n => n.type === Text && [n.props.children].flat().join('') === words,
  );
  expect(found).toHaveLength(1);
  return found[0]!;
}

/** The nearest native View above `node` whose style matches `pick`. */
function viewAbove(node: Node, pick: (s: Style) => boolean): Style {
  let cursor: Node | null = node.parent;
  while (cursor) {
    if (String(cursor.type) === 'View' && pick(styleOf(cursor))) return styleOf(cursor);
    cursor = cursor.parent;
  }
  throw new Error('no such view');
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

describe('the 1:1 call screen reads the tables', () => {
  it('for its header, its minimize control and its control band', () => {
    const tree = callScreen({ onMinimize: jest.fn() });
    expect(styleOf(host(tree, n => n.props.testID === 'call-header'))).toMatchObject({
      paddingTop: TOP + m.space.s5,
      paddingHorizontal: m.space.s7,
      paddingBottom: m.space.s5,
    });
    expect(styleOf(host(tree, n => n.props.testID === 'call-minimize'))).toMatchObject({
      width: m.layout.touchTarget,
      height: m.layout.touchTarget,
      borderRadius: m.layout.touchTarget / 2,
      marginBottom: m.space.s2,
    });
    expect(
      viewAbove(textHost(tree, 'Connected'), s => s.flexDirection === 'row'),
    ).toMatchObject({ marginTop: m.space.s2 });
    expect(styleOf(textHost(tree, 'Checking connection…'))).toMatchObject({
      marginTop: m.space.s3,
    });
    const mute = host(tree, n => n.props.accessibilityLabel === 'Mute');
    expect(
      viewAbove(mute, s => s.justifyContent === 'space-around'),
    ).toMatchObject({
      paddingHorizontal: m.space.s6,
      paddingTop: m.space.s6,
      paddingBottom: BOTTOM + m.space.s7,
    });
  });

  it('for its notices and the actions beside them', () => {
    const tree = callScreen({
      state: callState({ name: 'reconnecting', video: true, peerVideo: true }),
      videoEnabled: true,
      pressureNotice: 'Low Power Mode',
      pressureRestorable: true,
      onRestoreQuality: jest.fn(),
      offerVoice: true,
      onSwitchToVoice: jest.fn(),
    });
    expect(
      styleOf(host(tree, n => n.props.testID === 'call-reconnect-camera-off')),
    ).toMatchObject({
      minHeight: m.layout.touchTarget,
      marginTop: m.space.s2,
      borderRadius: m.radius.circle,
    });
    expect(
      viewAbove(
        textHost(tree, 'Connection interrupted. Audio and video may pause while Tacendum reconnects.'),
        s => s.alignItems === 'center',
      ),
    ).toMatchObject({ marginTop: m.space.s1 });
    expect(
      styleOf(host(tree, n => n.props.accessibilityLabel === 'Low Power Mode · Tap to restore')),
    ).toMatchObject({
      paddingHorizontal: m.space.s6,
      paddingVertical: m.space.s6,
      marginTop: m.space.s0,
    });
    expect(
      styleOf(host(tree, n => n.props.accessibilityLabel === 'Switch to voice to save battery')),
    ).toMatchObject({
      minHeight: m.layout.touchTarget,
      paddingVertical: m.space.s4,
      borderRadius: m.radius.circle,
    });
  });

  it('for the corner preview’s corner', () => {
    const tree = callScreen({
      state: callState({ video: true, peerVideo: true }),
      videoEnabled: true,
    });
    const pip = host(tree, n => styleOf(n).zIndex === 1 && styleOf(n).overflow === 'hidden');
    expect(styleOf(pip).borderRadius).toBe(m.radius.field);
  });
});

describe('a call control reads the tables', () => {
  it('for its target, its shape and the shade under a finger', () => {
    const tree = mount(
      <ControlButton label="End call" glyph="end-call" active={false} danger onPress={jest.fn()} theme={m} onMedia={false} />,
    );
    const button = host(tree, n => n.props.accessibilityLabel === 'End call');
    expect(styleOf(button)).toMatchObject({
      minWidth: m.layout.touchTarget,
      minHeight: m.layout.touchTarget,
      borderRadius: m.layout.touchTarget / 2,
    });
    const press = tree.root.findAll(
      n => n.props.accessibilityLabel === 'End call' && typeof n.props.children === 'function',
    )[0]!;
    const shade = mount(<View>{press.props.children({ pressed: true, hovered: false })}</View>);
    expect(
      styleOf(host(shade, n => n.props.testID === 'call-press-shade')).borderRadius,
    ).toBe(m.layout.touchTarget / 2);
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

describe('the group call screen reads the tables', () => {
  it('for its header, its grid, its footer and its control band', () => {
    const six = ['01C', '01D', '01E'].map(p => (p + '0'.repeat(26)).slice(0, 26));
    const view: GroupCallView = {
      sid: '01SESSION00000000000000000',
      sessionKey: 1,
      starterId: ME,
      selfId: ME,
      roomId: null,
      roster: [ME, ANA, BEN, ...six],
      video: false,
      phase: 'live',
      legs: [leg(ANA, 'connected'), leg(BEN, 'ringing')],
      startedAt: T - 60_000,
      connectedAt: T - 65_000,
      muted: true,
      speakerOn: false,
    };
    const tree = mount(
      <GroupCallScreen
        view={view}
        nameFor={id => NAMES[id] ?? null}
        onToggleMute={jest.fn()}
        onToggleSpeaker={jest.fn()}
        onAdd={jest.fn()}
        onEnd={jest.fn()}
        now={() => T}
      />,
    );
    const title = textHost(tree, 'Ana and Ben');
    expect(viewAbove(title, () => true)).toMatchObject({
      paddingTop: TOP + m.space.s5,
      paddingHorizontal: m.space.s7,
    });
    expect(styleOf(textHost(tree, 'Muted')).marginTop).toBe(m.space.s3);
    expect(
      viewAbove(textHost(tree, '1:05'), s => s.flexDirection === 'row').marginTop,
    ).toBe(m.space.s2);
    expect(styleOf(host(tree, n => n.props.testID === 'group-call-grid'))).toMatchObject({
      paddingHorizontal: m.space.s5,
    });
    const cap = host(tree, n => n.props.testID === 'group-call-cap');
    expect(styleOf(cap).paddingHorizontal).toBe(m.space.s8);
    expect(viewAbove(cap, () => true)).toMatchObject({
      paddingTop: m.space.s4,
      paddingBottom: BOTTOM + m.space.s7,
    });
    const mute = host(tree, n => n.props.testID === 'group-call-mute');
    expect(viewAbove(mute, s => s.justifyContent === 'space-around')).toMatchObject({
      paddingHorizontal: m.space.s6,
      paddingTop: m.space.s6,
    });
  });
});

describe('a group call tile reads the tables', () => {
  it('is a card from the recipe with its own hairline edge, and its disc a circle', () => {
    const tree = mount(<CallTile leg={leg(ANA, 'connected')} name="Ana" testID="tile" />);
    const tile = styleOf(host(tree, n => n.props.testID === 'tile'));
    const recipe = card(m);
    expect(tile).toMatchObject({
      backgroundColor: recipe.backgroundColor,
      borderRadius: recipe.borderRadius,
      padding: recipe.padding,
      paddingHorizontal: m.space.s5,
      gap: m.space.s3,
      borderWidth: 1,
      borderColor: m.color.lineSoft,
    });
    expect(tile.paddingVertical).toBeUndefined();
    const letters = textHost(tree, 'A');
    expect(styleOf(letters.parent!).borderRadius).toBe(m.radius.circle);
  });
});

describe('the incoming call screen reads the tables', () => {
  it('for its spacing, its face and the target of each answer', () => {
    const tree = mount(
      <IncomingCallScreen
        peerId="P1"
        peerName="Dana"
        withVideo
        cameraAvailable
        onAccept={jest.fn()}
        onAcceptAudioOnly={jest.fn()}
        onDecline={jest.fn()}
      />,
    );
    const content = tree.root.findAll(
      n => typeof n.type === 'string' && n.props.contentContainerStyle !== undefined,
    )[0]!;
    expect(StyleSheet.flatten(content.props.contentContainerStyle)).toMatchObject({
      paddingTop: TOP + m.space.s10,
      paddingBottom: BOTTOM + m.space.s9,
      paddingHorizontal: m.space.s7,
      gap: m.space.s9,
    });
    const avatar = tree.root.findAllByType(Avatar)[0]!;
    const wrap = viewAbove(avatar, s => s.width === 112);
    expect(wrap.borderRadius).toBe(m.radius.circle);
    expect(viewAbove(avatar, s => s.gap !== undefined).gap).toBe(m.space.s5);
    for (const label of ['Answer with video', 'Decline', 'Answer without video']) {
      expect(styleOf(host(tree, n => n.props.accessibilityLabel === label))).toMatchObject({
        minWidth: m.layout.touchTarget,
        paddingHorizontal: m.space.s5,
        paddingVertical: m.space.s6,
      });
    }
    const decline = host(tree, n => n.props.accessibilityLabel === 'Decline');
    expect(viewAbove(decline, s => s.flexDirection === 'row').gap).toBe(m.space.s5);
    expect(
      viewAbove(decline, s => s.flexDirection !== 'row' && s.gap !== undefined).gap,
    ).toBe(m.space.s5);
  });
});

describe('the minimized call reads the tables', () => {
  it('for the audio pill: its picture, its spacing and its End', () => {
    const tree = mount(
      <CallOverlay state={callState()} peerName="Dana" onRestore={jest.fn()} onHangup={jest.fn()} now={() => T} />,
    );
    expect(tree.root.findAllByType(Avatar)[0]!.props.size).toBe(m.layout.avatar.room);
    const pill = host(tree, n => n.props.testID === 'call-overlay-window');
    expect(styleOf(pill)).toMatchObject({
      paddingLeft: m.space.s3,
      paddingRight: m.space.s3,
      gap: m.space.s4,
    });
    expect(styleOf(host(tree, n => n.props.testID === 'call-overlay')).gap).toBe(m.space.s4);
    const end = host(tree, n => n.props.testID === 'call-overlay-end');
    expect(styleOf(end)).toMatchObject({
      width: m.layout.touchTarget,
      height: m.layout.touchTarget,
      borderRadius: m.layout.touchTarget / 2,
    });
    const press = tree.root.findAll(
      n => n.props.testID === 'call-overlay-end' && typeof n.props.children === 'function',
    )[0]!;
    const shade = mount(<View>{press.props.children({ pressed: true, hovered: false })}</View>);
    expect(
      styleOf(host(shade, n => n.props.testID === 'call-press-shade')).borderRadius,
    ).toBe(m.layout.touchTarget / 2);
  });

  it('for the video window: its corner and the band under its time', () => {
    const tree = mount(
      <CallOverlay
        state={callState({ video: true, peerVideo: true })}
        peerName="Dana"
        onRestore={jest.fn()}
        onHangup={jest.fn()}
        now={() => T}
      />,
    );
    expect(styleOf(host(tree, n => n.props.testID === 'call-overlay')).borderRadius).toBe(
      m.radius.field,
    );
    expect(styleOf(textHost(tree, '1:05'))).toMatchObject({
      paddingHorizontal: m.space.s4,
      paddingVertical: m.space.s3,
    });
  });
});
