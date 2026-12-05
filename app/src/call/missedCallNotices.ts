// Only peers with a notice in flight need a generation. Using the entry's
// identity lets a clear invalidate old work without keeping peer ids around.
const pending = new Map<string, { count: number }>();

export function captureMissedCallNotice(peerId: string): {
  current: () => boolean;
  release: () => void;
} {
  const generation = pending.get(peerId) ?? { count: 0 };
  generation.count += 1;
  pending.set(peerId, generation);
  const current = () => pending.get(peerId) === generation;
  return {
    current,
    release: () => {
      generation.count -= 1;
      if (generation.count === 0 && current()) pending.delete(peerId);
    },
  };
}

/** Invalidate submissions before clearing delivered notices in this scope. */
export function invalidateMissedCallNotices(peerId: string | null): void {
  if (peerId === null) pending.clear();
  else pending.delete(peerId);
}
