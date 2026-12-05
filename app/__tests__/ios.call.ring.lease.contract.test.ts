export {};
const { readFileSync } = require('fs') as {
  readFileSync: (path: string, encoding: string) => string;
};
const { join } = require('path') as { join: (...parts: string[]) => string };
declare const __dirname: string;

/**
 * The first label of an incoming call on iOS comes from the peer-names mirror
 * in the shared container, read by the native call path when the VoIP push
 * arrives. The app withdraws the preview lease before it deletes the mirror at
 * relock and duress, so a mirror write that was in flight can land after the
 * deletion. The native reader therefore names a caller only when a missed-call
 * notice for that caller could be named at that moment (preview level `sender`
 * or `full`, a live lease by the notification extension's own rule, the
 * account's own id), and shows the generic label otherwise. Field Mode works
 * by setting the level to `none`, so it gives the generic label too.
 */
const source = (path: string) => readFileSync(join(__dirname, '..', path), 'utf8');

const center = source('modules/tacendum-call/ios/CallKitCenter.swift');
const impl = source('modules/tacendum-call/ios/TacendumCallImpl.swift');
const policy = source('ios/TacendumNSE/PreviewPolicy.swift');
const previews = source('src/previews.ts');

/** Where `needle` first occurs. A needle that is missing fails the test. */
function position(text: string, needle: string): number {
  const index = text.indexOf(needle);
  expect({ needle, present: index >= 0 }).toEqual({ needle, present: true });
  return index;
}

/** Every needle exists, and each first occurrence comes after the previous one. */
function expectOrder(text: string, ...needles: string[]): void {
  const positions = needles.map(needle => position(text, needle));
  for (let i = 1; i < positions.length; i++) {
    expect(positions[i - 1]).toBeLessThan(positions[i]);
  }
}

/** The text between `start` and the first `end` after it; both must exist. */
function section(text: string, start: string, end: string): string {
  const from = position(text, start);
  const to = text.indexOf(end, from);
  expect(to).toBeGreaterThan(from);
  return text.slice(from, to);
}

/** Source without line comments, so a commented-out line cannot satisfy a check. */
const code = (text: string) => text.replace(/\/\/[^\n]*/g, '');

it('reads the name mirror only between two reads of the same naming permission', () => {
  const reader = code(section(center, 'func mirroredName(for peerId: String)', 'return name'));
  expectOrder(
    reader,
    'let permission = TacendumCallImpl.missedCallPreviewPermission()',
    'appendingPathComponent("peer-names")',
    'TacendumCallImpl.missedCallPreviewPermission() == permission',
  );
  // The mirror is read in exactly one place, so every label goes through the check.
  expect(code(center).split('"peer-names"')).toHaveLength(2);
});

it('names a caller only at preview level sender or full, under a live lease, with the own id published', () => {
  const permission = code(
    section(impl, 'static func missedCallPreviewPermission()', 'return MissedCallPreviewPermission('),
  );
  expectOrder(
    permission,
    'appendingPathComponent("self-user-id")',
    '!selfId.isEmpty',
    'appendingPathComponent("preview-level")',
    'level == "sender" || level == "full"',
    'let lease = CallKitCenter.livePreviewLease(in: root) else { return nil }',
  );
  // Every condition is part of the compared value.
  expect(impl).toMatch(/struct MissedCallPreviewPermission: Equatable \{\s*let lease: String\s*let level: String\s*let selfId: String\s*\}/);
});

it('applies the notification extension lease rule, at the current lease version', () => {
  const version = previews.match(/export const PREVIEW_LEASE_VERSION = (\d+)/)?.[1];
  expect(version).toBe('2');
  const reader = code(section(center, 'static func livePreviewLease(in root: URL)', 'return text'));
  for (const rule of [
    'appendingPathComponent("previews-armed")',
    'CFGetTypeID(version) != CFBooleanGetTypeID()',
    `version.doubleValue == ${version}`,
    'CFGetTypeID(number) != CFBooleanGetTypeID()',
    'now < deadline, deadline < now + 8.0 * 24 * 3600 * 1000',
  ]) {
    expect(reader).toContain(rule);
  }
  // The same checks the extension makes before it shows anything.
  expect(policy).toContain('CFGetTypeID(version) != CFBooleanGetTypeID()');
  expect(policy).toContain(`version.doubleValue == ${version}`);
  expect(policy).toContain('let plausible = 8.0 * 24 * 3600 * 1000');
  expect(policy).toContain('now < deadline, deadline < now + plausible');
});

it('rings with the generic label whenever the mirror gives no name', () => {
  const push = code(section(center, 'didReceiveIncomingPushWith payload: PKPushPayload', 'lock.lock()'));
  expect(push).toContain('let name = mirroredName(for: from) ?? "Incoming call"');
});

it('missed-call notices use the same permission and lease reader', () => {
  const permission = code(
    section(impl, 'static func missedCallPreviewPermission()', 'return MissedCallPreviewPermission('),
  );
  expect(permission).toContain('CallKitCenter.livePreviewLease(in: root)');
  expect(permission).not.toContain('"previews-armed"');
  expect(impl).toContain('prepared == Self.missedCallPreviewPermission()');
});
