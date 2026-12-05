/**
 * The iOS app runs under the UIKit scene life cycle.
 *
 * An app built with the current iOS SDK must use the scene life cycle to
 * launch at all. Adopting it touches files that must agree, and none of them
 * can run under jest, so their agreement is pinned here as text:
 *
 *   Info.plist           declares the scene manifest: one configuration, for
 *                        the application role, naming the scene delegate;
 *                        multiple scenes off.
 *   AppDelegate.swift    starts React Native once, at process launch. A launch
 *                        in the background (a VoIP push) may connect no scene,
 *                        and the call and messaging code must run then too.
 *                        It holds the one root view controller strongly.
 *   SceneDelegate.swift  shows that root, already running, in a window of a
 *                        connected application scene, covered for the app
 *                        switcher until the app is active; hands a tapped
 *                        notification to the app delegate's one handler; tells
 *                        React Native when the window's size changes; and on
 *                        disconnection dismisses what the root presents before
 *                        it takes the root out of the window. It never starts
 *                        React Native, so a scene that disconnects and connects
 *                        again cannot create a second root or runtime.
 *   ScreenSecurityImpl   covers a window from the moment it exists until the
 *                        app is active, and again whenever its scene goes to
 *                        the background; a cover whose window went away no
 *                        longer counts.
 *   AttachImpl           settles a pending document pick and closes an open
 *                        preview when the scene hosting them disconnects.
 *
 * And the project file compiles the scene delegate into the app target only,
 * resolved through the build file to the file reference's path.
 *
 * What only a device shows (a VoIP push waking a terminated phone, a
 * notification tap on a locked phone) is not claimed here.
 */
// `require` rather than `import`, as privacy.manifest.integrity.test.ts does:
// the app's tsconfig carries `types: ["jest"]` only, so node's modules are
// absent from the type environment even though they exist under Jest.
export {};
const { readFileSync, existsSync } = require('fs') as {
  readFileSync: (path: string, encoding: string) => string;
  existsSync: (path: string) => boolean;
};
const { join } = require('path') as { join: (...parts: string[]) => string };
declare const __dirname: string;

const IOS = join(__dirname, '..', 'ios');
const read = (...parts: string[]) => readFileSync(join(IOS, ...parts), 'utf8');

type PlistValue =
  | string
  | number
  | boolean
  | PlistValue[]
  | { [key: string]: PlistValue };

/**
 * A small reader for the XML property lists in this repository: dict, array,
 * key, string, integer, real, true and false. Comments are dropped first, so
 * the explanatory comments in Info.plist are never read as values.
 */
function parsePlist(xml: string): { [key: string]: PlistValue } {
  const body = xml.replace(/<!--[\s\S]*?-->/g, '');
  const tokens = [
    ...body.matchAll(
      /<(\/?)(dict|array|key|string|integer|real|true|false)(\s*\/)?>([^<]*)/g,
    ),
  ].map(m => ({
    close: m[1] === '/',
    tag: m[2],
    selfClosing: m[3] !== undefined,
    text: m[4],
  }));
  let at = 0;
  const unescape = (s: string) =>
    s
      .replace(/&lt;/g, '<')
      .replace(/&gt;/g, '>')
      .replace(/&quot;/g, '"')
      .replace(/&apos;/g, "'")
      .replace(/&amp;/g, '&');
  const value = (): PlistValue => {
    const t = tokens[at++];
    if (!t || t.close) throw new Error('malformed plist');
    switch (t.tag) {
      case 'true':
        return true;
      case 'false':
        return false;
      case 'string':
      case 'integer':
      case 'real': {
        if (t.selfClosing) return t.tag === 'string' ? '' : 0;
        const text = unescape(t.text);
        at++; // the closing tag
        return t.tag === 'string' ? text : Number(text);
      }
      case 'array': {
        const out: PlistValue[] = [];
        if (t.selfClosing) return out;
        while (!(tokens[at].close && tokens[at].tag === 'array')) {
          out.push(value());
        }
        at++;
        return out;
      }
      case 'dict': {
        const out: { [key: string]: PlistValue } = {};
        if (t.selfClosing) return out;
        while (!(tokens[at].close && tokens[at].tag === 'dict')) {
          const k = tokens[at++];
          if (k.tag !== 'key' || k.close) throw new Error('malformed plist');
          at++; // </key>
          out[unescape(k.text)] = value();
        }
        at++;
        return out;
      }
      default:
        throw new Error(`unexpected <${t.tag}>`);
    }
  };
  const root = value();
  if (typeof root !== 'object' || Array.isArray(root)) {
    throw new Error('plist root is not a dict');
  }
  return root as { [key: string]: PlistValue };
}

/** Swift source with comments removed, so a pin can only match code. */
function code(source: string): string {
  return source.replace(/\/\*[\s\S]*?\*\//g, '').replace(/\/\/[^\n]*/g, '');
}

/** The body of the first function whose declaration contains `marker`. */
function functionBody(source: string, marker: string): string {
  const src = code(source);
  const at = src.indexOf(marker);
  if (at < 0) return '';
  const open = src.indexOf('{', at);
  let depth = 0;
  for (let i = open; i < src.length; i++) {
    if (src[i] === '{') depth++;
    if (src[i] === '}' && --depth === 0) return src.slice(open + 1, i);
  }
  return '';
}

/**
 * The paths of the files a native target compiles in its Sources phase,
 * resolved the way Xcode resolves them: the phase lists build files, each
 * build file names a file reference by its id, and the reference carries the
 * path; the target is found by its name setting. Comments in the project
 * file are never read, so a build file whose comment says one name and whose
 * reference points at another is caught.
 */
function compiledBy(pbxproj: string, target: string): string[] {
  const targetBlock = [
    ...pbxproj.matchAll(
      /\b[0-9A-F]{24}(?: \/\*[^*]*\*\/)? = \{\s*isa = PBXNativeTarget;([\s\S]*?)\n\t\t\};/g,
    ),
  ].find(m => new RegExp(`\\n\\t\\t\\tname = ${target};`).test(m[1]));
  if (!targetBlock) return [];
  const phases = targetBlock[1].match(/buildPhases = \(([\s\S]*?)\);/);
  const phaseIds = [...(phases?.[1] ?? '').matchAll(/([0-9A-F]{24})/g)].map(m => m[1]);
  const files: string[] = [];
  for (const id of phaseIds) {
    const phase = pbxproj.match(
      new RegExp(`\\b${id}(?: /\\*[^*]*\\*/)? = \\{\\s*isa = PBXSourcesBuildPhase;[\\s\\S]*?files = \\(([\\s\\S]*?)\\);`),
    );
    if (!phase) continue;
    for (const [, buildFileId] of phase[1].matchAll(/([0-9A-F]{24})/g)) {
      const buildFile = pbxproj.match(
        new RegExp(`\\b${buildFileId}(?: /\\*[^*]*\\*/)? = \\{isa = PBXBuildFile; fileRef = ([0-9A-F]{24})`),
      );
      if (!buildFile) continue;
      const ref = pbxproj.match(
        new RegExp(`\\b${buildFile[1]}(?: /\\*[^*]*\\*/)? = \\{isa = PBXFileReference;[^}]*?\\bpath = ("[^"]+"|[^;]+);`),
      );
      if (ref) files.push(ref[1].replace(/^"|"$/g, ''));
    }
  }
  return files;
}

/** The index of `needle` in `hay`, or -1; for "this happens before that". */
const at = (hay: string, needle: string | RegExp): number =>
  typeof needle === 'string' ? hay.indexOf(needle) : hay.search(needle);

describe('Info.plist: the scene manifest', () => {
  const plist = parsePlist(read('Tacendum', 'Info.plist'));

  it('declares exactly one window scene configuration, with the scene delegate, and multiple scenes off', () => {
    // Exact equality: a second role, a storyboard, or multiple scenes turned
    // on would each be a change in what the app is, not a detail.
    expect(plist.UIApplicationSceneManifest).toEqual({
      UIApplicationSupportsMultipleScenes: false,
      UISceneConfigurations: {
        UIWindowSceneSessionRoleApplication: [
          {
            UISceneConfigurationName: 'Default Configuration',
            UISceneDelegateClassName: '$(PRODUCT_MODULE_NAME).SceneDelegate',
          },
        ],
      },
    });
  });

  it('adds no way into the app: no URL scheme, no quick action, no activity type', () => {
    for (const key of [
      'CFBundleURLTypes',
      'UIApplicationShortcutItems',
      'NSUserActivityTypes',
    ]) {
      expect(plist).not.toHaveProperty([key]);
    }
  });

  it('the notification extension declares no scenes', () => {
    expect(parsePlist(read('TacendumNSE', 'Info.plist'))).not.toHaveProperty([
      'UIApplicationSceneManifest',
    ]);
  });

  it('the reader is not vacuous: it reads keys the file has always had', () => {
    expect(plist.CFBundleDisplayName).toBe('Tacendum');
    expect(plist.UIBackgroundModes).toEqual(['voip', 'audio']);
    expect(plist.NSAppTransportSecurity).toEqual({
      NSAllowsArbitraryLoads: false,
      NSAllowsLocalNetworking: true,
    });
  });
});

describe('AppDelegate.swift: React Native starts once, at process launch', () => {
  const appDelegate = read('Tacendum', 'AppDelegate.swift');
  const src = code(appDelegate);
  const launch = functionBody(appDelegate, 'didFinishLaunchingWithOptions');

  it('starts React Native exactly once, in didFinishLaunching, with no window yet', () => {
    expect(src.match(/startReactNative\(/g) ?? []).toHaveLength(1);
    expect(src.match(/RCTReactNativeFactory\(/g) ?? []).toHaveLength(1);
    expect(launch).toMatch(
      /factory\.startReactNative\(\s*withModuleName: "Tacendum",\s*in: nil,/,
    );
    // The notification delegate is set before launch finishes, as before:
    // a tap that launched the app is delivered to it.
    expect(launch).toContain('UNUserNotificationCenter.current().delegate = self');
  });

  it('creates no window: windows belong to scenes', () => {
    expect(src).not.toMatch(/UIWindow\s*\(/);
  });

  it('holds the one root view controller React Native creates, strongly', () => {
    const create = functionBody(appDelegate, 'func createRootViewController()');
    expect(src).toMatch(
      /override func createRootViewController\(\) -> UIViewController/,
    );
    expect(create).toContain('super.createRootViewController()');
    expect(create).toMatch(/rootViewController = controller/);
    // A stored, strong property: weak or unowned would let the root view,
    // and the React surface it runs, go while no window holds it.
    expect(src).toMatch(
      /\n\s*private\(set\) var rootViewController: UIViewController\?\n/,
    );
    expect(src).not.toMatch(/(weak|unowned)[^\n]*rootViewController/);
  });

  it('keeps the process-wide callbacks UIKit still sends to the app delegate', () => {
    expect(src).toContain('didRegisterForRemoteNotificationsWithDeviceToken');
    expect(src).toContain('didFailToRegisterForRemoteNotificationsWithError');
    expect(src).toContain('didReceive response: UNNotificationResponse');
    expect(src).toContain('willPresent notification: UNNotification');
  });

  it('implements none of the app life-cycle callbacks UIKit no longer sends under scenes', () => {
    // Under the scene life cycle UIKit calls the scene delegate instead of
    // these, and still posts the UIApplication notifications the modules
    // observe. A method here would be code that never runs.
    expect(src).not.toMatch(
      /applicationDidBecomeActive|applicationWillResignActive|applicationDidEnterBackground|applicationWillEnterForeground/,
    );
  });
});

describe('a notification tap: one handler, from either callback, recorded once', () => {
  const appDelegate = read('Tacendum', 'AppDelegate.swift');
  const sceneDelegate = read('Tacendum', 'SceneDelegate.swift');
  const didReceive = functionBody(appDelegate, 'didReceive response: UNNotificationResponse');
  const handler = functionBody(appDelegate, 'func handleNotificationResponse(');
  const connect = functionBody(sceneDelegate, 'willConnectTo session');

  it('the notification center callback goes through the handler', () => {
    expect(didReceive).toMatch(/handleNotificationResponse\(response\)/);
    expect(didReceive).toContain('completionHandler()');
    expect(didReceive).not.toContain('recordPendingNav');
  });

  it('a scene connected by a tap hands its response to the same handler', () => {
    expect(connect).toMatch(
      /if let response = connectionOptions\.notificationResponse \{\s*app\.handleNotificationResponse\(response\)/,
    );
  });

  it('the handler honours only the default tap, records a response once, and writes nothing else', () => {
    expect(handler).toMatch(
      /guard response\.actionIdentifier == UNNotificationDefaultActionIdentifier/,
    );
    // The identity of a response: its request, its delivery date, its action.
    expect(handler).toContain('response.notification.request.identifier');
    expect(handler).toContain('response.notification.date');
    expect(handler).toContain('response.actionIdentifier');
    // Seen before: nothing is written again, so a second delivery cannot
    // rewrite an intent JavaScript has already consumed.
    const seen = at(handler, /recordedResponses\.insert\(key\)\.inserted/);
    const write = at(handler, 'Self.recordPendingNav(');
    expect(seen).toBeGreaterThan(-1);
    expect(write).toBeGreaterThan(seen);
    expect(handler).toContain(
      'response.notification.request.content.threadIdentifier',
    );
    // The scene delegate reads nothing of the notification itself.
    expect(code(sceneDelegate)).not.toMatch(
      /recordPendingNav|threadIdentifier|request\.content|content\.userInfo/,
    );
  });
});

describe('SceneDelegate.swift: shows the running root in an application scene window', () => {
  const path = join(IOS, 'Tacendum', 'SceneDelegate.swift');
  const sceneDelegate = existsSync(path) ? readFileSync(path, 'utf8') : '';
  const src = code(sceneDelegate);
  const connect = functionBody(sceneDelegate, 'willConnectTo session');
  const disconnect = functionBody(sceneDelegate, 'func sceneDidDisconnect');

  it('is a window scene delegate named as Info.plist names it', () => {
    expect(src).toMatch(/class SceneDelegate: UIResponder, UIWindowSceneDelegate/);
    expect(src).toMatch(/\n\s*var window: UIWindow\?\n/);
  });

  it('serves the application role only, and only with the root React Native made', () => {
    const guardAt = at(connect, 'session.role == .windowApplication');
    expect(connect).toMatch(/scene as\? UIWindowScene/);
    expect(guardAt).toBeGreaterThan(-1);
    expect(connect).toMatch(/let root = app\.reactNativeDelegate\?\.rootViewController/);
    expect(guardAt).toBeLessThan(at(connect, 'UIWindow(windowScene: windowScene)'));
  });

  it('on connection: a window of that scene holds the root, both window owners name it, it is shown, then covered in the same call', () => {
    expect(connect).toMatch(/let window = UIWindow\(windowScene: windowScene\)/);
    expect(connect).toMatch(/window\.rootViewController = root/);
    expect(connect).toMatch(/self\.window = window/);
    expect(connect).toMatch(/app\.window = window/);
    // makeKeyAndVisible installs the root's view above what the window
    // already holds, so the cover goes up after it, in the same call: before
    // any frame of the window is drawn, and on top.
    const show = at(connect, 'window.makeKeyAndVisible()');
    const cover = at(connect, 'ScreenSecurityImpl.coverNewWindow(window)');
    expect(show).toBeGreaterThan(-1);
    expect(cover).toBeGreaterThan(show);
    // React Native reads the window's size again once it is shown.
    expect(at(connect, 'Self.windowSizeDidChange(window)')).toBeGreaterThan(show);
  });

  it('tells React Native when the window scene changes size, on every supported iOS', () => {
    expect(src).toMatch(
      /@available\(iOS 26\.0, \*\)\s*func windowScene\(\s*_ windowScene: UIWindowScene,\s*didUpdateEffectiveGeometry/,
    );
    expect(src).toMatch(/func windowScene\(\s*_ windowScene: UIWindowScene,\s*didUpdate previousCoordinateSpace/);
    const post = functionBody(sceneDelegate, 'static func windowSizeDidChange(');
    // The notification React Native's dimensions module observes to read
    // the key window's size again, with the window's traits, as React
    // Native's own root view posts it.
    expect(post).toMatch(/name: NSNotification\.Name\.RCTUserInterfaceStyleDidChange,/);
    expect(post).toContain('RCTUserInterfaceStyleDidChangeNotificationTraitCollectionKey');
    expect(post).toContain('window.traitCollection');
  });

  it('never starts React Native or makes a root view of its own', () => {
    expect(src).not.toMatch(
      /startReactNative|RCTReactNativeFactory|view\(withModuleName|RCTRootView|createRootViewController\(/,
    );
  });

  it('on disconnection: dismisses what the root presents, then frees the root and both window owners', () => {
    const dismiss = at(disconnect, 'root.dismiss(animated: false)');
    const detach = at(disconnect, 'window?.rootViewController = nil');
    expect(dismiss).toBeGreaterThan(-1);
    expect(detach).toBeGreaterThan(dismiss);
    expect(disconnect).toMatch(/app\.window === window/);
    expect(disconnect).toMatch(/app\.window = nil/);
    expect(disconnect).toMatch(/(^|[^.\w])window = nil/);
  });

  it('opens nothing: no URL, no activity, no quick action, no state restoration', () => {
    expect(src).not.toMatch(
      /openURLContexts|userActivity|UserActivity|performActionFor|stateRestorationActivity|shortcutItem|requestSceneSession/,
    );
  });
});

describe('ScreenSecurityImpl: a window is covered from the moment it exists until the app is active', () => {
  const impl = read('..', 'modules', 'screen-security', 'ios', 'ScreenSecurityImpl.swift');
  const src = code(impl);
  const arm = functionBody(impl, 'static func activateSwitcherCover()');
  const show = functionBody(impl, 'static func showCover(');

  it('a new window can be covered before it is shown, from outside the module', () => {
    expect(src).toMatch(/@objc public static func coverNewWindow\(_ window: UIWindow\)/);
    expect(functionBody(impl, 'static func coverNewWindow(')).toMatch(/showCover\(on: window/);
  });

  it('the cover is drawn above every other view of its window', () => {
    expect(show).toMatch(/sheet\.layer\.zPosition = coverZPosition/);
    expect(src).toMatch(/static let coverZPosition: CGFloat = 1_000_000/);
  });

  it('a cover whose window went away does not count: it is dropped and the current window covered', () => {
    expect(show).toMatch(/if let current = cover \{/);
    expect(show).toMatch(/current\.window/);
    expect(show).toMatch(/current\.removeFromSuperview\(\)/);
  });

  it('the cover comes off when the app is active, and goes on at resignation and at every scene background', () => {
    expect(arm).toMatch(/UIApplication\.didBecomeActiveNotification[\s\S]*?hideCover\(\)/);
    expect(arm).toMatch(/UIApplication\.willResignActiveNotification[\s\S]*?showCover\(on: frontWindow\(\)/);
    // Synchronously on the posting thread, before the snapshot is taken.
    expect(arm).toMatch(/UIScene\.didEnterBackgroundNotification,\s*object: nil,\s*queue: nil/);
  });

  it('a scene that disconnects takes its cover with it', () => {
    expect(arm).toMatch(/UIScene\.didDisconnectNotification[\s\S]*?hideCover\(\)/);
  });
});

describe('AttachImpl: a pick or preview outlives no scene', () => {
  const impl = read('..', 'modules', 'attach', 'ios', 'AttachImpl.swift');
  const watch = functionBody(impl, 'func hostSceneDidDisconnect(');

  it('watches the scene that hosts what it presented', () => {
    expect(code(impl)).toMatch(/UIScene\.didDisconnectNotification/);
    expect(code(impl)).toMatch(/hostScene = host\.view\.window\?\.windowScene/);
    const preview = functionBody(impl, 'public func previewFile(');
    const watchScene = at(preview, 'self.watchHostScene(of: host)');
    expect(watchScene).toBeGreaterThan(-1);
    expect(at(preview, 'self.previewWorker.async')).toBeGreaterThan(watchScene);
    expect(preview).toContain('host.view.window?.windowScene === scene');
  });

  it('settles a pending pick once, as cancelled, clears busy, and closes a preview the way a dismissal does', () => {
    expect(watch).toMatch(/pickDelegate\?\.finish\(\.cancelled\)/);
    expect(watch).toMatch(/pickDelegate = nil/);
    expect(watch).toMatch(/guard let host = hostScene, host === scene/);
    expect(watch).toMatch(/if let operation = previewOperation\s*\{\s*operation\.sceneDisconnected = true\s*endPreview\(operation\)/);
    expect(watch).toMatch(/else if let operation = previewCleanup\s*\{\s*operation\.sceneDisconnected = true\s*dismissPreviewController\(operation\)/);
    const close = functionBody(impl, 'func close()');
    expect(close).toMatch(/onDismiss/);
    const end = functionBody(impl, 'func endPreview(');
    expect(end).toMatch(/!operation\.presenting \|\| operation\.sceneDisconnected/);
    const dismiss = functionBody(impl, 'func dismissPreviewController(');
    expect(dismiss).toMatch(/guard !operation\.sceneDisconnected[\s\S]*?removePreviewFile\(operation\)/);
  });
});

describe('the Xcode project: the scene delegate is compiled into the app only', () => {
  const pbxproj = read('Tacendum.xcodeproj', 'project.pbxproj');

  it('the app target compiles both delegates; the extension compiles neither', () => {
    const app = compiledBy(pbxproj, 'Tacendum');
    const nse = compiledBy(pbxproj, 'TacendumNSE');
    // Not vacuous: each target's phase resolves to the files it always had.
    expect(app).toContain('Tacendum/AppDelegate.swift');
    expect(nse).toContain('NotificationService.swift');
    expect(app).toContain('Tacendum/SceneDelegate.swift');
    expect(nse.filter(f => /SceneDelegate|AppDelegate/.test(f))).toEqual([]);
  });

  it('the file reference points at the file that exists', () => {
    expect(existsSync(join(IOS, 'Tacendum', 'SceneDelegate.swift'))).toBe(true);
  });

  it('the minimum iOS stays 15.1 and the app stays universal', () => {
    const targets = [...pbxproj.matchAll(/IPHONEOS_DEPLOYMENT_TARGET = ([^;]+);/g)];
    expect(targets.length).toBeGreaterThan(0);
    for (const m of targets) expect(m[1]).toBe('15.1');
    const families = [...pbxproj.matchAll(/TARGETED_DEVICE_FAMILY = ([^;]+);/g)];
    expect(families.length).toBeGreaterThan(0);
    for (const m of families) expect(m[1]).toBe('"1,2"');
  });
});
