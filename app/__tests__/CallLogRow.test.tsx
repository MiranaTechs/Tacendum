import React from 'react';
import { StatusBar, StyleSheet, Text } from 'react-native';
import ReactTestRenderer from 'react-test-renderer';
import {
  CallLogRow,
  callDuration,
  callLabel,
  type CallLogRowData,
} from '../src/components/CallLogRow';
import { IncomingCallScreen } from '../src/screens/IncomingCallScreen';
import { SafeAreaProvider } from 'react-native-safe-area-context';
import { ThemeProvider, themeTokens } from '../src/theme';

/**
 * Call log rows and the incoming-call screen.
 *
 * The rows are LOCAL — each side derives its own from its own state machine
 * and the two never exchange log data — so what is tested here is that the
 * distinctions a person relies on survive: missed is not declined, and a call
 * that never connected is not a zero-second call.
 */

const T = 1_800_000_000_000;

function row(over: Partial<CallLogRowData> = {}): CallLogRowData {
  return {
    cid: '01J0000000000000000000000A',
    direction: 'in',
    kind: 'audio',
    reason: 'hangup',
    connectedAt: T - 65_000,
    endedAt: T,
    missed: false,
    ...over,
  };
}

const METRICS = {
  frame: { x: 0, y: 0, width: 390, height: 844 },
  insets: { top: 47, left: 0, right: 0, bottom: 34 },
};

const mounted: ReactTestRenderer.ReactTestRenderer[] = [];
afterEach(() => {
  ReactTestRenderer.act(() => {
    for (const t of mounted.splice(0)) t.unmount();
  });
});

function mount(element: React.JSX.Element) {
  let tree!: ReactTestRenderer.ReactTestRenderer;
  ReactTestRenderer.act(() => {
    tree = ReactTestRenderer.create(
      <SafeAreaProvider initialMetrics={METRICS}>{element}</SafeAreaProvider>,
    );
  });
  mounted.push(tree);
  const byLabel = (label: string) =>
    tree.root.findAll(
      n => n.props.accessibilityLabel === label && typeof n.type !== 'string',
    )[0];
  return { tree, byLabel };
}

describe('what a call row says', () => {
  it('separates missed from declined — they are different events', () => {
    expect(callLabel(row({ missed: true, direction: 'in' }))).toBe(
      'Missed audio call',
    );
    expect(callLabel(row({ reason: 'decline' }))).toBe('Audio call declined');
  });

  it('says "no answer" for an outgoing call nobody picked up', () => {
    // From the caller's side "missed" would be wrong — they did not miss it.
    expect(callLabel(row({ missed: true, direction: 'out' }))).toBe(
      'Audio call, no answer',
    );
  });

  it('says "no answer" and "cancelled" from the CALLER\'s reason, which never carries missed', () => {
    // `missed` is only ever true on the receiving side, so an outgoing call
    // that rang out rendered as a plain "Outgoing audio call" with no
    // duration — the label above was unreachable from the caller's rows.
    expect(
      callLabel(
        row({ direction: 'out', reason: 'timeout', connectedAt: null }),
      ),
    ).toBe('Audio call, no answer');
    expect(
      callLabel(
        row({
          direction: 'out',
          reason: 'cancelled',
          connectedAt: null,
          kind: 'video',
        }),
      ),
    ).toBe('Video call, cancelled');
    // A busy refusal on the callee's side is a missed call (the reducer marks
    // it so); the caller's own busy row keeps its word.
    expect(
      callLabel(
        row({
          direction: 'in',
          reason: 'busy',
          missed: true,
          connectedAt: null,
        }),
      ),
    ).toBe('Missed audio call');
    expect(
      callLabel(row({ direction: 'out', reason: 'busy', connectedAt: null })),
    ).toBe('Audio call, busy');
  });

  it('distinguishes a failure to connect from a call that happened', () => {
    expect(callLabel(row({ reason: 'failed_ice' }))).toBe(
      'Audio call failed to connect',
    );
    expect(callLabel(row({ reason: 'failed_media', kind: 'video' }))).toBe(
      'Video call failed to connect',
    );
  });

  it('names the kind', () => {
    expect(callLabel(row({ kind: 'video', missed: true }))).toBe(
      'Missed video call',
    );
  });
});

describe('duration', () => {
  it('is absent when the call never connected', () => {
    // Not "0:00" — that would assert a call took place.
    expect(callDuration(row({ connectedAt: null, missed: true }))).toBeNull();
  });

  it('measures from connection, not from dialling', () => {
    expect(callDuration(row({ connectedAt: T - 65_000, endedAt: T }))).toBe(
      '1:05',
    );
  });

  it('grows to hours', () => {
    expect(callDuration(row({ connectedAt: T - 3_725_000, endedAt: T }))).toBe(
      '1:02:05',
    );
  });
});

describe('the row does not rely on colour alone', () => {
  it('tells missed apart by its words, not just a red tint', () => {
    // Someone who cannot distinguish the colours must still be able to see
    // that a call was missed: the label says so.
    const t = themeTokens('light');
    const { tree } = mount(
      <CallLogRow
        row={row({ missed: true, connectedAt: null })}
        onRedial={jest.fn()}
      />,
    );
    const label = tree.root.findAll(
      n => n.type === Text && n.props.children === 'Missed audio call',
    )[0]!;
    expect(label).toBeTruthy();
    expect(StyleSheet.flatten(label.props.style).color).toBe(t.color.danger);
  });

  it('says the direction in words, with no arrow characters', () => {
    expect(callLabel(row({ direction: 'out' }))).toBe('Outgoing audio call');
    expect(callLabel(row({ direction: 'in' }))).toBe('Incoming audio call');
    for (const over of [
      { direction: 'out' as const },
      { direction: 'in' as const },
      { missed: true, connectedAt: null },
    ]) {
      const { tree } = mount(<CallLogRow row={row(over)} onRedial={jest.fn()} />);
      const shown = tree.root
        .findAllByType(Text)
        .map(n => String(n.props.children ?? ''))
        .join(' ');
      expect(shown).not.toMatch(/[↗↙⤫]/);
    }
  });

  it('announces the duration and the redial affordance together', () => {
    const { byLabel } = mount(<CallLogRow row={row()} onRedial={jest.fn()} />);
    expect(byLabel('Incoming audio call, 1:05. Call back.')).toBeTruthy();
  });

  it('redials the same KIND the original call was', () => {
    const onRedial = jest.fn();
    const { byLabel } = mount(
      <CallLogRow row={row({ kind: 'video' })} onRedial={onRedial} />,
    );
    ReactTestRenderer.act(() => {
      byLabel('Incoming video call, 1:05. Call back.').props.onPress();
    });
    expect(onRedial).toHaveBeenCalledWith('video');
  });

  it('keeps every word and spoken label, and the plain record when it cannot call back', () => {
    const missed = mount(
      <CallLogRow row={row({ missed: true, connectedAt: null })} onRedial={jest.fn()} />,
    );
    expect(missed.byLabel('Missed audio call. Call back.')).toBeTruthy();
    const plain = mount(<CallLogRow row={row()} />);
    const record = plain.byLabel('Incoming audio call, 1:05.');
    expect(record).toBeTruthy();
    expect(record.props.accessible).toBe(true);
    expect(record.props.onPress).toBeUndefined();
    expect(
      plain.tree.root.findAllByType(Text).map(n => String(n.props.children)),
    ).toEqual(['Incoming audio call', '1:05']);
  });
});

describe('the record is one of the conversation’s chips', () => {
  type Style = Record<string, unknown>;
  const chipOf = (tree: ReactTestRenderer.ReactTestRenderer) =>
    tree.root.find(n => n.props.testID === 'call-log-chip' && typeof n.type === 'string');
  const textOf = (tree: ReactTestRenderer.ReactTestRenderer, words: string) =>
    StyleSheet.flatten(
      tree.root.findAll(n => n.type === Text && n.props.children === words)[0]!.props.style,
    ) as Style;
  function expectRole(style: Style, role: Style) {
    for (const [key, value] of Object.entries(role)) {
      expect([key, style[key]]).toEqual([key, value]);
    }
  }

  const palettes = [['light', 'blue'], ['dark', 'blue'], ['light', 'green'], ['dark', 'green']] as const;

  it.each(palettes)(
    'in %s %s, the incoming fill with the day chip’s corner and no outline, its words in the compact body type',
    (mode, look) => {
      const t = themeTokens(mode, look);
      const { tree } = mount(
        <ThemeProvider mode={mode} look={look}>
          <CallLogRow row={row()} onRedial={jest.fn()} />
        </ThemeProvider>,
      );
      const chip = StyleSheet.flatten(chipOf(tree).props.style) as Style;
      expect(chip.backgroundColor).toBe(t.color.bubbleIn);
      expect(chip.borderRadius).toBe(t.radius.dayChip);
      expect(chip.borderWidth).toBeUndefined();
      expect(chip.borderColor).toBeUndefined();

      const label = textOf(tree, 'Incoming audio call');
      expectRole(label, t.type.compactBody);
      expect(label.color).toBe(t.color.bubbleInMeta);
      const duration = textOf(tree, '1:05');
      expectRole(duration, t.type.compactBody);
      expect(duration.color).toBe(t.color.bubbleInMeta);
      expect(duration.fontVariant).toEqual(['tabular-nums']);
    },
  );

  it.each(palettes)('in %s %s, draws a missed call’s words in danger', (mode, look) => {
    const t = themeTokens(mode, look);
    const { tree } = mount(
      <ThemeProvider mode={mode} look={look}>
        <CallLogRow row={row({ missed: true, connectedAt: null })} onRedial={jest.fn()} />
      </ThemeProvider>,
    );
    const label = textOf(tree, 'Missed audio call');
    expectRole(label, t.type.compactBody);
    expect(label.color).toBe(t.color.danger);
  });

  it.each(palettes)('in %s %s, keeps a full target and shows a press on the chip', (mode, look) => {
    const t = themeTokens(mode, look);
    const { tree, byLabel } = mount(
      <ThemeProvider mode={mode} look={look}>
        <CallLogRow row={row()} onRedial={jest.fn()} />
      </ThemeProvider>,
    );
    const press = byLabel('Incoming audio call, 1:05. Call back.');
    const frame = StyleSheet.flatten(press.props.style) as Style;
    expect(frame.minHeight).toBe(t.layout.touchTarget);
    expect(frame.alignSelf).toBe('center');
    expect((StyleSheet.flatten(chipOf(tree).props.style) as Style).minHeight).toBeUndefined();
    // Pressed, the chip takes the pressed fill.
    const pressed = press.props.children({ pressed: true }) as React.ReactElement<{
      style: unknown;
    }>;
    expect((StyleSheet.flatten(pressed.props.style as never) as Style).backgroundColor).toBe(
      t.color.paperInset,
    );
  });

  it('lets a long label wrap inside the chip rather than cutting it', () => {
    const { tree } = mount(
      <CallLogRow row={row({ reason: 'failed_media', kind: 'video' })} onRedial={jest.fn()} />,
    );
    const label = tree.root.findAll(
      n => n.type === Text && n.props.children === 'Video call failed to connect',
    )[0]!;
    expect(label.props.numberOfLines).toBeUndefined();
    expect((StyleSheet.flatten(label.props.style) as Style).flexShrink).toBe(1);
  });
});

describe('answering a call in the foreground', () => {
  function incoming(
    over: Partial<React.ComponentProps<typeof IncomingCallScreen>> = {},
  ) {
    const props = {
      peerId: '01HQBBBB00000000000000000A',
      peerName: 'Dana',
      withVideo: true,
      cameraAvailable: true,
      onAccept: jest.fn(),
      onAcceptAudioOnly: jest.fn(),
      onDecline: jest.fn(),
      ...over,
    };
    return { ...mount(<IncomingCallScreen {...props} />), props };
  }

  it('offers audio-only for a video invite', () => {
    // A video call at a bad moment is common; the alternative is decline and
    // call back, which costs both people a round trip.
    const { byLabel } = incoming({ withVideo: true });
    expect(byLabel('Answer without video')).toBeTruthy();
    expect(byLabel('Answer with video')).toBeTruthy();
  });

  it('does not offer it for an audio invite, where it would be the same button', () => {
    const { byLabel } = incoming({ withVideo: false });
    expect(byLabel('Answer without video')).toBeUndefined();
    expect(byLabel('Answer')).toBeTruthy();
  });

  it('answers audio when the camera is denied, and says so', () => {
    // Denial is a first-class state, not an error — and it is stated
    // rather than shown by a missing button.
    const { byLabel, props, tree } = incoming({
      withVideo: true,
      cameraAvailable: false,
    });
    expect(byLabel('Answer with video')).toBeUndefined();
    ReactTestRenderer.act(() => {
      byLabel('Answer').props.onPress();
    });
    expect(props.onAcceptAudioOnly).toHaveBeenCalled();
    const text = tree.root
      .findAll(n => typeof n.type === 'string' || true)
      .map(n => n.props.children)
      .filter((c): c is string => typeof c === 'string')
      .join(' ');
    expect(text).toContain('Video isn’t available right now');
  });

  it('declines', () => {
    const { byLabel, props } = incoming();
    ReactTestRenderer.act(() => {
      byLabel('Decline').props.onPress();
    });
    expect(props.onDecline).toHaveBeenCalled();
  });

  it('labels the whole screen for a screen reader', () => {
    const { byLabel } = incoming({ withVideo: true });
    expect(byLabel('Incoming video call from Dana')).toBeTruthy();
  });
});

/**
 * THE INCOMING-CALL SCREEN IS AN APP SCREEN (the white palette,
 * 2026-10-04). It never shows video, so it sits on the app's
 * own ground — white in light, charcoal in dark — with the status bar
 * following it; the answer and decline discs are the forest and red every
 * call surface uses, under white labels, in both appearances.
 *
 * FALSIFYING CASE, run at authoring time: before the change the root was
 * media black under light status glyphs, the name white, the neutral answer a
 * translucent white pill with a white label (invisible on a white app), and
 * in dark both discs took the lifted text colours.
 */
describe('the incoming-call screen is drawn on the app ground', () => {
  function screen(mode: 'light' | 'dark') {
    return mount(
      <ThemeProvider mode={mode}>
        <IncomingCallScreen
          peerId="01HQBBBB00000000000000000A"
          peerName="Dana"
          withVideo
          cameraAvailable
          onAccept={jest.fn()}
          onAcceptAudioOnly={jest.fn()}
          onDecline={jest.fn()}
        />
      </ThemeProvider>,
    );
  }

  const answerButton = (tree: ReactTestRenderer.ReactTestRenderer, label: string) => {
    const press = tree.root.findAll(
      n => n.props.accessibilityLabel === label && typeof n.props.style === 'function',
    )[0]!;
    const words = press.findAll(
      n => n.type === Text && [n.props.children].flat().join('') === label,
    )[0]!;
    return {
      disc: StyleSheet.flatten(press.props.style({ pressed: false })) as {
        backgroundColor?: string;
        borderWidth?: number;
        borderColor?: string;
      },
      label: StyleSheet.flatten(words.props.style).color,
    };
  };

  const textColour = (tree: ReactTestRenderer.ReactTestRenderer, body: string) =>
    StyleSheet.flatten(
      tree.root.findAll(
        n => n.type === Text && [n.props.children].flat().join('') === body,
      )[0]!.props.style,
    ).color;

  it('sits on the app’s ground under dark status glyphs, with charcoal type', () => {
    const t = themeTokens('light');
    const { tree, byLabel } = screen('light');
    const root = byLabel('Incoming video call from Dana');
    expect(StyleSheet.flatten(root.props.style).backgroundColor).toBe(
      t.color.paperGround,
    );
    const bars = tree.root.findAllByType(StatusBar);
    expect(bars).toHaveLength(1);
    expect(bars[0]!.props.barStyle).toBe('dark-content');
    expect(bars[0]!.props.backgroundColor).toBe(t.color.paperGround);
    expect(textColour(tree, 'Dana')).toBe(t.color.inkStrong);
    expect(textColour(tree, 'Incoming video call')).toBe(t.color.inkMuted);
    // The avatar's placement box draws nothing of its own: the Avatar inside
    // owns the disc and the ring.
    const box = tree.root
      .findAll(n => typeof n.type === 'string')
      .map(n => StyleSheet.flatten(n.props.style) as Record<string, unknown> | undefined)
      .find(s => s?.width === 112 && s?.height === 112)!;
    expect(box).toBeDefined();
    expect(box.backgroundColor).toBeUndefined();
    expect(box.borderWidth).toBeUndefined();
  });

  it('answers on the forest disc, declines on the red, and offers the neutral answer as a white disc in a gray ring', () => {
    const t = themeTokens('light');
    const { tree } = screen('light');
    expect(answerButton(tree, 'Answer with video')).toEqual({
      disc: expect.objectContaining({ backgroundColor: t.color.mediaAccent }),
      label: t.color.mediaInk,
    });
    expect(answerButton(tree, 'Decline')).toEqual({
      disc: expect.objectContaining({ backgroundColor: t.color.mediaDanger }),
      label: t.color.mediaInk,
    });
    expect(answerButton(tree, 'Answer without video')).toEqual({
      disc: expect.objectContaining({
        backgroundColor: t.color.paperSheet,
        borderWidth: 1,
        borderColor: t.color.lineStrong,
      }),
      label: t.color.inkStrong,
    });
  });

  it('in dark is charcoal under light status glyphs, and both discs keep their colours', () => {
    const d = themeTokens('dark');
    const { tree, byLabel } = screen('dark');
    expect(
      StyleSheet.flatten(byLabel('Incoming video call from Dana').props.style)
        .backgroundColor,
    ).toBe(d.color.paperGround);
    const bars = tree.root.findAllByType(StatusBar);
    expect(bars[0]!.props.barStyle).toBe('light-content');
    expect(bars[0]!.props.backgroundColor).toBe(d.color.paperGround);
    // The theme's dark forest and red lift for text and would need a
    // charcoal label; the call discs stay the one forest and the one red.
    expect(answerButton(tree, 'Answer with video').disc.backgroundColor).toBe(
      d.color.mediaAccent,
    );
    expect(answerButton(tree, 'Decline').disc.backgroundColor).toBe(
      d.color.mediaDanger,
    );
    expect(d.color.mediaAccent).not.toBe(d.color.pine);
    expect(answerButton(tree, 'Answer without video').label).toBe(
      d.color.inkStrong,
    );
  });

  /**
   * The caller's face (2026-10-05, superseding the earlier white disc in
   * a gray ring): with no photo, the forest disc with white letters, in both
   * appearances — the same face the chat list and the thread draw for them.
   * An unnamed caller letters "?" on it, never id characters.
   */
  it('draws a caller with no photo as the forest face with white letters, in both appearances', () => {
    for (const mode of ['light', 'dark'] as const) {
      const t = themeTokens(mode);
      const { tree } = screen(mode);
      const discs = tree.root
        .findAll(n => typeof n.type === 'string')
        .map(n => StyleSheet.flatten(n.props.style) as Record<string, unknown> | undefined)
        .filter(s => s?.width === 120 && s?.height === 120);
      expect(discs).toHaveLength(1);
      expect(discs[0]!.backgroundColor).toBe(t.color.circle2Fill);
      expect(discs[0]!.borderWidth ? discs[0]!.borderColor : t.color.circle2Fill).toBe(t.color.circle2Fill);
      expect(discs[0]!.borderColor).not.toBe(t.color.lineStrong);
      expect(textColour(tree, 'D')).toBe(t.color.circle2Ink);
    }

    const unnamed = mount(
      <ThemeProvider mode="dark">
        <IncomingCallScreen
          peerId="01HQBBBB00000000000000000A"
          peerName="01HQBBBB00000000000000000A"
          withVideo={false}
          onAccept={jest.fn()}
          onAcceptAudioOnly={jest.fn()}
          onDecline={jest.fn()}
        />
      </ThemeProvider>,
    );
    expect(textColour(unnamed.tree, '?')).toBe(themeTokens('dark').color.circle2Ink);
    expect(
      unnamed.tree.root.findAll(
        n => n.type === Text && [n.props.children].flat().join('') === '0A',
      ),
    ).toHaveLength(0);
  });
});
