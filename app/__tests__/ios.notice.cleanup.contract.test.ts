export {};
const { readFileSync } = require('fs') as {
  readFileSync: (path: string, encoding: string) => string;
};
const { join } = require('path') as { join: (...parts: string[]) => string };
declare const __dirname: string;

const source = (path: string) => readFileSync(join(__dirname, '..', path), 'utf8');

const bridge = source('modules/tacendum-call/ios/TacendumCall.mm');
const impl = source('modules/tacendum-call/ios/TacendumCallImpl.swift');
const nse = source('ios/TacendumNSE/NotificationService.swift');
const spec = source('src/notificationCleanup.ts');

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

/** The text from `start` on. A missing start fails the test. */
const from = (text: string, start: string) => text.slice(position(text, start));

/** The text between `start` and the first `end` after it; both must exist. */
function section(text: string, start: string, end: string): string {
  const begin = position(text, start);
  const to = text.indexOf(end, begin);
  expect(to).toBeGreaterThan(begin);
  return text.slice(begin, to);
}

it('registers the five selectors in the iOS bridge and no wake-only selector', () => {
  expect(bridge).toContain('RCT_EXPORT_MODULE(TacendumMessaging)');
  for (const name of [
    'removeMessageNotice', 'removeConversationNotices', 'removePrivateNotices',
    'removeAllMessageAndMissedCallNotices', 'linkMessageNotice',
  ]) {
    expect(spec).toContain(name + '?(');
    expect(bridge).toContain('RCT_EXPORT_METHOD(' + name + ':');
    expect(impl).toContain('func ' + name + '(');
  }
  expect(bridge).not.toContain('removeMessageWake');
});

it('matches complete logical and wire keys and reads both center lists', () => {
  expect(impl).toContain('entry.senderId == senderId && entry.wireMessageId == wireMessageId');
  expect(impl).toContain('entry.conversationId == conversationId && entry.messageId == messageId');
  expect(impl).not.toMatch(/threadIdentifier\s*==/);
  expect(impl).toContain('getDeliveredNotifications');
  expect(impl).toContain('getPendingNotificationRequests');
  expect(impl).not.toMatch(/removeAll(?:Delivered|Pending)Notifications/);
  expect(nse).toContain('"\\(push.from).\\(roomMessageId)"');
});

it('writes a bounded protected index and fences delivery before handoff', () => {
  expect(impl).toContain('5_000');
  expect(impl).toContain('7 * 24 * 3600');
  expect(impl).toContain('.completeFileProtectionUntilFirstUserAuthentication');
  expect(impl).toContain('entry.removed');
  const delivery = from(nse, 'private func deliver(');
  expectOrder(delivery, 'NoticeDeliveryFence.hides(', 'handler(selected)');
});

it('keeps generic legacy notices only on the private sweep and never infers split logical keys', () => {
  const match = from(impl, 'private static func noticeMatches(');
  expectOrder(match, 'request.identifier.hasPrefix(missedCallPrefix)', 'let t = info["t"]');
  expect(match).toContain('return content.title != title || content.body != body');
  expect(match).toContain('coordinates = (linked.conversationId, messageId)');
  expect(match).toContain('coordinates = (conversationId, messageId)');
  expect(match).toContain('coordinates.conversation == conversationId && coordinates.message == messageId');
});

it('empties the index at a full sweep and keeps a separate cutoff for extension work', () => {
  const full = from(impl, 'private func removeNotices(');
  expect(full).toMatch(/case \.all:\s*let swept = Self\.writeNoticeSweep\(at: now\)\s*index = NoticeIndex\(\)/);
  expectOrder(full, 'self.writeNoticeIndex(index)', 'self.removeOwnedNotices(scope, index:');
  expect(impl).toContain('"message-notice-sweep"');
  expect(nse).toContain('"message-notice-sweep"');
  expect(nse).toContain('startedAt <= sweptAt');
});

it('settles every cleanup promise once, within a time limit, and rejects what failed', () => {
  for (const name of [
    'removeMessageNotice', 'removeConversationNotices', 'removePrivateNotices',
    'removeAllMessageAndMissedCallNotices', 'linkMessageNotice',
  ]) {
    const method = section(bridge, 'RCT_EXPORT_METHOD(' + name + ':', '\n}\n');
    expect(method).toContain('reject:^(NSString *code, NSString *message)');
    expect(method).toContain('reject(code, message, nil)');
    expect(impl).toMatch(new RegExp('func ' + name + '\\([\\s\\S]*?reject: @escaping \\(String, String\\) -> Void'));
  }
  const queue = from(impl, 'private func enqueueNotice(');
  expectOrder(
    queue,
    'guard settlement.claim() else { return }',
    'if let failure { reject(failure.code, failure.message) } else { resolve() }',
    'advance()',
    'self.noticeQueue.asyncAfter(deadline: .now() + Self.noticeJobLimit)',
    'work(settlement, finish)',
  );
  expect(impl).toContain('private static let noticeJobLimit: DispatchTimeInterval = .seconds(5)');
});

it('reports a fence it could not read or write, after removing what it could', () => {
  const removal = section(impl, 'private func removeNotices(', 'private static func recordNoticeRemoval(');
  expect(removal).toContain('let unread = stored == nil ? Self.indexUnreadable : nil');
  expect(removal).toContain('failure = swept && written ? nil : Self.indexUnwritten');
  expect(removal.split('!self.writeNoticeIndex(index) { failure = Self.indexUnwritten }')).toHaveLength(4);
  expect(removal.split('failure = failure ?? unread')).toHaveLength(4);
  // The removal runs whatever the fences did; the outcome is reported once
  // both passes over the center have finished.
  expect(removal).toMatch(/let done = \{\s*if clearsAll \{[^}]*\}\s*finish\(outcome\)\s*\}/);
  expectOrder(
    removal,
    'self.removeOwnedNotices(scope, index: snapshot) {',
    'self.removeOwnedNotices(scope, index: snapshot, finish: done)',
    'done()',
  );
  const link = section(impl, 'public func linkMessageNotice(', 'public func removeMessageNotice(');
  expect(link).toContain('finish(Self.indexUnreadable)');
  expect(link).toContain('let failure = self.writeNoticeIndex(index) ? nil : Self.indexUnwritten');
});

it('documents which platform links a generic notice and how removals can fail', () => {
  for (const term of [
    'app-group notice index', 'never posts', 'Android has no link selector',
    '5 seconds', 'timeout', 'index_unreadable', 'index_unwritten', 'cleanup_failed',
  ]) expect(spec).toContain(term);
});
