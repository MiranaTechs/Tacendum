/**
 * The picture of your ID is the second reading of something already written on
 * the page, so it must never be the reason the page fails. It draws itself
 * lazily, it says so plainly when it cannot, it hands the share sheet a file
 * and nothing else — no caption, because a caption puts the plaintext ID back
 * somewhere that syncs — and it takes that file off the disk when it goes.
 */

import React from 'react';
import { Share, StyleSheet, Text } from 'react-native';
import ReactTestRenderer from 'react-test-renderer';
import { themeTokens } from '../src/theme';
import { TextAction } from '../src/ui/primitives';
import { QrPanel } from '../src/ui/QrPanel';
import { card } from '../src/ui/recipes';
import { PaneWidthProvider } from '../src/windowClass';

const nativeQr = jest.requireMock('tacendum-qr') as {
  encodePng: jest.Mock;
  decodeFile: jest.Mock;
  writeSharePng: jest.Mock;
  clearSharePng: jest.Mock;
  __qr: {
    state: {
      pngB64: string;
      shareUri: string;
      payloads: string[];
      failEncode: string | null;
      failDecode: string | null;
      failWrite: string | null;
    };
    calls: { cleared: number };
    reset: () => void;
  };
};

const ID = '01KYDBSSDJSPC9J0E5N2AWMJ5Y';

let shareSpy: jest.SpyInstance;

beforeEach(() => {
  nativeQr.__qr.reset();
  nativeQr.encodePng.mockClear();
  nativeQr.decodeFile.mockClear();
  nativeQr.writeSharePng.mockClear();
  nativeQr.clearSharePng.mockClear();
  // Share is NOT mocked by @react-native/jest-preset; the real one rejects
  // with "NativeActionSheetManager is not registered on iOS".
  shareSpy = jest
    .spyOn(Share, 'share')
    .mockResolvedValue({ action: 'sharedAction' } as never);
});

afterEach(() => {
  shareSpy.mockRestore();
});

async function render(
  element: React.ReactElement,
): Promise<ReactTestRenderer.ReactTestRenderer> {
  let tree!: ReactTestRenderer.ReactTestRenderer;
  await ReactTestRenderer.act(() => {
    tree = ReactTestRenderer.create(element);
  });
  await ReactTestRenderer.act(async () => {});
  return tree;
}

/**
 * Host nodes only. A testID on a composite (InlineError, TextAction, Image)
 * also appears on the host it renders, so an unfiltered findAll counts the
 * same control twice and every `toBe(1)` below would be meaningless.
 */
function byId(tree: ReactTestRenderer.ReactTestRenderer, id: string) {
  return tree.root.findAll(
    n => n.props.testID === id && typeof n.type === 'string',
  );
}

/**
 * The control itself. A Pressable's host View carries no `onPress` — the
 * handler lives on the composite — so presses go through this and counting
 * goes through byId.
 */
function control(tree: ReactTestRenderer.ReactTestRenderer, id: string) {
  return tree.root.find(
    n => n.props.testID === id && typeof n.props.onPress === 'function',
  );
}

/** Every string rendered anywhere in the tree, flattened. */
function textOf(tree: ReactTestRenderer.ReactTestRenderer): string {
  return tree.root
    .findAll(n => typeof n.type === 'string')
    .flatMap(n => React.Children.toArray(n.props.children))
    .filter((c): c is string => typeof c === 'string')
    .join(' ');
}

describe('QrPanel draws the id', () => {
  test('mounting draws exactly one code and shows it without touching disk', async () => {
    const tree = await render(<QrPanel id={ID} />);

    expect(nativeQr.encodePng).toHaveBeenCalledTimes(1);
    const image = byId(tree, 'self-qr-image');
    expect(image.length).toBe(1);
    // A data: URI, so the plaintext picture of the owner's only reachability
    // address never lands in the filesystem just to be looked at.
    expect(image[0].props.source.uri).toMatch(/^data:image\/png;base64,/);
    expect(nativeQr.writeSharePng).not.toHaveBeenCalled();

    await ReactTestRenderer.act(() => {
      tree.unmount();
    });
  });

  test('the ink is the light tokens, resolved — never a literal in the module', async () => {
    const t = themeTokens('light');
    const tree = await render(<QrPanel id={ID} />);

    const [text, , darkHex, lightHex] = nativeQr.encodePng.mock.calls[0];
    // Asserted against the tokens rather than a literal hex pair so a theme
    // edit moves the QR with it instead of silently passing.
    //
    // Re-cut 2026-09-05: this pinned a theme-DERIVED pair, read from whatever
    // palette the render happened to be under — and jest renders under light,
    // so the assertion was green while the dark palette handed the encoder a
    // contrast-inverted code no scanner could read. The pair is now fixed at
    // the light palette in both modes (QrPanel.tsx's QR_DARK_HEX), so this
    // names the mode explicitly and QrPanel.dark.test.tsx holds the other half.
    expect(darkHex).toBe(t.color.inkStrong);
    // The paper is the white page ground, not the panel's tinted Surface.
    expect(lightHex).toBe(t.color.paperGround);
    // And the payload is still the bare id, all the way down to the native call.
    expect(text).toBe(ID);

    await ReactTestRenderer.act(() => {
      tree.unmount();
    });
  });

  test('a code that will not draw says so, and never renders half a picture', async () => {
    nativeQr.__qr.state.failEncode = 'qr_encode_failed';
    const tree = await render(<QrPanel id={ID} />);

    expect(byId(tree, 'self-qr-image').length).toBe(0);
    expect(byId(tree, 'self-qr-error').length).toBe(1);
    // The written ID still works.
    expect(textOf(tree)).toContain('You can still use the written ID.');

    await ReactTestRenderer.act(() => {
      tree.unmount();
    });
  });

  test('the picture is not labelled with the ID that is spelled out above it', async () => {
    const tree = await render(<QrPanel id={ID} />);

    const label: string = byId(tree, 'self-qr-image')[0].props
      .accessibilityLabel;
    // VoiceOver reads the spelled 26 characters one swipe above. Repeating
    // them on the image reads the whole ULID twice in a row.
    expect(label).not.toContain(ID);
    expect(label).not.toMatch(/\d/);

    await ReactTestRenderer.act(() => {
      tree.unmount();
    });
  });
});

describe('QrPanel hands the picture over', () => {
  test('share writes the file and passes a url with no caption beside it', async () => {
    const tree = await render(<QrPanel id={ID} />);

    await ReactTestRenderer.act(async () => {
      control(tree, 'share-self-qr').props.onPress();
    });

    expect(nativeQr.writeSharePng).toHaveBeenCalledTimes(1);
    expect(nativeQr.writeSharePng.mock.calls[0][0]).toBe(
      nativeQr.__qr.state.pngB64,
    );
    // `url` and nothing else: a `message` alongside it makes iOS rank Safari
    // above Messages, and the caption would carry the plaintext ID.
    expect(Object.keys(shareSpy.mock.calls[0][0])).toEqual(['url']);
    expect(shareSpy.mock.calls[0][0].url).toBe(nativeQr.__qr.state.shareUri);

    await ReactTestRenderer.act(() => {
      tree.unmount();
    });
  });

  test('share is inert until there is something to share', async () => {
    nativeQr.__qr.state.failEncode = 'qr_encode_failed';
    const tree = await render(<QrPanel id={ID} />);

    // The host View is what carries the state VoiceOver reads.
    expect(byId(tree, 'share-self-qr')[0].props.accessibilityState.disabled).toBe(
      true,
    );
    // And the handler itself refuses, so the disabled prop is not the only
    // thing standing between a failed draw and a share of nothing.
    await ReactTestRenderer.act(async () => {
      control(tree, 'share-self-qr').props.onPress();
    });
    expect(nativeQr.writeSharePng).not.toHaveBeenCalled();

    await ReactTestRenderer.act(() => {
      tree.unmount();
    });
  });

  test('dismissing the share sheet is not a failure and says nothing', async () => {
    const tree = await render(<QrPanel id={ID} />);
    shareSpy.mockRejectedValueOnce(new Error('User did not share'));

    await ReactTestRenderer.act(async () => {
      control(tree, 'share-self-qr').props.onPress();
    });

    expect(byId(tree, 'self-qr-error').length).toBe(0);
    expect(byId(tree, 'self-qr-image').length).toBe(1);

    await ReactTestRenderer.act(() => {
      tree.unmount();
    });
  });

  test('a file that cannot be written says so instead of a silent dead button', async () => {
    const tree = await render(<QrPanel id={ID} />);
    nativeQr.__qr.state.failWrite = 'qr_write_failed';

    await ReactTestRenderer.act(async () => {
      control(tree, 'share-self-qr').props.onPress();
    });

    expect(byId(tree, 'self-qr-share-error').length).toBe(1);
    expect(textOf(tree)).toContain('couldn’t prepare the picture to send');

    await ReactTestRenderer.act(() => {
      tree.unmount();
    });
  });

  test('a file that cannot be written never takes the picture off the screen', async () => {
    const tree = await render(<QrPanel id={ID} />);
    nativeQr.__qr.state.failWrite = 'qr_write_failed';

    await ReactTestRenderer.act(async () => {
      control(tree, 'share-self-qr').props.onPress();
    });

    // The whole point of the panel is a code somebody can scan. A share file
    // that would not write says nothing about the code already drawn, and
    // replacing it means showing a friend an error box instead of a QR.
    expect(byId(tree, 'self-qr-image').length).toBe(1);
    // The draw slot is untouched — that one is only ever for "there is no
    // picture at all".
    expect(byId(tree, 'self-qr-error').length).toBe(0);
    // And the button is still live, so the failure is recoverable in place.
    expect(
      byId(tree, 'share-self-qr')[0].props.accessibilityState.disabled,
    ).toBe(false);

    await ReactTestRenderer.act(() => {
      tree.unmount();
    });
  });

  test('a share that works after one that did not clears what the last one said', async () => {
    const tree = await render(<QrPanel id={ID} />);
    nativeQr.__qr.state.failWrite = 'qr_write_failed';
    await ReactTestRenderer.act(async () => {
      control(tree, 'share-self-qr').props.onPress();
    });
    expect(byId(tree, 'self-qr-share-error').length).toBe(1);

    nativeQr.__qr.state.failWrite = null;
    await ReactTestRenderer.act(async () => {
      control(tree, 'share-self-qr').props.onPress();
    });

    // Nothing else in the panel ever re-runs — the encode effect keys on
    // [id, darkHex, lightHex], none of which move — so if the retry does not
    // clear this, collapsing the panel is the only way back.
    expect(byId(tree, 'self-qr-share-error').length).toBe(0);
    expect(byId(tree, 'self-qr-image').length).toBe(1);
    expect(shareSpy).toHaveBeenCalledTimes(1);

    await ReactTestRenderer.act(() => {
      tree.unmount();
    });
  });

  test('closing the panel takes the shared file off the disk', async () => {
    const tree = await render(<QrPanel id={ID} />);
    await ReactTestRenderer.act(async () => {
      control(tree, 'share-self-qr').props.onPress();
    });
    expect(nativeQr.__qr.calls.cleared).toBe(0);

    await ReactTestRenderer.act(() => {
      tree.unmount();
    });

    // Unmount, not "when Share.share resolves": AirDrop keeps reading the file
    // after the sheet dismisses.
    expect(nativeQr.__qr.calls.cleared).toBe(1);
  });
});

describe('QrPanel, display only', () => {
  test('draws the code and offers no picture to send', async () => {
    const tree = await render(<QrPanel id={ID} shareable={false} />);

    expect(byId(tree, 'self-qr-image').length).toBe(1);
    expect(byId(tree, 'share-self-qr').length).toBe(0);
    expect(textOf(tree)).not.toContain('Share as a picture');
    // The line about a sent picture belongs with the action, so it goes too.
    expect(byId(tree, 'self-qr-share-stays').length).toBe(0);
    // What this is still explains the code on screen.
    expect(byId(tree, 'self-qr-explain').length).toBe(1);

    await ReactTestRenderer.act(() => {
      tree.unmount();
    });
  });

  test('opening and closing it writes no file and asks for no clean-up', async () => {
    const tree = await render(<QrPanel id={ID} shareable={false} />);
    await ReactTestRenderer.act(() => {
      tree.unmount();
    });

    expect(nativeQr.encodePng).toHaveBeenCalledTimes(1);
    expect(nativeQr.writeSharePng).not.toHaveBeenCalled();
    expect(nativeQr.clearSharePng).not.toHaveBeenCalled();
    expect(nativeQr.__qr.calls.cleared).toBe(0);
  });
});

describe('QrPanel, where sharing a picture remains', () => {
  test('one line under the action says a sent picture stays where it went', async () => {
    const tree = await render(<QrPanel id={ID} />);
    const line = byId(tree, 'self-qr-share-stays');
    expect(line.length).toBe(1);
    expect(textOf(tree)).toContain('A picture you send stays wherever you send it.');
    // Under the action, not above it.
    const order = tree.root
      .findAll(
        n =>
          typeof n.type === 'string' &&
          (n.props.testID === 'share-self-qr' || n.props.testID === 'self-qr-share-stays'),
      )
      .map(n => String(n.props.testID));
    expect(order).toEqual(['share-self-qr', 'self-qr-share-stays']);

    await ReactTestRenderer.act(() => {
      tree.unmount();
    });
  });
});

describe('QrPanel, drawn', () => {
  /** The flattened style of a host Text whose words are exactly `words`. */
  function textStyle(
    tree: ReactTestRenderer.ReactTestRenderer,
    words: string,
  ): Record<string, unknown> {
    const node = tree.root.find(
      n => n.type === Text && n.props.children === words,
    );
    return StyleSheet.flatten(node.props.style) as Record<string, unknown>;
  }

  test('the lines under the code are small print in the muted ink, and the actions are the shared text actions', async () => {
    const t = themeTokens('light');
    const tree = await render(<QrPanel id={ID} />);

    for (const words of [
      'This QR code holds your Tacendum ID and nothing else.',
      'A picture you send stays wherever you send it.',
    ]) {
      const style = textStyle(tree, words);
      expect(style.fontSize).toBe(t.type.compactBody.fontSize);
      expect(style.lineHeight).toBe(t.type.compactBody.lineHeight);
      expect(style.color).toBe(t.color.inkMuted);
    }

    const actions = tree.root.findAllByType(TextAction).map(n => n.props.label);
    expect(actions).toEqual(['Share as a picture', 'What this is']);

    // The explanation opens in the same small print.
    await ReactTestRenderer.act(async () => {
      control(tree, 'self-qr-explain').props.onPress();
    });
    const line = textStyle(tree, 'There’s no name, phone number or link in this code.');
    expect(line.fontSize).toBe(t.type.compactBody.fontSize);
    expect(line.color).toBe(t.color.inkMuted);
    expect(line.marginTop).toBe(t.space.s4);

    await ReactTestRenderer.act(() => {
      tree.unmount();
    });
  });

  test('the square fills what the pane leaves inside two gutters and the card’s own padding, up to its full size', async () => {
    const t = themeTokens('light');
    const inside = (pane: number) =>
      pane - 2 * t.layout.gutter - 2 * Number(card(t).padding);

    for (const pane of [200, 230, 400]) {
      const tree = await render(
        <PaneWidthProvider width={pane}>
          <QrPanel id={ID} />
        </PaneWidthProvider>,
      );
      const image = byId(tree, 'self-qr-image')[0]!;
      const style = StyleSheet.flatten(image.props.style) as {
        width: number;
        height: number;
      };
      const expected = Math.min(176, Math.max(120, inside(pane)));
      expect(style.width).toBe(expected);
      expect(style.height).toBe(expected);
      await ReactTestRenderer.act(() => {
        tree.unmount();
      });
    }
  });
});
