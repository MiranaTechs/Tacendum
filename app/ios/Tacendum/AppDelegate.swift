import TacendumCall
import UIKit
import UserNotifications
import React
import React_RCTAppDelegate
import ReactAppDependencyProvider

@main
class AppDelegate: UIResponder, UIApplicationDelegate, UNUserNotificationCenterDelegate {
  /// The window of the connected scene, set by SceneDelegate; nil while no
  /// scene is connected. Kept for code that finds the window through the app
  /// delegate.
  var window: UIWindow?

  var reactNativeDelegate: ReactNativeDelegate?
  var reactNativeFactory: RCTReactNativeFactory?

  func application(
    _ application: UIApplication,
    didFinishLaunchingWithOptions launchOptions: [UIApplication.LaunchOptionsKey: Any]? = nil
  ) -> Bool {
    let delegate = ReactNativeDelegate()
    let factory = RCTReactNativeFactory(delegate: delegate)
    delegate.dependencyProvider = RCTAppDependencyProvider()

    reactNativeDelegate = delegate
    reactNativeFactory = factory

    // Foreground banners are suppressed BY POLICY, not by accident. With no
    // delegate, iOS presents a remote notification with its original alert
    // options even while the app is frontmost — so a message that raced a
    // reconnect could banner over the very conversation it belongs to. The
    // socket delivers everything the person is looking at; notifications are
    // for the phone in the pocket.
    UNUserNotificationCenter.current().delegate = self

    // React Native starts HERE, once, at process launch, and not when a
    // window appears. The app uses the scene life cycle (Info.plist), so
    // windows belong to scenes, and a launch in the background (a VoIP push)
    // may connect no scene at all; the call and messaging code must run all
    // the same (the root SafeAreaProvider has initial metrics for that,
    // App.tsx). With no window, startReactNative creates the root view and
    // its controller (ReactNativeDelegate holds the controller) and only
    // skips showing them. SceneDelegate shows that one controller in the
    // window of an application scene when one connects, so there is one root
    // and one JavaScript runtime however often a scene comes and goes.
    factory.startReactNative(
      withModuleName: "Tacendum",
      in: nil,
      launchOptions: launchOptions
    )

    return true
  }

  /**
   * UIApplicationDelegate receives the APNs token for message alerts and
   * passes it to the calling module as lowercase hex for push registration.
   * This token is separate from the PushKit token for incoming calls.
   */
  func application(
    _ application: UIApplication,
    didRegisterForRemoteNotificationsWithDeviceToken deviceToken: Data
  ) {
    let hex = deviceToken.map { String(format: "%02x", $0) }.joined()
    // Log only the token length so debug diagnostics never expose its value.
    #if DEBUG
    NSLog("[push] APNs alert token issued (%d hex chars)", hex.count)
    #endif
    TacendumCallImpl.shared.setAlertToken(hex)
  }

  func userNotificationCenter(
    _ center: UNUserNotificationCenter,
    willPresent notification: UNNotification,
    withCompletionHandler completionHandler: @escaping (UNNotificationPresentationOptions) -> Void
  ) {
    // Nothing. Not even the badge — the app recomputes it from the database
    // on every transition, and the number it computes is the true one.
    completionHandler([])
  }

  /**
   * A banner tap becomes a NAVIGATION INTENT: the
   * notification's `threadIdentifier` — a bare row key the NSE minted from
   * the address the decrypt succeeded against (`push.from`, or `g/` plus
   * the room id) — written to the shared container for the JS router to
   * redeem AFTER the app's own unlock has ruled (app/src/pushnav.ts).
   *
   * WHY A FILE AND NOT A URL: navigation rides notification identifiers
   * and in-process plumbing ONLY. No URL scheme, no deep link, no Linking
   * surface — the bare-id guardrail covers every entry surface, and the
   * URL-types key stays absent from both Info.plists (each absence pinned
   * by jest, push.tapnav.test.ts).
   *
   * WHAT CROSSES, EXACTLY: a row key and a timestamp. Never the payload
   * mirror, never a rendered line, never a name — what waits on disk while
   * the lock screen stands names nobody and quotes nothing. The redemption
   * is duress-aware BY PLACEMENT, not by cleverness: this path ends at the
   * write; the app then launches or foregrounds through its ordinary flow
   * — lock.ts's verdict included, which this file cannot see and must
   * never anticipate — and pushnav.ts consumes the intent only where a
   * REAL workspace already opened (the decoy arm discards it unread). A
   * tap can therefore never widen what any verdict shows; it only chooses
   * which already-permitted screen appears first.
   *
   * ONLY the platform's default tap action is honoured. No category is
   * registered anywhere in this app — an Approve button
   * that works while the app claims to be locked is an authorization
   * surface the lock says does not exist, because device unlock cannot
   * distinguish the duress passcode — so a non-default action identifier
   * here is a foreign shape and is deliberately ignored.
   */
  func userNotificationCenter(
    _ center: UNUserNotificationCenter,
    didReceive response: UNNotificationResponse,
    withCompletionHandler completionHandler: @escaping () -> Void
  ) {
    handleNotificationResponse(response)
    completionHandler()
  }

  /// Responses already handled in this process, by identity.
  private var recordedResponses = Set<String>()
  private let recordedResponsesLock = NSLock()

  /**
   * The one handler for a notification tap. Called by the notification
   * center callback above and by SceneDelegate with the response a scene was
   * connected for: under the scene life cycle a tap that launches the app can
   * arrive through both, and either alone must be enough.
   *
   * A response is recorded once per process, by its identity (the request,
   * its delivery date, the action): the second delivery of the same tap
   * writes nothing, so it can neither duplicate the intent nor rewrite one
   * the JavaScript router has already consumed. Only the platform's default
   * tap counts, as the comment above says.
   */
  func handleNotificationResponse(_ response: UNNotificationResponse) {
    guard response.actionIdentifier == UNNotificationDefaultActionIdentifier
    else { return }
    let key = [
      response.notification.request.identifier,
      String(response.notification.date.timeIntervalSince1970),
      response.actionIdentifier,
    ].joined(separator: "|")
    recordedResponsesLock.lock()
    let first = recordedResponses.insert(key).inserted
    recordedResponsesLock.unlock()
    guard first else { return }
    Self.recordPendingNav(
      thread: response.notification.request.content.threadIdentifier
    )
  }

  /// Mirrors `SharedContainer.appGroupIdentifier` (tacendum-crypto), which
  /// this target sees only across the pod boundary; the literal is pinned
  /// against that file by jest exactly as `coalesce-counts` is pinned
  /// across its two languages.
  private static let appGroupIdentifier = "group.com.miranatechnologies.tacendum"

  /// One line on disk: "<unix-ms> <threadIdentifier>", under the
  /// shared-state conventions TacendumCryptoImpl owns — same directory,
  /// same protection class, atomic write. The shape guard accepts the two
  /// shapes the NSE mints — a bare 26-char id, or "g/" plus one — and
  /// drops everything else (CollapseCounter's key launder), so a
  /// notification this app did not thread navigates nowhere: the generic
  /// banner of a locked or degraded phone carries no threadIdentifier and
  /// writes no intent. Failures are silent by design — a lost tap costs
  /// one navigation, and the app still opens exactly where it opens today.
  private static func recordPendingNav(thread: String) {
    let key = thread.hasPrefix("g/") ? String(thread.dropFirst(2)) : thread
    guard key.count == 26,
          key.allSatisfy({ $0.isASCII && ($0.isLetter || $0.isNumber) })
    else { return }
    guard let root = FileManager.default.containerURL(
      forSecurityApplicationGroupIdentifier: appGroupIdentifier
    ) else { return }
    let dir = root.appendingPathComponent("tacendum-shared", isDirectory: true)
    try? FileManager.default.createDirectory(
      at: dir,
      withIntermediateDirectories: true,
      attributes: [.protectionKey: FileProtectionType.completeUntilFirstUserAuthentication]
    )
    let url = dir.appendingPathComponent("pending-nav", isDirectory: false)
    let line = "\(Int(Date().timeIntervalSince1970 * 1000)) \(thread)"
    try? Data(line.utf8).write(
      to: url,
      options: [.atomic, .completeFileProtectionUntilFirstUserAuthentication]
    )
  }

  func application(
    _ application: UIApplication,
    didFailToRegisterForRemoteNotificationsWithError error: Error
  ) {
    // Messages still arrive over the socket when APNs registration fails.
    // Only debug builds log the error because it can identify the device.
    #if DEBUG
    NSLog("[push] APNs registration FAILED: %@", error.localizedDescription)
    #endif
    TacendumCallImpl.shared.setAlertToken("")
  }
}

class ReactNativeDelegate: RCTDefaultReactNativeFactoryDelegate {
  /// The controller of the app's one React root view, created once when React
  /// Native starts. Holding it here keeps the root view, and the React surface
  /// it runs, alive while no window shows it.
  private(set) var rootViewController: UIViewController?

  override func createRootViewController() -> UIViewController {
    let controller = super.createRootViewController()
    rootViewController = controller
    return controller
  }

  /// The root view's ground is what shows between the launch frame and the
  /// first screen React draws. It takes the launch frame's own colour set,
  /// LaunchGround, so a dark phone shows one dark ground from launch to the
  /// first screen rather than a moment of the system's black. Without the
  /// colour set it keeps the system background React Native gives it.
  override func customize(_ rootView: RCTRootView) {
    super.customize(rootView)
    rootView.backgroundColor = UIColor(named: "LaunchGround") ?? .systemBackground
  }

  override func sourceURL(for bridge: RCTBridge) -> URL? {
    self.bundleURL()
  }

  override func bundleURL() -> URL? {
#if DEBUG
    RCTBundleURLProvider.sharedSettings().jsBundleURL(forBundleRoot: "index")
#else
    Bundle.main.url(forResource: "main", withExtension: "jsbundle")
#endif
  }
}
