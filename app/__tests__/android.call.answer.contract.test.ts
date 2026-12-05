export {};
const { readFileSync, readdirSync, statSync } = require('fs') as {
  readFileSync: (path: string, encoding: string) => string;
  readdirSync: (path: string) => string[];
  statSync: (path: string) => { isDirectory(): boolean };
};
const { join } = require('path') as { join: (...parts: string[]) => string };
declare const __dirname: string;

const read = (path: string): string => readFileSync(join(__dirname, '..', path), 'utf8');

const calls = 'modules/tacendum-call/android/src/main/java/com/miranatechnologies/tacendum/call/';
const center = read(calls + 'TelecomCenter.kt');
const call = read(calls + 'TacendumCallModule.kt');
const notifications = read(calls + 'CallNotifications.kt');

it('does not activate Telecom on a system answer press', () => {
  const press = center.slice(center.indexOf('fun onAnswered('), center.indexOf('fun onRejected('));
  expect(press).not.toContain('setActive()');
  expect(press).toContain('openAnswerActivity');
  expect(call).toMatch(/override fun createAnswer\([\s\S]*hasPermission\(Manifest.permission.RECORD_AUDIO\)[\s\S]*TelecomCenter\.answerFromApp/);
});

it('ends a connection no account owns instead of leaving it ringing', () => {
  const press = center.slice(center.indexOf('fun onAnswered('), center.indexOf('private fun emitSystemAnswer('));
  expect(press).toMatch(/if \(unowned\) \{[\s\S]*connection\.finish\(DisconnectCause\.CANCELED\)/);
  // An unclaimed system answer expires; Telecom's own end always ends the connection.
  expect(press).toMatch(/postDelayed\(\{[\s\S]*onlyPendingAnswer = true/);
  const finish = center.slice(center.indexOf('private fun finishFromTelecom('), center.indexOf('fun onMuted('));
  expect(finish).not.toMatch(/leaseByCid\[key\] \?: return/);
  expect(finish).toMatch(/connection\.finish\(cause\)\s*if \(owned\) emit/);
});

it('times out only a report still waiting, so an accepted call keeps its owner', () => {
  const timeout = center.slice(
    center.indexOf('Silence is a refusal'),
    center.indexOf('telecom.addNewIncomingCall('),
  );
  expect(timeout).toMatch(/if \(pendingVerdicts\[cid\] !== completion\) \{\s*null/);
  expect(timeout).not.toContain('deliverVerdict(cid, REFUSAL_VERDICT)');
});

it('binds notification actions and waits for a resumed permission host', () => {
  expect(notifications).toContain('connection.actionToken');
  expect(call).toContain('override fun onHostResume()');
  expect(call).toContain('grantResults');
});

// Every source and manifest of the app and its modules, without build output.
function sources(dir: string, out: string[] = []): string[] {
  for (const name of readdirSync(dir)) {
    if (['build', '.cxx', '.gradle', 'Pods', 'node_modules'].includes(name)) continue;
    const path = join(dir, name);
    if (statSync(path).isDirectory()) sources(path, out);
    else if (/\.(kt|java|xml|ts|tsx|swift|mm|m|h|plist|gradle)$/.test(name)) out.push(path);
  }
  return out;
}

it('registers no URL scheme, and uses identity-only intent data only where it is built and checked', () => {
  const app = join(__dirname, '..');
  const files = [
    ...sources(join(app, 'android')),
    ...sources(join(app, 'modules')),
    ...sources(join(app, 'ios')),
    ...sources(join(app, 'src')),
    join(app, 'App.tsx'),
  ];
  const manifests = files.filter(path => path.endsWith('AndroidManifest.xml'));
  expect(manifests.length).toBeGreaterThanOrEqual(7);
  for (const manifest of manifests) expect(readFileSync(manifest, 'utf8')).not.toContain('android:scheme');

  const texts = files.map(path => [path.slice(app.length + 1), readFileSync(path, 'utf8')] as const);
  const sitesOf = (id: string) => texts.filter(([, text]) => text.includes(`"${id}"`)).map(([path]) => path);
  const notifier = 'android/app/src/main/java/com/miranatechnologies/tacendum/messaging/MessageNotifier.kt';
  expect(sitesOf('tacendum-notice')).toEqual([notifier]);
  expect(sitesOf('tacendum-call-answer')).toEqual([calls + 'CallNotifications.kt']);
  expect(sitesOf('tacendum-call-decline')).toEqual([calls + 'CallNotifications.kt']);
  // Built on an immutable PendingIntent; answer and decline are checked on arrival.
  expect(read(notifier)).toMatch(/scheme\("tacendum-notice"\)[\s\S]*?FLAG_IMMUTABLE/);
  expect(notifications).toMatch(/scheme\("tacendum-call-answer"\)[\s\S]*?FLAG_IMMUTABLE/);
  expect(notifications).toMatch(/scheme\("tacendum-call-decline"\)[\s\S]*?FLAG_IMMUTABLE/);
  expect(notifications).toContain('intent.data?.scheme != "tacendum-call-answer"');
  expect(notifications).toContain('intent.data?.scheme != "tacendum-call-decline"');
});
