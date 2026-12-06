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
 * the brand mark (the app icon's speech bubbles, each 20 tall) at the quarter
 * line — the same composition the loading frame, the lock screen and the
 * launch storyboard hold, so every cover of the app is the same image. It is
 * light or dark as the window it covers is: the app's own appearance.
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

  // The default theme’s paperGround and pine, in light and dark.
  private static let paperGroundLight = UIColor(
    red: 0xFF / 255.0, green: 0xFF / 255.0, blue: 0xFF / 255.0, alpha: 1
  )
  private static let pineLight = UIColor(
    red: 0x24 / 255.0, green: 0x50 / 255.0, blue: 0xC8 / 255.0, alpha: 1
  )
  private static let paperGroundDark = UIColor(
    red: 0x0F / 255.0, green: 0x13 / 255.0, blue: 0x1B / 255.0, alpha: 1
  )
  private static let pineDark = UIColor(
    red: 0x8A / 255.0, green: 0xA9 / 255.0, blue: 0xFF / 255.0, alpha: 1
  )

  /** Whether the cover over `window` is dark: the appearance the app shows
   * there. The app sets its light or dark choice on its windows as an
   * override (appearance.ts); with none set, the window follows the phone.
   * A window opened after the override was set, an alert's, carries none of
   * its own, so an override on another window of the same scene comes
   * first. */
  private static func drawsDark(_ window: UIWindow) -> Bool {
    let chosen = window.windowScene?.windows
      .map { $0.overrideUserInterfaceStyle }
      .first { $0 != .unspecified }
    return (chosen ?? window.traitCollection.userInterfaceStyle) == .dark
  }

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
    let dark = drawsDark(window)
    let pine = dark ? pineDark : pineLight
    let sheet = UIView(frame: window.bounds)
    sheet.backgroundColor = dark ? paperGroundDark : paperGroundLight
    sheet.autoresizingMask = [.flexibleWidth, .flexibleHeight]
    // Drawn above every other view of the window, including a presentation
    // UIKit adds after the cover went up.
    sheet.layer.zPosition = coverZPosition

    // Two speech bubbles, the app icon's paths in their own units (a bubble
    // 200 tall, the mark's box 624 x 518 from (200, 300)) scaled to a bubble
    // 20 tall, as BrandMark.tsx draws them at the lock screen's size, the
    // mark's top at the quarter line of the screen: the outlined bubble opens
    // at upper left, then the filled reply answers at lower right, each with
    // its tail. The sheet is rebuilt on every resignation, so the frame math
    // needs no rotation handling.
    let unit: CGFloat = 20 / 200
    let mark = UIView(
      frame: CGRect(
        x: (sheet.bounds.width - 624 * unit) / 2,
        y: sheet.bounds.height * 0.25,
        width: 624 * unit,
        height: 518 * unit
      ))
    mark.autoresizingMask = [
      .flexibleLeftMargin, .flexibleRightMargin, .flexibleBottomMargin,
    ]

    // A bubble's body: a box with a half circle at each end.
    func bubble(_ box: CGRect) -> UIBezierPath {
      let r = box.height / 2
      let path = UIBezierPath()
      path.move(to: CGPoint(x: box.minX + r, y: box.minY))
      path.addArc(
        withCenter: CGPoint(x: box.maxX - r, y: box.midY), radius: r,
        startAngle: -CGFloat.pi / 2, endAngle: CGFloat.pi / 2, clockwise: true)
      path.addArc(
        withCenter: CGPoint(x: box.minX + r, y: box.midY), radius: r,
        startAngle: CGFloat.pi / 2, endAngle: CGFloat.pi * 3 / 2, clockwise: true)
      path.close()
      return path
    }
    // A tail: two straight sides and a rounded tip.
    func tail(_ p: [CGPoint]) -> UIBezierPath {
      let path = UIBezierPath()
      path.move(to: p[0])
      path.addLine(to: p[1])
      path.addLine(to: p[2])
      path.addQuadCurve(to: p[4], controlPoint: p[3])
      path.close()
      return path
    }

    // The outlined bubble is a ring: its inner outline, filled even-odd,
    // leaves the inside clear.
    let ring = bubble(CGRect(x: 200, y: 300, width: 500, height: 200))
    ring.append(bubble(CGRect(x: 244, y: 344, width: 412, height: 112)))
    let openingTail = tail([
      CGPoint(x: 292, y: 488), CGPoint(x: 404, y: 498), CGPoint(x: 262, y: 574),
      CGPoint(x: 242, y: 584), CGPoint(x: 246, y: 562),
    ])
    let answer = bubble(CGRect(x: 324, y: 532, width: 500, height: 200))
    answer.append(tail([
      CGPoint(x: 632, y: 732), CGPoint(x: 724, y: 732), CGPoint(x: 766, y: 808),
      CGPoint(x: 772, y: 822), CGPoint(x: 758, y: 816),
    ]))

    let toMark = CGAffineTransform(scaleX: unit, y: unit).translatedBy(x: -200, y: -300)
    let shapes: [(UIBezierPath, CAShapeLayerFillRule)] = [
      (ring, .evenOdd), (openingTail, .nonZero), (answer, .nonZero),
    ]
    for (path, rule) in shapes {
      path.apply(toMark)
      let shape = CAShapeLayer()
      shape.frame = mark.bounds
      shape.path = path.cgPath
      shape.fillRule = rule
      shape.fillColor = pine.cgColor
      mark.layer.addSublayer(shape)
    }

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
