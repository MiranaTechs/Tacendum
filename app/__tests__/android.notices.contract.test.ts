export {};
const { readFileSync } = require('fs') as {
  readFileSync: (path: string, encoding: string) => string;
};
const { join } = require('path') as { join: (...parts: string[]) => string };
declare const __dirname: string;

const read = (path: string): string => readFileSync(join(__dirname, '..', path), 'utf8');

const android = 'android/app/src/main/java/com/miranatechnologies/tacendum/';
const bridge = read(android + 'messaging/TacendumMessagingModule.kt');
const notifier = read(android + 'messaging/MessageNotifier.kt');
const policy = read(android + 'messaging/PreviewPolicy.kt');
const wake = read(android + 'push/PushWakeHandler.kt');
const calls = 'modules/tacendum-call/android/src/main/java/com/miranatechnologies/tacendum/call/';
const missed = read(calls + 'MissedCallNotification.kt');

it('exports every Android notice selector from the committed bridge contracts', () => {
  const specs = read('src/background.ts') + read('src/notificationCleanup.ts');
  const methods = [
    'notifyMessage', 'replaceMessageWake', 'removeMessageWake', 'removeMessageNotice',
    'removeConversationNotices', 'removePrivateNotices', 'removeAllMessageAndMissedCallNotices',
  ];
  for (const method of methods) {
    expect(specs).toMatch(new RegExp(method + '\\??\\('));
    expect(bridge).toContain('fun ' + method + '(');
  }
  expect(read(calls + 'TacendumCallModule.kt')).toContain('override fun postMissedCallNotification(');
});

it('accepts only the current numeric lease and rechecks it before posting', () => {
  const version = read('src/previews.ts').match(/PREVIEW_LEASE_VERSION = (\d+)/)?.[1];
  expect(version).toBeDefined();
  expect(policy).toContain('(version as? Number)?.toDouble() != ' + version + '.0');
  expect(policy).toContain('rawDeadline as? Number');
  expect(notifier).toMatch(/PreviewPolicy\.isCurrent\(context, permission\)[\s\S]*manager\.notify\(tag, MESSAGE_SLOT_ID/);
});

it('addresses wakes by the full pair without blanket or untagged cancellation', () => {
  expect(wake).toContain('wake = true');
  expect(notifier).toContain('from.length');
  expect(notifier).toContain('msgId.length');
  expect(notifier).toMatch(/if \(isWake\(posted\)\) manager\.cancel\(tag, posted\.id\)/);
  expect(notifier).toContain('.setOnlyAlertOnce(');
  expect(notifier + missed).not.toMatch(/\.cancelAll\(|\.cancel\([^,)]+\)/);
});

it('settles a cleanup only after it ran, and rejects one it could not confirm', () => {
  const clean = bridge.slice(bridge.indexOf('private fun cleanNotices('));
  expect(clean).toMatch(/remove: \(\) -> Boolean/);
  expect(clean).toMatch(/if \(removed\) promise\.resolve\(null\)\s*else promise\.reject\(/);
  // An unreadable list of active notices is a failure, never "nothing to remove".
  expect(notifier).not.toContain('active(manager).orEmpty()');
  expect(notifier).toMatch(/fun removeWake\([^)]*\): Boolean[\s\S]*?active\(manager\) \?: return@synchronized false/);
  expect(notifier).toMatch(/private fun removeMatching\([\s\S]*?\): Boolean \{[\s\S]*?active\(manager\) \?: return false/);
  expect(missed).not.toContain('active(manager).orEmpty()');
  expect(missed).toMatch(/fun clear\([^)]*\): Boolean/);
  const clearBridge = read(calls + 'TacendumCallModule.kt');
  expect(clearBridge.slice(clearBridge.indexOf('override fun clearMissedCall('))).toMatch(
    /if \(cleared\) promise\.resolve\(null\)\s*else promise\.reject\(/,
  );
});

it('names a ring from the stored mirror only under the missed-call name permission', () => {
  const center = read(calls + 'TelecomCenter.kt');
  const mirrored = center.slice(center.indexOf('private fun mirroredName('), center.indexOf('private fun blockedPeers('));
  expect(mirrored).toContain('RingName.fromMirror(MissedCallNotification.namePermission(context))');
  // mirroredName is the one reader of the name mirror on the call side.
  expect(center.match(/"peer-names"/g)).toHaveLength(1);
  expect(read(calls + 'RingName.kt')).toMatch(
    /permission \?: return null[\s\S]*takeIf \{ runCatching\(stillPermitted\)/,
  );
  expect(policy).toMatch(/fun capture\([\s\S]*grants\(leaseIsLive\(lease\), lease == withdrawnLease, level, selfId\)/);
});

it('never substitutes a mirrored caller name and provides a generic public version', () => {
  expect(missed).not.toContain('mirroredName(');
  expect(missed).toContain('NotificationManager.IMPORTANCE_NONE');
  expect(missed).toContain('.setPublicVersion(');
  expect(missed).toContain('NotificationCompat.VISIBILITY_PRIVATE');
});
