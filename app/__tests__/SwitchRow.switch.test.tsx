/**
 * The switch a switch row draws looks as each platform draws its own,
 * tinted with the accent, in both modes and both colour themes:
 *
 *  - on, the track is pine;
 *  - the knob is light in every state (mediaInk), so on Android it does not
 *    take the accent the native styles give it;
 *  - off, the track is quiet, lighter than the on track in light and darker
 *    in dark, over the cell it stands in: iOS's own pale fill (paperInset,
 *    the track and the ground behind it), Android's own line at about a
 *    third of the ink (lineStrong).
 */
import React from 'react';
import { Platform, Switch } from 'react-native';
import ReactTestRenderer from 'react-test-renderer';
import { ThemeProvider, themeTokens, type Look } from '../src/theme';
import { SwitchRow } from '../src/ui/ChoiceRow';

const THEMES = [
  ['blue', 'light'],
  ['blue', 'dark'],
  ['green', 'light'],
  ['green', 'dark'],
] as const;

/** One sRGB channel, linearised. */
function channel(byte: number): number {
  const s = byte / 255;
  return s <= 0.04045 ? s / 12.92 : ((s + 0.055) / 1.055) ** 2.4;
}

/** WCAG relative luminance of an opaque #rrggbb; anything else throws. */
function luminance(hex: string): number {
  if (!/^#[0-9a-f]{6}$/i.test(hex)) {
    throw new Error(`not an opaque hex colour: ${hex}`);
  }
  return (
    0.2126 * channel(parseInt(hex.slice(1, 3), 16)) +
    0.7152 * channel(parseInt(hex.slice(3, 5), 16)) +
    0.0722 * channel(parseInt(hex.slice(5, 7), 16))
  );
}

/** `colour` (#rrggbb or rgba(r,g,b,a)) laid over the opaque `ground`. */
function over(colour: string, ground: string): string {
  const m = /^rgba\((\d+),(\d+),(\d+),([0-9.]+)\)$/.exec(colour);
  if (!m) return colour;
  const a = Number(m[4]);
  const mix = (i: number) =>
    Math.round(Number(m[i]) * a + parseInt(ground.slice(2 * i - 1, 2 * i + 1), 16) * (1 - a))
      .toString(16)
      .padStart(2, '0');
  return `#${mix(1)}${mix(2)}${mix(3)}`.toUpperCase();
}

/** WCAG contrast ratio, 1:1 to 21:1. */
function contrast(a: string, b: string): number {
  const [hi, lo] = [luminance(a), luminance(b)].sort((x, y) => y - x) as [number, number];
  return (hi + 0.05) / (lo + 0.05);
}

test('the helpers can fail', () => {
  expect(over('rgba(0,0,0,0.5)', '#FFFFFF')).toBe('#808080');
  expect(contrast('#777777', '#808080')).toBeLessThan(1.2);
  expect(() => luminance('rgba(0,0,0,0.5)')).toThrow();
});

function drawnSwitch(mode: 'light' | 'dark', look: Look, value: boolean) {
  let tree!: ReactTestRenderer.ReactTestRenderer;
  ReactTestRenderer.act(() => {
    tree = ReactTestRenderer.create(
      <ThemeProvider mode={mode} look={look}>
        <SwitchRow label="Read receipts" value={value} onChange={() => {}} testIDPrefix="s" />
      </ThemeProvider>,
    );
  });
  const props = tree.root.findByType(Switch).props;
  ReactTestRenderer.act(() => tree.unmount());
  return props;
}

describe.each(THEMES)('the %s theme in %s', (look, mode) => {
  const t = themeTokens(mode, look);

  /** The rule both platforms keep, read off the drawn switch. */
  function expectQuietOffTrackAndLightKnob(props: Record<string, any>) {
    const knob = props.thumbColor as string;
    expect(luminance(knob)).toBeGreaterThan(0.8);
    expect(knob).not.toBe(t.color.pine);
    // The off track stands in a cell of the grouped list.
    const off = over(props.trackColor.false as string, t.color.paperLayer);
    const on = props.trackColor.true as string;
    if (mode === 'light') {
      expect(luminance(off)).toBeGreaterThan(luminance(on));
    } else {
      expect(luminance(off)).toBeLessThan(luminance(on));
    }
    // Clearly apart from the on track.
    expect(contrast(off, on)).toBeGreaterThanOrEqual(1.5);
  }

  test('on iOS: pine when on, the pale paperInset fill when off, the knob mediaInk', () => {
    for (const value of [true, false]) {
      const props = drawnSwitch(mode, look, value);
      expect(props.trackColor).toEqual({ false: t.color.paperInset, true: t.color.pine });
      expect(props.ios_backgroundColor).toBe(t.color.paperInset);
      expect(props.thumbColor).toBe(t.color.mediaInk);
      expectQuietOffTrackAndLightKnob(props);
    }
  });

  describe('on Android', () => {
    let os: jest.ReplaceProperty<typeof Platform.OS>;
    beforeEach(() => {
      os = jest.replaceProperty(Platform, 'OS', 'android');
    });
    afterEach(() => os.restore());

    test('pine when on, lineStrong when off, the knob mediaInk and clearly on its off track', () => {
      for (const value of [true, false]) {
        const props = drawnSwitch(mode, look, value);
        expect(props.trackColor).toEqual({ false: t.color.lineStrong, true: t.color.pine });
        expect(props.thumbColor).toBe(t.color.mediaInk);
        expectQuietOffTrackAndLightKnob(props);
        // Android's knob stands over a narrower track: it must show on it.
        const off = over(props.trackColor.false as string, t.color.paperLayer);
        expect(contrast(props.thumbColor as string, off)).toBeGreaterThanOrEqual(1.5);
      }
    });
  });
});
