import { NativeModules, Platform } from 'react-native';
import { clearMissedCall } from 'tacendum-call';
import { invalidateMissedCallNotices } from './call/missedCallNotices';
import { session } from './session';

/**
 * Only delivered or pending message and missed-call notices belong here.
 * On iOS each job settles once and rejects 'timeout' if the notification
 * center has not answered within 5 seconds of the job starting.
 * Targeted and private removals reject 'index_unreadable' or 'index_unwritten'
 * after doing the removal they can. A full sweep replaces the index and
 * rejects 'index_unwritten' if it cannot write the index or cutoff.
 * Android resolves removals after the work runs and rejects 'cleanup_failed'
 * if it cannot confirm removal.
 */
export interface TacendumMessagingCleanup {
  removeMessageNotice?(conversationId: string, messageId: string): Promise<void>;
  removeConversationNotices?(conversationId: string): Promise<void>;
  removePrivateNotices?(): Promise<void>;
  removeAllMessageAndMissedCallNotices?(): Promise<void>;
  removeMessageWake?(senderId: string, wireMessageId: string): Promise<void>;
  /**
   * iOS records in the app-group notice index that the generic push with
   * the sender and wire message id belongs to this conversation and message.
   * Later removals can then find it. If a removal fence already covers the
   * message or conversation, the link removes the matching notice at once.
   * It never posts. It can reject 'index_unreadable', 'index_unwritten' or
   * 'timeout'. Android has no link selector and does not call it.
   */
  linkMessageNotice?(
    senderId: string,
    wireMessageId: string,
    conversationId: string,
    messageId: string,
  ): Promise<void>;
}

const CLEANUP_BOUND_MS = 1_500;
const RETRY_DELAYS_MS = [250, 500, 1_000] as const;
const CLEANUP_RETRY_BOUND_MS = CLEANUP_BOUND_MS * (RETRY_DELAYS_MS.length + 1) +
  RETRY_DELAYS_MS.reduce<number>((total, delay) => total + delay, 0);

type Outcome = 'confirmed' | 'failed' | 'missing';
type NativeCall = () => Promise<void> | undefined;

async function callWithinBound(run: NativeCall): Promise<Outcome> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    const result = run();
    if (result === undefined) return 'missing';
    return await Promise.race([
      result.then(() => 'confirmed' as const, () => 'failed' as const),
      new Promise<'failed'>(resolve => {
        timer = setTimeout(() => resolve('failed'), CLEANUP_BOUND_MS);
      }),
    ]);
  } catch {
    return 'failed';
  } finally {
    if (timer !== undefined) clearTimeout(timer);
  }
}

/**
 * Wait only the transition's cleanup bound. While locked, a late native
 * refusal can still retry inside the cleanup budget, until the next unlock
 * changes the epoch. Before opening a workspace, retry only inside the
 * transition's own wait so a later preview cannot be dismissed by this one.
 */
export async function dismissPreviewWithRetry(run: NativeCall, whileLocked = false): Promise<boolean> {
  const epoch = session.epoch;
  const until = Date.now() + (whileLocked ? CLEANUP_RETRY_BOUND_MS - CLEANUP_BOUND_MS : CLEANUP_BOUND_MS);
  const outcome = await callWithinBound(() => run()?.catch(error => {
    if (session.epoch !== epoch || Date.now() >= until) throw error;
    const retry = run();
    if (!retry) throw error;
    return retry;
  }));
  if (outcome === 'failed') console.warn('[attachments] preview dismissal was not confirmed');
  return outcome === 'confirmed';
}

type Scope = 'message' | 'conversation' | 'wake' | 'missed' | 'private' | 'all';
interface Removal {
  scope: Scope;
  key: string;
  conversationId?: string;
  run: NativeCall;
  timer?: ReturnType<typeof setTimeout>;
}

const pending = new Map<string, Removal>();

function forget(removal: Removal): void {
  if (removal.timer !== undefined) clearTimeout(removal.timer);
  if (pending.get(removal.key) === removal) pending.delete(removal.key);
}

function bridge(run: (native: TacendumMessagingCleanup) => Promise<void> | undefined): NativeCall {
  return () => {
    const native = NativeModules.TacendumMessaging as TacendumMessagingCleanup | undefined;
    return native && run(native);
  };
}

async function tryRemoval(removal: Removal, attempt: number): Promise<boolean> {
  const outcome = await callWithinBound(removal.run);
  if (pending.get(removal.key) !== removal) return outcome === 'confirmed';

  if (outcome === 'confirmed') {
    for (const item of pending.values()) {
      if (item === removal || removal.scope === 'all' ||
          (removal.scope === 'conversation' && item.scope === 'message' &&
           item.conversationId === removal.conversationId)) forget(item);
    }
    return true;
  }

  const delay = RETRY_DELAYS_MS[attempt];
  if (outcome === 'missing' || delay === undefined) {
    forget(removal);
  } else {
    removal.timer = setTimeout(() => {
      if (pending.get(removal.key) !== removal) return;
      if (session.mode !== 'real' && removal.scope !== 'all' && removal.scope !== 'private') {
        forget(removal);
        return;
      }
      void tryRemoval(removal, attempt + 1);
    }, delay);
    (removal.timer as unknown as { unref?: () => void }).unref?.();
  }
  return false;
}

function remove(scope: Scope, ids: readonly string[], run: NativeCall, conversationId?: string): Promise<boolean> {
  const key = JSON.stringify([scope, ...ids]);
  const prior = pending.get(key);
  if (prior) forget(prior);
  const removal = { scope, key, conversationId, run };
  pending.set(key, removal);
  return tryRemoval(removal, 0);
}

export function removeMessageNotice(conversationId: string, messageId: string): Promise<boolean> {
  if (session.mode !== 'real') return Promise.resolve(true);
  return remove('message', [conversationId, messageId],
    bridge(native => native.removeMessageNotice?.(conversationId, messageId)), conversationId);
}

export function removeConversationNotices(conversationId: string): Promise<boolean> {
  if (session.mode !== 'real') return Promise.resolve(true);
  invalidateMissedCallNotices(conversationId);
  return remove('conversation', [conversationId],
    bridge(native => native.removeConversationNotices?.(conversationId)), conversationId);
}

export function removePrivateNotices(): Promise<boolean> {
  return remove('private', [], bridge(native => native.removePrivateNotices?.()));
}

export function removeAllMessageAndMissedCallNotices(): Promise<boolean> {
  return remove('all', [], bridge(native => native.removeAllMessageAndMissedCallNotices?.()));
}

/** iOS can deliver a generic push before its conversation can be decoded. */
export async function linkMessageNotice(
  senderId: string,
  wireMessageId: string,
  conversationId: string,
  messageId: string,
): Promise<boolean> {
  if (Platform.OS !== 'ios' || session.mode !== 'real') return true;
  const outcome = await callWithinBound(bridge(native =>
    native.linkMessageNotice?.(senderId, wireMessageId, conversationId, messageId)));
  // A new link after a conversation removal may no longer be covered by
  // that removal's cutoff. Report the failed link without replaying it.
  if (outcome === 'failed') console.warn('[notices] message notice link was not confirmed');
  return outcome === 'confirmed';
}

/** A wire-level wake has no authenticated conversation key yet. */
export function removeMessageWake(senderId: string, wireMessageId: string): Promise<boolean> {
  if (Platform.OS !== 'android' || session.mode !== 'real') return Promise.resolve(true);
  return remove('wake', [senderId, wireMessageId],
    bridge(native => native.removeMessageWake?.(senderId, wireMessageId)));
}

/** Opening Calls or a thread clears only the missed calls it covers. */
export function removeMissedCallNotices(peerId: string): Promise<boolean> {
  if (session.mode !== 'real') return Promise.resolve(true);
  return remove('missed', [peerId], () => {
    try {
      return clearMissedCall?.(peerId);
    } catch (error) {
      // A wrapper on an older binary can exist even when its native method does not.
      if (error instanceof TypeError) return undefined;
      throw error;
    }
  });
}
