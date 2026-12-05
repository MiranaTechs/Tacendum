import { NativeModules, Platform } from 'react-native';
import { clearMissedCall } from 'tacendum-call';
import {
  dismissPreviewWithRetry,
  linkMessageNotice,
  removeAllMessageAndMissedCallNotices,
  removeConversationNotices,
  removeMessageNotice,
  removeMessageWake,
  removeMissedCallNotices,
  removePrivateNotices,
} from '../src/notificationCleanup';
import { session } from '../src/session';

const bridge = NativeModules.TacendumMessaging;

beforeEach(() => {
  jest.useFakeTimers();
  NativeModules.TacendumMessaging = {};
});

afterEach(async () => {
  await jest.runAllTimersAsync();
  jest.useRealTimers();
  NativeModules.TacendumMessaging = bridge;
  session.setMode('real');
});

test('missing methods report a failure and do not schedule retries', async () => {
  await expect(removePrivateNotices()).resolves.toBe(false);
  expect(jest.getTimerCount()).toBe(0);
});

test('a platform or workspace that skips cleanup reports success immediately', async () => {
  if (Platform.OS === 'ios') {
    await expect(removeMessageWake('peer', 'wire')).resolves.toBe(true);
  } else {
    await expect(linkMessageNotice('peer', 'wire', 'room', 'row')).resolves.toBe(true);
  }
  session.setMode('duress');
  await expect(removeMessageNotice('room', 'row')).resolves.toBe(true);
  await expect(removeConversationNotices('room')).resolves.toBe(true);
  await expect(removeMissedCallNotices('peer')).resolves.toBe(true);
  expect(jest.getTimerCount()).toBe(0);
});

test('a removal that does not answer is reported within the bound and retries a finite number of times', async () => {
  const remove = jest.fn(() => new Promise<void>(() => undefined));
  NativeModules.TacendumMessaging = { removePrivateNotices: remove };
  const settled = jest.fn();
  void removePrivateNotices().then(settled);
  await jest.advanceTimersByTimeAsync(1500);
  expect(settled).toHaveBeenCalledWith(false);
  await jest.runAllTimersAsync();
  expect(remove.mock.calls.length).toBeGreaterThan(1);
  expect(remove.mock.calls.length).toBeLessThanOrEqual(4);
});

test('confirmed conversation and all-notice sweeps cancel the targeted retries they cover', async () => {
  const message = jest.fn().mockRejectedValue(new Error('unavailable'));
  const conversation = jest.fn()
    .mockResolvedValueOnce(undefined).mockRejectedValueOnce(new Error('unavailable'));
  NativeModules.TacendumMessaging = {
    removeMessageNotice: message,
    removeConversationNotices: conversation,
    removeAllMessageAndMissedCallNotices: jest.fn().mockResolvedValue(undefined),
  };
  expect(await removeMessageNotice('room', 'row')).toBe(false);
  expect(await removeConversationNotices('room')).toBe(true);
  expect(await removeConversationNotices('other')).toBe(false);
  expect(await removeAllMessageAndMissedCallNotices()).toBe(true);
  await jest.runAllTimersAsync();
  expect(message).toHaveBeenCalledTimes(1);
  expect(conversation).toHaveBeenCalledTimes(2);
});

test('the all-notice sweep retries in duress, but targeted removals do not', async () => {
  const message = jest.fn().mockRejectedValue(new Error('unavailable'));
  const conversation = jest.fn().mockRejectedValue(new Error('unavailable'));
  const all = jest.fn().mockRejectedValueOnce(new Error('unavailable')).mockResolvedValue(undefined);
  NativeModules.TacendumMessaging = {
    removeMessageNotice: message,
    removeConversationNotices: conversation,
    removeAllMessageAndMissedCallNotices: all,
  };
  expect(await removeMessageNotice('room', 'row')).toBe(false);
  expect(await removeConversationNotices('room')).toBe(false);
  expect(await removeAllMessageAndMissedCallNotices()).toBe(false);
  session.setMode('duress');
  await jest.runAllTimersAsync();
  expect(all).toHaveBeenCalledTimes(2);
  expect(message).toHaveBeenCalledTimes(1);
  expect(conversation).toHaveBeenCalledTimes(1);
});

test('missed-call withdrawal reports native failure and retries', async () => {
  const clear = jest.mocked(clearMissedCall);
  clear.mockClear().mockRejectedValueOnce(Object.assign(new Error(), { code: 'clear_failed' }));
  expect(await removeMissedCallNotices('peer')).toBe(false);
  await jest.runAllTimersAsync();
  expect(clear).toHaveBeenCalledTimes(2);
});


test.each([
  ['removeMessageNotice', () => removeMessageNotice('room', 'row')],
  ['removeConversationNotices', () => removeConversationNotices('room')],
  ['removePrivateNotices', () => removePrivateNotices()],
  ['removeAllMessageAndMissedCallNotices', () => removeAllMessageAndMissedCallNotices()],
  ['removeMessageWake', () => removeMessageWake('peer', 'wire')],
] as const)('%s returns failure and retries a refused Android removal', async (selector, remove) => {
  const platform = jest.replaceProperty(Platform, 'OS', 'android');
  const native = jest.fn()
    .mockRejectedValueOnce(Object.assign(new Error(), { code: 'cleanup_failed' }))
    .mockResolvedValueOnce(undefined);
  NativeModules.TacendumMessaging = { [selector]: native };
  try {
    await expect(remove()).resolves.toBe(false);
    expect(native).toHaveBeenCalledTimes(1);
    await jest.advanceTimersByTimeAsync(250);
    expect(native).toHaveBeenCalledTimes(2);
  } finally {
    platform.restore();
  }
});

test.each(['index_unreadable', 'index_unwritten', 'timeout'])(
  'reports a refused iOS notice link without retrying it after a removal might have run (%s)',
  async code => {
    const platform = jest.replaceProperty(Platform, 'OS', 'ios');
    const warn = jest.spyOn(console, 'warn').mockImplementation(() => undefined);
    const link = jest.fn().mockRejectedValue(Object.assign(new Error('native detail'), { code }));
    NativeModules.TacendumMessaging = { linkMessageNotice: link };
    try {
      await expect(linkMessageNotice('peer', 'wire', 'room', 'row')).resolves.toBe(false);
      expect(warn).toHaveBeenCalledWith('[notices] message notice link was not confirmed');
      await jest.runAllTimersAsync();
      expect(link).toHaveBeenCalledTimes(1);
    } finally {
      warn.mockRestore();
      platform.restore();
    }
  },
);


test.each([true, false])('a late iOS dismissal refusal retries only while still locked (%s)', async locked => {
  const warn = jest.spyOn(console, 'warn').mockImplementation(() => undefined);
  const dismiss = jest.fn()
    .mockImplementationOnce(() => new Promise<void>((_, reject) => setTimeout(
      () => reject(Object.assign(new Error(), { code: 'dismiss_unconfirmed' })), 3_000,
    )))
    .mockResolvedValueOnce(undefined);
  try {
    const confirmation = dismissPreviewWithRetry(dismiss, true);
    await jest.advanceTimersByTimeAsync(1500);
    await expect(confirmation).resolves.toBe(false);
    expect(warn).toHaveBeenCalledWith('[attachments] preview dismissal was not confirmed');
    if (!locked) session.advanceEpoch();
    await jest.advanceTimersByTimeAsync(1500);
    expect(dismiss).toHaveBeenCalledTimes(locked ? 2 : 1);
  } finally {
    warn.mockRestore();
  }
});
