export {};
const { readFileSync } = require('fs') as {
  readFileSync: (path: string, encoding: string) => string;
};
const { join } = require('path') as { join: (...parts: string[]) => string };
declare const __dirname: string;

const source = (path: string) => readFileSync(join(__dirname, '..', path), 'utf8');

const bridge = source('modules/tacendum-call/ios/TacendumCall.mm');
const impl = source('modules/tacendum-call/ios/TacendumCallImpl.swift');
const spec = source('modules/tacendum-call/src/NativeTacendumCall.ts');

it('forwards the new promise, checks ownership and permission, and never recovers a name', () => {
  expect(spec).toContain('postMissedCallNotification(peerId: string, displayName: string)');
  expect(bridge).toContain('postMissedCallNotificationWithPeerId:');
  expect(bridge).not.toMatch(/- \(void\)postMissedCall:/);
  const start = impl.indexOf('public func postMissedCallNotification(');
  const end = impl.indexOf('public func clearMissedCall(');
  expect(start).toBeGreaterThan(-1);
  expect(end).toBeGreaterThan(start);
  const post = impl.slice(start, end);
  expect(post).toContain('currentAccountLease()');
  expect(post).toContain('isCurrentAccountLease(owner)');
  expect(post).toContain('prepared == Self.missedCallPreviewPermission()');
  expect(post).not.toMatch(/mirroredName|peer-names/);
  expect(post).toContain('content.body = showName ? displayName : Self.genericMissedCallBody');
  expect(post).toContain('if showName { content.threadIdentifier = peerId }');
  expect(post).toContain('Self.noticePrivateKey: showName');
  // Settles only after the center answered the add, and a post that already
  // ran out of time withdraws what it added.
  expect(post).toMatch(/\.add\(request\) \{ _ in[\s\S]*?!settlement\.isOpen \|\|[\s\S]*?removeDeliveredNotifications[\s\S]*?finish\(nil\)/);
  expect(post).toContain('guard settlement.isOpen, CallKitCenter.shared.isCurrentAccountLease(owner)');
  expect(post).toContain('enqueueNotice(resolve: resolve, reject: reject)');
  expect(bridge).toMatch(/postMissedCallNotificationWithPeerId:[\s\S]*?reject:\^\(NSString \*code, NSString \*message\)/);
});

it('clears only the missed-call family, with an empty peer matching every missed call', () => {
  expect(impl).toContain('removeNotices(.missedCalls(peerId), resolve: resolve, reject: reject)');
  expect(bridge).toMatch(/clearMissedCallWithPeerId:[\s\S]*?reject:\^\(NSString \*code, NSString \*message\)/);
  expect(impl).toContain('case let .conversation(peer), let .missedCalls(peer):');
  expect(impl).toContain('if peer.isEmpty { return true }');
  expect(impl).toContain('case .missedCalls: return false');
});

it('documents missed-call and permission refusals at the bridge', () => {
  for (const term of ['5 seconds', 'timeout', 'clear_failed', '60 seconds', 'permission_cancelled']) {
    expect(spec).toContain(term);
  }
});
