import React
import ScreenSecurity
import UIKit

/**
 * Shows the app's one React root in the window of a connected application
 * scene.
 *
 * An app built with the current iOS SDK must use the UIKit scene life cycle
 * to launch. Info.plist declares one scene configuration, for the application
 * role, naming this class, with multiple scenes off. React Native has already
 * started in AppDelegate's didFinishLaunching, at process launch; a launch in
 * the background (a VoIP push) may connect no scene at all. This delegate
 * never starts React Native: on connection it puts the root view controller
 * React Native created into a new window of that scene and shows it; on
 * disconnection it takes the controller out of the window and lets the
 * window go, so the next scene to connect shows the same root. One React
 * root and one JavaScript runtime per process, however often a scene comes
 * and goes.
 *
 * The app opens no URL, continues no user activity, offers no quick action
 * and restores no state, so none of those callbacks is implemented.
 * Foreground and background handling stays on the UIApplication
 * notifications, which UIKit still posts under scenes.
 */
class SceneDelegate: UIResponder, UIWindowSceneDelegate {
  var window: UIWindow?

  func scene(
    _ scene: UIScene,
    willConnectTo session: UISceneSession,
    options connectionOptions: UIScene.ConnectionOptions
  ) {
    // The application role only. Info.plist configures no other, and this
    // guard is what keeps a scene of any other role (an external display)
    // from taking the root.
    guard let windowScene = scene as? UIWindowScene,
          session.role == .windowApplication,
          let app = UIApplication.shared.delegate as? AppDelegate,
          let root = app.reactNativeDelegate?.rootViewController
    else { return }
    let window = UIWindow(windowScene: windowScene)
    window.rootViewController = root
    self.window = window
    app.window = window
    window.makeKeyAndVisible()
    // Covered until the app is active: a scene can connect and go to the
    // background without ever becoming active, and the app switcher must not
    // show the root's content then either. After makeKeyAndVisible, which
    // installs the root's view above anything already in the window, and in
    // the same call, so before any frame of the window is drawn.
    ScreenSecurityImpl.coverNewWindow(window)
    Self.windowSizeDidChange(window)
    // A scene connected by a tap on a notification carries the response; the
    // notification center may deliver the same tap too. Both go to the app
    // delegate's one handler, which records a tap once.
    if let response = connectionOptions.notificationResponse {
      app.handleNotificationResponse(response)
    }
  }

  @available(iOS 26.0, *)
  func windowScene(
    _ windowScene: UIWindowScene,
    didUpdateEffectiveGeometry previousEffectiveGeometry: UIWindowScene.Geometry
  ) {
    if let window = window { Self.windowSizeDidChange(window) }
  }

  // Before iOS 26 UIKit reports geometry changes through this callback.
  func windowScene(
    _ windowScene: UIWindowScene,
    didUpdate previousCoordinateSpace: UICoordinateSpace,
    interfaceOrientation previousInterfaceOrientation: UIInterfaceOrientation,
    traitCollection previousTraitCollection: UITraitCollection
  ) {
    if let window = window { Self.windowSizeDidChange(window) }
  }

  func sceneDidDisconnect(_ scene: UIScene) {
    // What the root presents (a document picker, a preview, a share sheet)
    // belongs to this scene's window and goes with it, dismissed before the
    // root leaves the window. The root view controller itself stays, free
    // for the window of the next scene that connects.
    if let root = window?.rootViewController, root.presentedViewController != nil {
      root.dismiss(animated: false)
    }
    window?.rootViewController = nil
    if let app = UIApplication.shared.delegate as? AppDelegate,
       app.window === window {
      app.window = nil
    }
    window = nil
  }

  /// React Native's dimensions module reads the key window's size again when
  /// this notification is posted; it is the one React Native's own root view
  /// posts when its traits change, with the same trait collection key. Without
  /// it a resize that keeps the orientation and the size class (an iPad
  /// window) would leave the JavaScript window size stale.
  private static func windowSizeDidChange(_ window: UIWindow) {
    NotificationCenter.default.post(
      name: NSNotification.Name.RCTUserInterfaceStyleDidChange,
      object: window,
      userInfo: [RCTUserInterfaceStyleDidChangeNotificationTraitCollectionKey: window.traitCollection]
    )
  }
}
