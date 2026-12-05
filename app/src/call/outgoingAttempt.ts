let generation = 0;

/** Bind a dial attempt before asking permission or preparing its connection. */
export function captureOutgoingCallAttempt(): () => boolean {
  const atTap = generation;
  return () => atTap === generation;
}

/** A quiescing workspace no longer owns any attempts it started. */
export function invalidateOutgoingCallAttempts(): void {
  generation += 1;
}
