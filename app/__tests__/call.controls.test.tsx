/**
 * The controls each call surface offers: which ones, in which order, under
 * which label and testID.
 *
 * A call must be exactly as usable after a change to how its screens are
 * drawn as before it: a thumb finds End, Answer and Decline where it found
 * them, and a screen reader meets the same controls in the same order. So
 * every surface is rendered in the states that change what it offers, and the
 * list of its controls (role, label, testID, in tree order) is asserted whole.
 * A control that is added, dropped, renamed or moved fails here.
 */

import React from 'react';
import { AccessibilityInfo } from 'react-native';
import ReactTestRenderer from 'react-test-renderer';
import { SafeAreaProvider } from 'react-native-safe-area-context';
import type { CallState } from '@tacendum/shared';
import type { LegPhase } from '@tacendum/shared/call-session';
import type { GroupCallView, GroupLegView } from '../src/call/group';
import * as calling from '../src/call';
import { CallScreen } from '../src/screens/CallScreen';
import { GroupCallScreen } from '../src/screens/GroupCallScreen';
import { IncomingCallScreen } from '../src/screens/IncomingCallScreen';
import { CallOverlay } from '../src/screens/CallOverlay';
import { CallPicker } from '../src/ui/CallPicker';

const T = 1_800_000_000_000;
const originalReduceMotion = AccessibilityInfo.isReduceMotionEnabled;

beforeAll(() => {
  // The system preference is not under test; a promise that never settles
  // keeps it from updating a mounted screen outside act().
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
  jest.restoreAllMocks();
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

/** Every control a person or a screen reader can act on, in tree order: the
 * native element that carries a button or checkbox role. */
function controls(tree: ReactTestRenderer.ReactTestRenderer): string[] {
  return tree.root
    .findAll(
      n =>
        typeof n.type === 'string' &&
        (n.props.accessibilityRole === 'button' ||
          n.props.accessibilityRole === 'checkbox'),
    )
    .map(
      n =>
        `${n.props.accessibilityRole} | ${String(n.props.accessibilityLabel)} | ${String(
          n.props.testID ?? '-',
        )}`,
    );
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

function callScreen(
  over: Partial<React.ComponentProps<typeof CallScreen>> = {},
): string[] {
  return controls(
    mount(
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
    ),
  );
}

describe('the 1:1 call screen offers the same controls', () => {
  it('on a connected audio call that can be minimized', () => {
    expect(callScreen({ onMinimize: jest.fn() })).toEqual([
      'button | Minimize call | call-minimize',
      'button | Mute | -',
      'button | Speaker on | -',
      'button | End call | -',
    ]);
  });

  it('on a ringing outgoing audio call, muted with the speaker on', () => {
    expect(
      callScreen({
        state: callState({ name: 'outgoing_ringing', connectedAt: null }),
        muted: true,
        speakerOn: true,
      }),
    ).toEqual([
      'button | Unmute | -',
      'button | Speaker off | -',
      'button | End call | -',
    ]);
  });

  it('on a connected video call with every notice and offer showing', () => {
    expect(
      callScreen({
        state: callState({ video: true, peerVideo: true }),
        videoEnabled: true,
        onMinimize: jest.fn(),
        pressureNotice: 'Low Power Mode',
        pressureRestorable: true,
        onRestoreQuality: jest.fn(),
        offerVoice: true,
        onSwitchToVoice: jest.fn(),
      }),
    ).toEqual([
      'button | Dana\'s video, full screen | -',
      'button | Your video, small | -',
      'button | Minimize call | call-minimize',
      'button | Low Power Mode · Tap to restore | -',
      'button | Switch to voice to save battery | -',
      'button | Mute | -',
      'button | Turn camera off | -',
      'button | Flip camera | -',
      'button | Speaker on | -',
      'button | End call | -',
    ]);
  });

  it('on a reconnecting video call with the camera on', () => {
    expect(
      callScreen({
        state: callState({ name: 'reconnecting', video: true, peerVideo: true }),
        videoEnabled: true,
      }),
    ).toEqual([
      'button | Dana\'s video, full screen | -',
      'button | Your video, small | -',
      'button | Turn camera off while reconnecting | call-reconnect-camera-off',
      'button | Mute | -',
      'button | Turn camera off | -',
      'button | Flip camera | -',
      'button | Speaker on | -',
      'button | End call | -',
    ]);
  });
});

const ME = '01ME000000000000000000000A';
const ANA = '01ANA00000000000000000000A';
const BEN = '01BEN00000000000000000000A';
const NAMES: Record<string, string> = { [ANA]: 'Ana', [BEN]: 'Ben' };

const leg = (peerId: string, phase: LegPhase): GroupLegView => ({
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

function groupScreen(
  over: Partial<React.ComponentProps<typeof GroupCallScreen>> = {},
): string[] {
  return controls(
    mount(
      <GroupCallScreen
        view={groupView()}
        nameFor={id => NAMES[id] ?? null}
        onToggleMute={jest.fn()}
        onToggleSpeaker={jest.fn()}
        onEnd={jest.fn()}
        now={() => T}
        {...over}
      />,
    ),
  );
}

describe('the group call screen offers the same controls', () => {
  it('to the starter of a live call', () => {
    expect(groupScreen({ onAdd: jest.fn() })).toEqual([
      'button | Mute | group-call-mute',
      'button | Speaker on | group-call-speaker',
      'button | Add someone | group-call-add',
      'button | End call | group-call-end',
    ]);
  });

  it('to a member of a live video call, muted with the speaker on', () => {
    expect(
      groupScreen({
        view: groupView({
          starterId: ANA,
          video: true,
          muted: true,
          speakerOn: true,
        }),
        onToggleCamera: jest.fn(),
        cameraOn: true,
      }),
    ).toEqual([
      'button | Unmute | group-call-mute',
      'button | Speaker off | group-call-speaker',
      'button | Turn camera off | group-call-camera',
      'button | Leave call | group-call-end',
    ]);
  });

  it('while it rings at this device', () => {
    expect(
      groupScreen({
        view: groupView({ starterId: ANA, phase: 'ringing', connectedAt: null }),
        onAnswer: jest.fn(),
        onDecline: jest.fn(),
      }),
    ).toEqual([
      'button | Decline | group-call-decline',
      'button | Answer | group-call-answer',
    ]);
  });
});

function incoming(
  over: Partial<React.ComponentProps<typeof IncomingCallScreen>> = {},
): string[] {
  return controls(
    mount(
      <IncomingCallScreen
        peerId="P1"
        peerName="Dana"
        withVideo={false}
        onAccept={jest.fn()}
        onAcceptAudioOnly={jest.fn()}
        onDecline={jest.fn()}
        {...over}
      />,
    ),
  );
}

describe('the incoming call screen offers the same controls', () => {
  it('for an audio call', () => {
    expect(incoming()).toEqual([
      'button | Answer | -',
      'button | Decline | -',
    ]);
  });

  it('for a video call with the camera available', () => {
    expect(incoming({ withVideo: true, cameraAvailable: true })).toEqual([
      'button | Answer with video | -',
      'button | Decline | -',
      'button | Answer without video | -',
    ]);
  });

  it('for a video call with no camera', () => {
    expect(incoming({ withVideo: true, cameraAvailable: false })).toEqual([
      'button | Answer | -',
      'button | Decline | -',
    ]);
  });

  it('for a video call while the camera is still being checked', () => {
    jest
      .spyOn(calling, 'cameraAvailableForAnswer')
      .mockReturnValue(new Promise<boolean>(() => undefined));
    expect(incoming({ withVideo: true })).toEqual([
      'button | Checking camera… | -',
      'button | Decline | -',
      'button | Answer without video | -',
    ]);
  });
});

function overlay(
  over: Partial<React.ComponentProps<typeof CallOverlay>> = {},
): string[] {
  return controls(
    mount(
      <CallOverlay
        state={callState()}
        peerName="Dana"
        onRestore={jest.fn()}
        onHangup={jest.fn()}
        now={() => T}
        {...over}
      />,
    ),
  );
}

describe('the minimized call offers the same controls', () => {
  it('as the audio pill', () => {
    expect(overlay()).toEqual([
      'button | Dana, 1 minute | call-overlay',
      'button | End call | call-overlay-end',
    ]);
  });

  it('as the video window', () => {
    expect(
      overlay({ state: callState({ video: true, peerVideo: true }) }),
    ).toEqual([
      'button | Dana, 1 minute | call-overlay',
      'button | End call | call-overlay-end',
    ]);
  });
});

describe('the call picker offers the same controls', () => {
  it('with two people to choose from', () => {
    expect(
      controls(
        mount(
          <CallPicker
            candidates={[
              { peerId: ANA, name: 'Ana' },
              { peerId: BEN, name: null },
            ]}
            cap={6}
            maxHeight={400}
            onCancel={jest.fn()}
            onStart={jest.fn()}
          />,
        ),
      ),
    ).toEqual([
      'button | Cancel | call-picker-cancel',
      `checkbox | Ana | call-picker-row-${ANA}`,
      `checkbox | Someone | call-picker-row-${BEN}`,
      'button | Why a call is smaller than a group | call-picker-about',
      'button | Start call | call-picker-start',
    ]);
  });
});
