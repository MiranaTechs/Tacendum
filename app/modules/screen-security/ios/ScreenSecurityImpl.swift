import UIKit

/**
 * Screen security, formal route only. iOS provides no way to BLOCK a
 * screenshot (and Apple DTS has ruled the `isSecureTextEntry` wrapping trick
 * an unsupported side effect, App Review Guideline 2.5.1), so this class does
 * the three things the platform supports:
 *
 *  1. reports `UIScreen.isCaptured` changes (recording / AirPlay / mirroring)
 *     so JS can blank live content while capture is running;
 *  2. reports `userDidTakeScreenshotNotification` so the conversation can
 *     disclose the screenshot after the fact;
 *  3. covers the key window the moment the app resigns active — before the
 *     OS takes the app-switcher snapshot — hardening the JS-side overlay in
 *     App.tsx, which cannot run until the bundle is live.
 *
 * The cover mirrors the JS `privacy-overlay`: opaque paperGround sheet with
 * the brand mark (the app icon's proportions, bar height 20) at the quarter
 * line — the same composition the loading frame, the lock screen and the
 * launch storyboard hold, so every cover of the app is the same image.
 */
@objc(ScreenSecurityImpl)
public final class ScreenSecurityImpl: NSObject {
  @objc public static let shared = ScreenSecurityImpl()

  private var observing = false
  private var onCapturedChanged: ((Bool) -> Void)?
  private var onScreenshot: (() -> Void)?

  /** Every screen this app's scenes actually sit on. The deprecated
   * main-screen singleton is retired from every connected-scene beat
   * (one no-scene fallback
   * survives in isCapturedNow): under Stage Manager / an external display
   * "main" stops naming the screen the app is on — the screens that matter
   * for capture are exactly the ones hosting a connected scene. Main-thread
   * only, like every caller of it here (the .mm dispatches `getIsCaptured`
   * to main; the notifications arrive on main). */
  private static func connectedScreens() -> [UIScreen] {
    var screens: [UIScreen] = []
    for scene in UIApplication.shared.connectedScenes {
      guard let windowScene = scene as? UIWindowScene else { continue }
      if !screens.contains(where: { $0 === windowScene.screen }) {
        screens.append(windowScene.screen)
      }
    }
    return screens
  }

  /**
   * Treat capture on any connected screen as capture of the app. With no
   * scene connected, read the main screen so a recording already in progress
   * is detected before the app shows content, even without a change event.
   */
  @objc public static func isCapturedNow() -> Bool {
    let screens = connectedScreens()
    if screens.isEmpty {
      return UIScreen.main.isCaptured
    }
    return screens.contains { $0.isCaptured }
  }

  /** Bind (or rebind, after a dev reload) the JS event sinks and start
   * observing. Observation itself is armed once; sinks swap freely. */
  @objc public func start(
    onCapturedChanged: @escaping (Bool) -> Void,
    onScreenshot: @escaping () -> Void
  ) {
    DispatchQueue.main.async {
      self.onCapturedChanged = onCapturedChanged
      self.onScreenshot = onScreenshot
      guard !self.observing else { return }
      self.observing = true
      let center = NotificationCenter.default
      center.addObserver(
        self,
        selector: #selector(self.capturedDidChange),
        name: UIScreen.capturedDidChangeNotification,
        object: nil
      )
      center.addObserver(
        self,
        selector: #selector(self.didTakeScreenshot),
        name: UIApplication.userDidTakeScreenshotNotification,
        object: nil
      )
      center.addObserver(
        self,
        selector: #selector(self.sceneWillConnect),
        name: UIScene.willConnectNotification,
        object: nil
      )
    }
  }

  /** Drop the JS sinks (module invalidate — reload/shutdown). Observation
   * stays armed; the next start() rebinds. Main-thread only, like start(). */
  @objc public func stop() {
    onCapturedChanged = nil
    onScreenshot = nil
  }

  @objc private func capturedDidChange() {
    // Recomputed over the connected scenes rather than read off the
    // notification's screen object: JS holds ONE boolean, and it must agree
    // with what `getIsCaptured` would answer at the same moment.
    onCapturedChanged?(Self.isCapturedNow())
  }

  @objc private func didTakeScreenshot() {
    onScreenshot?()
  }

  /** The first scene can connect AFTER JS seeded from the no-scene
   * fallback (the cold-start beat isCapturedNow documents). Recompute over
   * what just became the authoritative scenes path and push it, so the JS
   * boolean converges even if the seed raced. willConnect, not
   * didActivate: it fires exactly once per scene connection — the precise
   * beat connectedScreens() gains a member — whereas didActivate re-fires
   * on every foreground pass; a capture change after connection is owned
   * by capturedDidChange above. Arrives on the main thread, like every
   * scene-lifecycle notification. */
  @objc private func sceneWillConnect() {
    onCapturedChanged?(Self.isCapturedNow())
  }

  // MARK: - App-switcher cover

  private static var cover: UIView?
  private static var coverArmed = false

  /** Called from ObjC +load: registers lifecycle observers only. All UIKit
   * work waits for the notifications, which arrive on the main thread. */
  @objc public static func activateSwitcherCover() {
    guard !coverArmed else { return }
    coverArmed = true
    let center = NotificationCenter.default
    center.addObserver(
      forName: UIApplication.willResignActiveNotification,
      object: nil,
      queue: .main
    ) { _ in showCover(on: frontWindow()) }
    center.addObserver(
      forName: UIApplication.didBecomeActiveNotification,
      object: nil,
      queue: .main
    ) { _ in hideCover() }
    // A scene going to the background is snapshotted for the app switcher.
    // Its window is covered then as well, synchronously on the posting
    // thread, whether or not the app resigned active first: a scene can
    // connect and go to the background without ever becoming active.
    center.addObserver(
      forName: UIScene.didEnterBackgroundNotification,
      object: nil,
      queue: nil
    ) { note in showCover(on: (note.object as? UIWindowScene).flatMap(sceneWindow)) }
    // A scene that disconnects takes its window, and the cover on it, along.
    center.addObserver(
      forName: UIScene.didDisconnectNotification,
      object: nil,
      queue: nil
    ) { note in
      guard let current = cover else { return }
      if let window = current.window, window.windowScene !== (note.object as? UIScene) {
        return
      }
      hideCover()
    }
  }

  /** Covers a window a scene delegate has just created, before it is first
   * shown. The cover stays until the app becomes active, like the one put up
   * at resignation, so a scene that connects without becoming active is never
   * snapshotted uncovered. At an ordinary launch the app becomes active at
   * once and the cover comes off; it is the bare paper ground, the launch
   * screen's own, so the boot frame's mark still arrives the way it always
   * has. Main thread only. */
  @objc public static func coverNewWindow(_ window: UIWindow) {
    showCover(on: window, mark: false)
  }

  private static let coverZPosition: CGFloat = 1_000_000

  // theme.ts: paperGround #FFFFFF, pine #0E6B45.
  private static let paperGround = UIColor(
    red: 0xFF / 255.0, green: 0xFF / 255.0, blue: 0xFF / 255.0, alpha: 1
  )
  private static let pine = UIColor(
    red: 0x0E / 255.0, green: 0x6B / 255.0, blue: 0x45 / 255.0, alpha: 1
  )

  /** Covers `target`. A cover already on that window stays (one covers it);
   * a cover on another window, or on none (its scene disconnected), no
   * longer counts and is dropped first. */
  private static func showCover(on target: UIWindow?, mark withMark: Bool = true) {
    if let current = cover {
      if let window = current.window, target == nil || window === target { return }
      current.removeFromSuperview()
      cover = nil
    }
    guard let window = target else { return }
    // The keyboard lives in its own system window ABOVE this one, and the
    // app-switcher snapshot includes it — with the QuickType bar echoing the
    // words just typed into a private message. Tear it down before the OS
    // renders the card. Cost: transient resignations (Face ID, permission
    // alerts) also drop keyboard focus; the person re-taps the composer.
    window.endEditing(true)
    let sheet = UIView(frame: window.bounds)
    sheet.backgroundColor = paperGround
    sheet.autoresizingMask = [.flexibleWidth, .flexibleHeight]
    // Drawn above every other view of the window, including a presentation
    // UIKit adds after the cover went up.
    sheet.layer.zPosition = coverZPosition

    // Two turns of a conversation in the app icon's proportions, bar height
    // 20, the mark's top at the quarter line of the screen: the outlined
    // incoming bar opens at upper left, then the solid reply answers at lower
    // right, the order BrandMark.tsx and the app icon draw. The sheet is
    // rebuilt on every resignation, so the frame math needs no rotation
    // handling.
    let size: CGFloat = 20
    let markWidth = (1.545 + 2.955) * size
    let mark = UIView(
      frame: CGRect(
        x: (sheet.bounds.width - markWidth) / 2,
        y: sheet.bounds.height * 0.25,
        width: markWidth,
        height: (2 + 0.227) * size
      ))
    mark.autoresizingMask = [
      .flexibleLeftMargin, .flexibleRightMargin, .flexibleBottomMargin,
    ]

    let outlined = UIView(
      frame: CGRect(x: 0, y: 0, width: 2.795 * size, height: size))
    outlined.backgroundColor = .clear
    outlined.layer.borderColor = pine.cgColor
    outlined.layer.borderWidth = 0.33 * size
    outlined.layer.cornerRadius = size / 2
    mark.addSubview(outlined)

    let solid = UIView(
      frame: CGRect(
        x: 1.545 * size, y: (1 + 0.227) * size, width: 2.955 * size,
        height: size
      ))
    solid.backgroundColor = pine
    solid.layer.cornerRadius = size / 2
    mark.addSubview(solid)

    if withMark { sheet.addSubview(mark) }
    window.addSubview(sheet)
    cover = sheet
  }

  private static func hideCover() {
    cover?.removeFromSuperview()
    cover = nil
  }

  private static func frontWindow() -> UIWindow? {
    for scene in UIApplication.shared.connectedScenes {
      guard let windowScene = scene as? UIWindowScene else { continue }
      if let window = sceneWindow(windowScene) { return window }
    }
    // The app delegate's window is the connected scene's window (SceneDelegate
    // sets it), so with no scene connected this is nil too and there is
    // nothing on screen to cover.
    return UIApplication.shared.delegate?.window ?? nil
  }

  /** The window a scene shows: its key window, else its first. */
  private static func sceneWindow(_ windowScene: UIWindowScene) -> UIWindow? {
    windowScene.windows.first(where: { $0.isKeyWindow }) ?? windowScene.windows.first
  }
}
