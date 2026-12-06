/**
 * The scan side of the linking ceremony, on glass:
 *
 *  - every way the scan can fail is said in its own words. A
 *    camera that would not open, a photo library the app may not read, a
 *    photo too large or carrying two codes, and a network that never
 *    answered all used to render as "the link may have expired, or the slot
 *    may be taken" — a sentence about a server refusal the server never
 *    made. The class is the contract, never the thrown text.
 *  - the waiting phase shows the offer's own clock, says what a
 *    mismatch on the other screen means, and offers a way to stop waiting.
 *    Stopping keeps the pending row: the server has no withdrawal route and
 *    that row is this device's only path to a late acceptance.
 *
 * The readers and the ceremony are spied at their seams; the screen's job —
 * which sentence, which phase — is what is asserted. */
import React from 'react';
import { ScrollView, StyleSheet, Text, View } from 'react-native';
import ReactTestRenderer from 'react-test-renderer';
import { ApiRequestError, ApiTimeoutError } from '../src/api';
import type { ProfileRow } from '../src/db';
import { AcceptorCeremony, LINKING_COPY, OffererCeremony } from '../src/linking';
import * as media from '../src/media';
import * as qr from '../src/qr';
import { shortId } from '../src/person';
import { ThemeProvider, themeTokens } from '../src/theme';
import { OutlineButton, PrimaryButton, TextAction } from '../src/ui/primitives';
import { card } from '../src/ui/recipes';
import { LinkConfirmScreen } from '../src/screens/LinkConfirmScreen';
import { LinkDeviceScreen } from '../src/screens/LinkDeviceScreen';

jest.mock('react-native-image-picker', () => ({
  launchImageLibrary: jest.fn(),
  launchCamera: jest.fn(),
}));
jest.mock('tacendum-attach', () => ({
  releasePickedPhoto: jest.fn(async () => undefined),
}));
const { launchImageLibrary } = jest.requireMock('react-native-image-picker') as {
  launchImageLibrary: jest.Mock;
};
const { decodeFile } = jest.requireMock('tacendum-qr') as { decodeFile: jest.Mock };
const { releasePickedPhoto } = jest.requireMock('tacendum-attach') as { releasePickedPhoto: jest.Mock };

const SELF = '01HQAAAA00000000000000000A';
const OTHER = '01HQBBBB00000000000000000B';
const NOW_MS = 1_756_000_000_000;
const EXPIRES = Math.floor(NOW_MS / 1000) + 600;
const CODE = '111112222233333444445555566666777778888899999000001111122222';
const PROFILE: ProfileRow = {
  userId: SELF,
  registrationId: 7,
  displayName: 'Nat',
  about: '',
  avatarB64: '',
  profileVersion: 1,
};

function fakeCeremony(over: Record<string, unknown> = {}): OffererCeremony {
  return {
    phase: 'code',
    code: CODE,
    acceptorId: OTHER,
    expiresAt: EXPIRES,
    confirm: jest.fn().mockResolvedValue(undefined),
    checkLinked: jest.fn().mockResolvedValue(false),
    cancel: jest.fn(),
    ...over,
  } as unknown as OffererCeremony;
}

async function render(mode: 'light' | 'dark' = 'light'): Promise<ReactTestRenderer.ReactTestRenderer> {
  let tree!: ReactTestRenderer.ReactTestRenderer;
  await ReactTestRenderer.act(async () => {
    tree = ReactTestRenderer.create(
      <ThemeProvider mode={mode}>
        <LinkDeviceScreen profile={PROFILE} onBack={() => {}} onDone={() => {}} />
      </ThemeProvider>,
    );
  });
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

/** The InlineError's sentence under `testID`, or null when none renders. */
function errorAt(
  tree: ReactTestRenderer.ReactTestRenderer,
  testID: string,
): string | null {
  const found = tree.root.findAllByProps({ testID });
  return found.length === 0 ? null : (found[0].props.message as string);
}

function textAt(tree: ReactTestRenderer.ReactTestRenderer, testID: string): string {
  const children = tree.root.findByProps({ testID }).props.children as unknown;
  return Array.isArray(children) ? children.join('') : String(children);
}

afterEach(() => {
  jest.restoreAllMocks();
  jest.useRealTimers();
});

describe('the scan side says what actually failed', () => {
  it.each(['decoded', 'unreadable'] as const)('releases a %s linking photo only after the decoder finishes', async outcome => {
    const uri = 'file:///tmp/28A291E9-D910-4E51-A400-138E9D51A22C.jpg';
    launchImageLibrary.mockResolvedValueOnce({ assets: [{ uri, width: 100, height: 100 }] });
    releasePickedPhoto.mockClear();
    let finish!: () => void;
    decodeFile.mockReturnValueOnce(new Promise((resolve, reject) => {
      finish = () => outcome === 'decoded' ? resolve([OTHER]) : reject(new Error('unreadable'));
    }));
    const begin = jest.spyOn(OffererCeremony, 'begin').mockResolvedValue(fakeCeremony());
    const tree = await render();
    try {
      await press(tree, 'link-scan-photo');
      expect(decodeFile).toHaveBeenCalledWith(uri);
      expect(releasePickedPhoto).not.toHaveBeenCalled();
      expect(begin).not.toHaveBeenCalled();

      await expect(media.pickImage('library', media.MESSAGE_PHOTO)).rejects.toBeInstanceOf(media.PickCancelled);
      await ReactTestRenderer.act(async () => finish());
      expect(releasePickedPhoto).toHaveBeenCalledWith(uri);
      if (outcome === 'decoded') expect(begin).toHaveBeenCalledWith(OTHER);
      else expect(begin).not.toHaveBeenCalled();
    } finally {
      await ReactTestRenderer.act(async () => { finish(); tree.unmount(); });
    }
  });

  it('a release refusal does not discard a decoded linking ID', async () => {
    const warn = jest.spyOn(console, 'warn').mockImplementation(() => undefined);
    releasePickedPhoto.mockRejectedValueOnce(Object.assign(new Error(), { code: 'release_failed' }));
    launchImageLibrary.mockResolvedValueOnce({ assets: [{ uri: 'file:///tmp/code.jpg', width: 100, height: 100 }] });
    decodeFile.mockResolvedValueOnce([OTHER]);
    const begin = jest.spyOn(OffererCeremony, 'begin').mockResolvedValue(fakeCeremony());
    const tree = await render();
    try {
      await press(tree, 'link-scan-photo');
      expect(begin).toHaveBeenCalledWith(OTHER);
      expect(warn).toHaveBeenCalledWith('[attachments] picker copy release was not confirmed');
    } finally {
      warn.mockRestore();
      await ReactTestRenderer.act(() => tree.unmount());
    }
  });

  it('a camera that would not open', async () => {
    jest.spyOn(qr, 'readIdFromCamera').mockRejectedValue(new qr.QrImageUnreadable('camera'));
    const tree = await render();
    await press(tree, 'link-scan-camera');
    expect(errorAt(tree, 'link-scan-error')).toBe(LINKING_COPY.cameraFailed);
  });

  it('a cancelled camera scan is not an error', async () => {
    jest.spyOn(qr, 'readIdFromCamera').mockRejectedValue(new qr.QrNoCode());
    const tree = await render();
    await press(tree, 'link-scan-camera');
    expect(errorAt(tree, 'link-scan-error')).toBeNull();
    expect(tree.root.findAllByProps({ testID: 'link-scan-camera' }).length).toBeGreaterThan(0);
  });

  it('a photo library the app may not read', async () => {
    jest.spyOn(media, 'pickImageFile').mockRejectedValue(new media.PickDenied('library'));
    const tree = await render();
    await press(tree, 'link-scan-photo');
    expect(errorAt(tree, 'link-scan-error')).toBe(LINKING_COPY.photosDenied);
  });

  it('a photo too large to read', async () => {
    jest.spyOn(media, 'pickImageFile').mockRejectedValue(new media.PickTooLarge());
    const tree = await render();
    await press(tree, 'link-scan-photo');
    expect(errorAt(tree, 'link-scan-error')).toBe(LINKING_COPY.photoTooBig);
  });

  it('a photo carrying more than one code', async () => {
    jest.spyOn(media, 'pickImageFile').mockResolvedValue({ uri: 'file:///code.jpg' } as never);
    jest.spyOn(qr, 'readIdFromImage').mockRejectedValue(new qr.QrAmbiguous(2));
    const tree = await render();
    await press(tree, 'link-scan-photo');
    expect(errorAt(tree, 'link-scan-error')).toBe(LINKING_COPY.qrMultiple);
  });

  it('a photo that would not decode', async () => {
    jest.spyOn(media, 'pickImageFile').mockResolvedValue({ uri: 'file:///code.jpg' } as never);
    jest.spyOn(qr, 'readIdFromImage').mockRejectedValue(new qr.QrImageUnreadable('decode'));
    const tree = await render();
    await press(tree, 'link-scan-photo');
    expect(errorAt(tree, 'link-scan-error')).toBe(LINKING_COPY.photoUnreadable);
  });

  it('a photo with no code in it', async () => {
    jest.spyOn(media, 'pickImageFile').mockResolvedValue({ uri: 'file:///code.jpg' } as never);
    jest.spyOn(qr, 'readIdFromImage').mockRejectedValue(new qr.QrNoCode());
    const tree = await render();
    await press(tree, 'link-scan-photo');
    expect(errorAt(tree, 'link-scan-error')).toBe(LINKING_COPY.photoNoCode);
  });

  it('a network that never answered the key fetch', async () => {
    jest.spyOn(qr, 'readIdFromCamera').mockResolvedValue(OTHER);
    jest
      .spyOn(OffererCeremony, 'begin')
      .mockRejectedValue(new TypeError('Network request failed'));
    const tree = await render();
    await press(tree, 'link-scan-camera');
    expect(errorAt(tree, 'link-scan-error')).toBe(LINKING_COPY.transportFailed);
  });

  it("the server's refusal of the key fetch stays the collapsed refusal", async () => {
    jest.spyOn(qr, 'readIdFromCamera').mockResolvedValue(OTHER);
    jest
      .spyOn(OffererCeremony, 'begin')
      .mockRejectedValue(new ApiRequestError('not found', 404));
    const tree = await render();
    await press(tree, 'link-scan-camera');
    expect(errorAt(tree, 'link-scan-error')).toBe(LINKING_COPY.refused);
  });

  it('a confirm the network never carried', async () => {
    jest.spyOn(qr, 'readIdFromCamera').mockResolvedValue(OTHER);
    jest.spyOn(OffererCeremony, 'begin').mockResolvedValue(
      fakeCeremony({ confirm: jest.fn().mockRejectedValue(new ApiTimeoutError(10_000)) }),
    );
    const tree = await render();
    await press(tree, 'link-scan-camera');
    await press(tree, 'link-confirm-code');
    expect(errorAt(tree, 'link-failed')).toBe(LINKING_COPY.transportFailed);
  });

  it('a confirm the server refused', async () => {
    jest.spyOn(qr, 'readIdFromCamera').mockResolvedValue(OTHER);
    jest.spyOn(OffererCeremony, 'begin').mockResolvedValue(
      fakeCeremony({
        confirm: jest.fn().mockRejectedValue(new ApiRequestError('conflict', 409, 'slot_taken')),
      }),
    );
    const tree = await render();
    await press(tree, 'link-scan-camera');
    await press(tree, 'link-confirm-code');
    expect(errorAt(tree, 'link-failed')).toBe(LINKING_COPY.refused);
    // The way back names the real order (the proof pass, 2026-10-08): the
    // ceremony starts HERE, by scanning the new device's code.
    expect(LINKING_COPY.refused).toContain('New chat › Show my QR code');
    expect(LINKING_COPY.refused).not.toContain('start again from the new device');
    expect(LINKING_COPY.expired).toContain('New chat › Show my QR code');
  });

  it('the link-offer budget’s 429 is its own sentence, never "expired or taken" (the proof pass, 2026-10-08)', async () => {
    jest.spyOn(qr, 'readIdFromCamera').mockResolvedValue(OTHER);
    jest.spyOn(OffererCeremony, 'begin').mockResolvedValue(
      fakeCeremony({
        confirm: jest.fn().mockRejectedValue(new ApiRequestError('rate limited', 429, 'rate_limited')),
      }),
    );
    const tree = await render();
    await press(tree, 'link-scan-camera');
    await press(tree, 'link-confirm-code');
    expect(errorAt(tree, 'link-failed')).toBe(LINKING_COPY.rateLimited);
    expect(LINKING_COPY.rateLimited).toMatch(/too many link attempts/i);
    expect(LINKING_COPY.rateLimited).not.toContain('expired');
  });
});

it('the offerer sees each numbered step on its own line and a code they can compare', async () => {
  jest.spyOn(qr, 'readIdFromCamera').mockResolvedValue(OTHER);
  jest.spyOn(OffererCeremony, 'begin').mockResolvedValue(fakeCeremony());
  const tree = await render();
  const t = themeTokens();
  const checkSteps = (copy: string) => {
    const steps = copy.split('\n');
    const lines = tree.root.findAllByType(Text)
      .filter(node => steps.includes(node.props.children));
    expect(lines.map(node => node.props.children)).toEqual(steps);
    for (const line of lines) expect(StyleSheet.flatten(line.props.style)).toMatchObject(t.type.body);
  };
  expect(StyleSheet.flatten(tree.root.findAllByType(View)[0].props.style))
    .toMatchObject({ backgroundColor: t.color.paperGround });
  expect(StyleSheet.flatten(tree.root.findByType(ScrollView).props.contentContainerStyle))
    .toMatchObject({ paddingHorizontal: t.layout.gutter, gap: t.space.s6 });
  checkSteps(LINKING_COPY.scanIntro);
  expect(tree.root.findAllByType(PrimaryButton).map(node => node.props.testID)).toEqual(['link-scan-camera']);
  expect(tree.root.findAllByType(OutlineButton).map(node => node.props.testID)).toEqual(['link-scan-photo']);
  await press(tree, 'link-scan-camera');
  checkSteps(LINKING_COPY.codeInstruction);
  expect(tree.root.findAllByType(PrimaryButton).map(node => node.props.testID)).toEqual(['link-confirm-code']);
  const code = tree.root.findByProps({ testID: 'link-code' });
  expect(StyleSheet.flatten(code.props.style)).toMatchObject(card(t));
  expect(code.findAllByType(Text).length).toBeGreaterThan(0);
  for (const group of code.findAllByType(Text)) {
    expect(StyleSheet.flatten(group.props.style)).toMatchObject(t.type.verificationCode);
    expect(group.props).toMatchObject({ numberOfLines: 1, adjustsFontSizeToFit: true, minimumFontScale: 0.7 });
  }
  const label = tree.root.findAllByType(Text).find(node => node.props.children === 'Verification code')!;
  expect(StyleSheet.flatten(label.props.style)).toMatchObject({ ...t.type.secondary, color: t.color.inkMuted });
  expect(label.props.accessibilityRole).toBeUndefined();
  await press(tree, 'link-confirm-code');
  checkSteps(LINKING_COPY.waiting);
  const timer = tree.root.findAllByType(Text).find(node => node.props.testID === 'link-expires')!;
  expect(StyleSheet.flatten(timer.props.style)).toMatchObject(t.type.rowMeta);
  await ReactTestRenderer.act(async () => tree.unmount());
});

it('the joining device shows the offerer, steps and comparison card in dark mode', async () => {
  jest.spyOn(AcceptorCeremony, 'open').mockResolvedValue({
    code: CODE, offer: { offererUserId: OTHER, acceptorClass: 'tablet' },
  } as unknown as AcceptorCeremony);
  const t = themeTokens('dark');
  let tree!: ReactTestRenderer.ReactTestRenderer;
  await ReactTestRenderer.act(async () => {
    tree = ReactTestRenderer.create(
      <ThemeProvider mode="dark">
        <LinkConfirmScreen profile={PROFILE} onClose={jest.fn()} />
      </ThemeProvider>,
    );
  });
  expect(StyleSheet.flatten(tree.root.findAllByType(View)[0].props.style))
    .toMatchObject({ backgroundColor: t.color.paperGround });
  expect(StyleSheet.flatten(tree.root.findByType(ScrollView).props.contentContainerStyle))
    .toMatchObject({ paddingHorizontal: t.layout.gutter, gap: t.space.s6 });
  const label = tree.root.findAllByType(Text).find(node => node.props.children === 'Verification code')!;
  expect(StyleSheet.flatten(label.props.style)).toMatchObject({ ...t.type.secondary, color: t.color.inkMuted });
  expect(label.props.accessibilityRole).toBeUndefined();
  const code = tree.root.findByProps({ testID: 'link-confirm-code-groups' });
  expect(StyleSheet.flatten(code.props.style)).toMatchObject(card(t));
  expect(code.findAllByType(Text).length).toBeGreaterThan(0);
  for (const group of code.findAllByType(Text)) {
    expect(StyleSheet.flatten(group.props.style)).toMatchObject({ ...t.type.verificationCode, color: t.color.inkStrong });
    expect(group.props).toMatchObject({ numberOfLines: 1, adjustsFontSizeToFit: true, minimumFontScale: 0.7 });
  }
  const tail = tree.root.findAllByType(Text).find(node => node.props.testID === 'link-confirm-offerer-id')!;
  expect(tail.props.children).toBe(shortId(OTHER));
  expect(StyleSheet.flatten(tail.props.style)).toMatchObject(t.type.utilityData);
  expect(StyleSheet.flatten(tail.parent!.props.style)).toMatchObject(t.type.body);
  const [, ...steps] = LINKING_COPY.codeInstructionNew(shortId(OTHER)).split('\n');
  const lines = tree.root.findAllByType(Text).filter(node => steps.includes(node.props.children));
  expect(lines.map(node => node.props.children)).toEqual(steps);
  for (const line of lines) expect(StyleSheet.flatten(line.props.style)).toMatchObject(t.type.body);
  expect(tree.root.findAllByType(PrimaryButton).map(node => node.props.testID)).toEqual(['link-accept']);
  expect(tree.root.findAllByType(TextAction).map(node => node.props.testID)).toEqual(['link-decline']);
  await ReactTestRenderer.act(async () => tree.unmount());
});

it.each([true, false])('both devices display their comparison codes (match: %s)', async match => {
  const otherCode = match ? CODE : CODE.replace('11111', '98765');
  const accept = jest.fn(async () => undefined);
  const decline = jest.fn(async () => undefined);
  const onClose = jest.fn();
  let sent = false;
  const offerer = fakeCeremony({
    confirm: jest.fn(async () => { sent = true; }),
  });
  jest.spyOn(qr, 'readIdFromCamera').mockResolvedValue(OTHER);
  jest.spyOn(OffererCeremony, 'begin').mockResolvedValue(offerer);
  jest.spyOn(AcceptorCeremony, 'open').mockImplementation(async () =>
    sent ? ({
      code: otherCode, offer: { offererUserId: SELF, acceptorClass: 'tablet' },
      accept, decline,
    } as unknown as AcceptorCeremony) : null,
  );
  const offering = await render();
  await press(offering, 'link-scan-camera');
  expect(offering.root.findByProps({ testID: 'link-confirm-code' }).props.label).toBe('Send link request');
  expect(sent).toBe(false);
  await press(offering, 'link-confirm-code');

  let joining!: ReactTestRenderer.ReactTestRenderer;
  await ReactTestRenderer.act(async () => {
    joining = ReactTestRenderer.create(
      <LinkConfirmScreen profile={{ ...PROFILE, userId: OTHER }} onClose={onClose} />,
    );
  });
  const codeOn = (tree: ReactTestRenderer.ReactTestRenderer, testID: string) =>
    tree.root.findByProps({ testID }).findAll(node =>
      typeof node.type === 'string' && node.props.selectable,
    ).map(node => node.props.children).join('');
  expect(codeOn(offering, 'link-code')).toBe(CODE);
  expect(codeOn(joining, 'link-confirm-code-groups')).toBe(otherCode);
  expect(JSON.stringify(offering.toJSON())).toContain('Chats or Calls');
  expect(accept).not.toHaveBeenCalled();

  await press(joining, match ? 'link-accept' : 'link-decline');
  expect(accept).toHaveBeenCalledTimes(match ? 1 : 0);
  expect(decline).toHaveBeenCalledTimes(match ? 0 : 1);
  expect(onClose).toHaveBeenCalledTimes(match ? 0 : 1);
  expect(joining.root.findAllByProps({ testID: 'link-confirm-done' }).length > 0).toBe(match);
  expect(offering.root.findAllByProps({ testID: 'link-done' })).toHaveLength(0);
  await ReactTestRenderer.act(async () => { joining.unmount(); offering.unmount(); });
});

describe('the waiting phase', () => {
  it("counts down from the offer's own expiry, states the mismatch outcome, and stops on request", async () => {
    jest.useFakeTimers({ now: NOW_MS });
    const ceremony = fakeCeremony();
    jest.spyOn(qr, 'readIdFromCamera').mockResolvedValue(OTHER);
    jest.spyOn(OffererCeremony, 'begin').mockResolvedValue(ceremony);
    const tree = await render();
    await press(tree, 'link-scan-camera');
    await press(tree, 'link-confirm-code');

    expect(textAt(tree, 'link-expires')).toBe(LINKING_COPY.expiresIn('10:00'));
    expect(JSON.stringify(tree.toJSON())).toContain(LINKING_COPY.mismatchHint);

    // Five seconds of real time (fake timers move the wall clock with them):
    // the clock is live, and no probe has fired yet (the first is at 15 s).
    await ReactTestRenderer.act(async () => {
      jest.advanceTimersByTime(5_000);
    });
    expect(textAt(tree, 'link-expires')).toBe(LINKING_COPY.expiresIn('9:55'));
    expect(ceremony.checkLinked).not.toHaveBeenCalled();

    await press(tree, 'link-stop-waiting');
    expect(ceremony.cancel).toHaveBeenCalledTimes(1);
    // Back at the start — and a stopped screen spends no more prekeys.
    expect(tree.root.findAllByProps({ testID: 'link-scan-camera' }).length).toBeGreaterThan(0);
    await ReactTestRenderer.act(async () => {
      jest.advanceTimersByTime(120_000);
    });
    expect(ceremony.checkLinked).not.toHaveBeenCalled();
  });

  it('an offer that ran out is said as an expiry, not as a refusal', async () => {
    jest.useFakeTimers({ now: NOW_MS });
    const ceremony = fakeCeremony({
      checkLinked: jest.fn(async () => {
        (ceremony as unknown as { phase: string }).phase = 'failed';
        return false;
      }),
    });
    jest.spyOn(qr, 'readIdFromCamera').mockResolvedValue(OTHER);
    jest.spyOn(OffererCeremony, 'begin').mockResolvedValue(ceremony);
    const tree = await render();
    await press(tree, 'link-scan-camera');
    await press(tree, 'link-confirm-code');
    await ReactTestRenderer.act(async () => {
      jest.advanceTimersByTime(15_000);
    });
    expect(errorAt(tree, 'link-failed')).toBe(LINKING_COPY.expired);
  });
});

test.each(['light', 'dark'] as const)('in %s, choosing a photo is outlined and the same width as Scan', async mode => {
  const tree = await render(mode);
  const t = themeTokens(mode);
  const actions = tree.root.findAll(n => n.type === PrimaryButton || n.type === OutlineButton);
  expect(actions.map(n => n.props.testID)).toEqual(['link-scan-camera', 'link-scan-photo']);
  const [camera, photo] = actions;
  expect(photo?.type).toBe(OutlineButton);
  const rest = (action: ReactTestRenderer.ReactTestInstance) => StyleSheet.flatten(
    action.findAll(n => typeof n.props.style === 'function')[0]!.props.style({ pressed: false }),
  );
  expect(rest(photo!)).toMatchObject({
    minHeight: t.layout.buttonHeight, borderColor: t.color.pineLine, width: rest(camera!).width,
  });
  expect(StyleSheet.flatten(photo!.findByType(Text).props.style)).toMatchObject({ ...t.type.button, color: t.color.pine });
  await ReactTestRenderer.act(() => tree.unmount());
});
