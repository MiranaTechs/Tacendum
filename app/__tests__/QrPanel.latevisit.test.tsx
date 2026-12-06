/**
 * The share sheet does not present after its panel has gone.
 *
 * Share as a picture writes the code to a file first, and only then asks the
 * system to present the share sheet. If the panel closed (Back, or the
 * screen it sits on going away) or the phone relocked while that file was
 * still being written, the late answer must not put a share sheet over
 * whatever is on screen by then, and the picture it wrote is taken off the
 * disk again, because the panel's own clean-up ran before the file existed.
 */

import React from 'react';
import { Share } from 'react-native';
import ReactTestRenderer from 'react-test-renderer';
import { session } from '../src/session';
import { QrPanel } from '../src/ui/QrPanel';

const nativeQr = jest.requireMock('tacendum-qr') as {
  writeSharePng: jest.Mock;
  clearSharePng: jest.Mock;
  __qr: { state: { shareUri: string }; calls: { cleared: number }; reset: () => void };
};

const ID = '01KYDBSSDJSPC9J0E5N2AWMJ5Y';

let shareSpy: jest.SpyInstance;
let events: string[];
let release: () => void;
let arrived: Promise<void>;

beforeEach(() => {
  nativeQr.__qr.reset();
  nativeQr.clearSharePng.mockClear();
  events = [];
  let arrive!: () => void;
  arrived = new Promise<void>(resolve => {
    arrive = resolve;
  });
  const gate = new Promise<void>(resolve => {
    release = resolve;
  });
  nativeQr.writeSharePng.mockReset();
  nativeQr.writeSharePng.mockImplementation(async () => {
    arrive();
    await gate;
    events.push('written');
    return nativeQr.__qr.state.shareUri;
  });
  nativeQr.clearSharePng.mockImplementation(async () => {
    nativeQr.__qr.calls.cleared += 1;
    events.push('cleared');
  });
  shareSpy = jest
    .spyOn(Share, 'share')
    .mockResolvedValue({ action: 'sharedAction' } as never);
});

afterEach(() => {
  shareSpy.mockRestore();
});

async function render(): Promise<ReactTestRenderer.ReactTestRenderer> {
  let tree!: ReactTestRenderer.ReactTestRenderer;
  await ReactTestRenderer.act(() => {
    tree = ReactTestRenderer.create(<QrPanel id={ID} />);
  });
  await ReactTestRenderer.act(async () => {});
  return tree;
}

function pressShare(tree: ReactTestRenderer.ReactTestRenderer): void {
  tree.root
    .find(n => n.props.testID === 'share-self-qr' && typeof n.props.onPress === 'function')
    .props.onPress();
}

async function settle(): Promise<void> {
  await ReactTestRenderer.act(async () => {
    release();
    for (let i = 0; i < 20; i++) await Promise.resolve();
  });
}

test('a picture written after the panel closed is never offered to a share sheet, and is taken off the disk', async () => {
  const tree = await render();
  await ReactTestRenderer.act(async () => pressShare(tree));
  await arrived;
  await ReactTestRenderer.act(() => tree.unmount());

  await settle();

  expect(shareSpy).not.toHaveBeenCalled();
  expect(events[events.length - 1]).toBe('cleared');
  expect(events.indexOf('written')).toBeLessThan(events.lastIndexOf('cleared'));
});

test('a picture written after a relock is never offered to a share sheet, and is taken off the disk', async () => {
  const tree = await render();
  await ReactTestRenderer.act(async () => pressShare(tree));
  await arrived;
  session.advanceEpoch();

  await settle();

  expect(shareSpy).not.toHaveBeenCalled();
  expect(events).toEqual(['written', 'cleared']);
  await ReactTestRenderer.act(() => tree.unmount());
});

test('while the panel is open, the written picture goes to the share sheet', async () => {
  const tree = await render();
  await ReactTestRenderer.act(async () => pressShare(tree));
  await arrived;

  await settle();

  expect(shareSpy).toHaveBeenCalledTimes(1);
  expect(shareSpy.mock.calls[0]![0]).toEqual({ url: nativeQr.__qr.state.shareUri });
  expect(events).toEqual(['written']);
  await ReactTestRenderer.act(() => tree.unmount());
});
