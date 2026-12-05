import CoreLocation
import Darwin
import Foundation
import QuickLook
import UIKit
import UniformTypeIdentifiers

/**
 * The native halves of attaching beyond photos.
 *
 * One presentation at a time, enforced with a `busy` rejection rather than a
 * queue: these are user-initiated surfaces, and a queued second picker
 * appearing after the first dismisses is a surprise, not a service.
 *
 * Every completion path resolves or rejects EXACTLY once — delegates hold the
 * completion and nil it on first use, because UIKit is allowed to call
 * `documentPicker(_:didPickDocumentsAt:)` and `documentPickerWasCancelled(_:)`
 * in surprising orders across OS versions.
 */
@objc(AttachImpl)
public final class AttachImpl: NSObject {
  @objc public static let shared = AttachImpl()

  private var pickDelegate: PickDelegate?
  private var previewOperation: PreviewOperation?
  private var previewCleanup: PreviewOperation?
  private var sweptPreviewLeftovers = false
  private let previewWorker = DispatchQueue(label: "tacendum.attach.preview", qos: .userInitiated)
  private let photoWorker = DispatchQueue(label: "tacendum.attach.photo", qos: .utility)
  private var processBeganAt: Double?
  private var locationOneShot: LocationOneShot?
  /// The scene whose window hosts the pick or the preview presented now.
  private weak var hostScene: UIScene?
  private var watchingScenes = false

  /// Remembers the scene that hosts a presentation, and watches scenes go.
  /// Main thread only, like every caller.
  private func watchHostScene(of host: UIViewController) {
    hostScene = host.view.window?.windowScene
    guard !watchingScenes else { return }
    watchingScenes = true
    NotificationCenter.default.addObserver(
      forName: UIScene.didDisconnectNotification, object: nil, queue: nil
    ) { [weak self] note in
      guard let scene = note.object as? UIScene else { return }
      self?.hostSceneDidDisconnect(scene)
    }
  }

  /// The scene hosting a pick or a preview went away with its window. The
  /// pick settles once, as cancelled (a dismissal tells its delegate
  /// nothing), and the busy state clears; an open preview closes through the
  /// path a dismissal takes, which deletes its decrypted file.
  private func hostSceneDidDisconnect(_ scene: UIScene) {
    guard let host = hostScene, host === scene else { return }
    hostScene = nil
    pickDelegate?.finish(.cancelled)
    pickDelegate = nil
    if let operation = previewOperation {
      operation.sceneDisconnected = true
      endPreview(operation)
    } else if let operation = previewCleanup {
      operation.sceneDisconnected = true
      dismissPreviewController(operation)
    }
  }

  /// Where a preview's decrypted bytes live, for exactly as long as the
  /// preview does.
  private static var previewDir: URL {
    FileManager.default.temporaryDirectory
      .appendingPathComponent("tacendum-preview", isDirectory: true)
  }

  /**
   * Delete anything a previous run left behind.
   *
   * The dismissal cleanup cannot fire if the app is FORCE-KILLED mid-preview
   * — plaintext would then sit in tmp until iOS felt like purging it, which
   * is a promise this app does not get to make. Called at module init, so
   * every launch starts with an empty directory.
   */
  @objc public func sweepPreviewLeftovers(_ processBeganAt: Double) {
    DispatchQueue.main.async {
      self.processBeganAt = processBeganAt
      self.sweepPickedPhotoLeftovers(createdBefore: processBeganAt)
      guard !self.sweptPreviewLeftovers,
            self.previewOperation == nil, self.previewCleanup == nil else { return }
      self.sweptPreviewLeftovers = true
      self.previewWorker.async { try? FileManager.default.removeItem(at: Self.previewDir) }
    }
  }

  /// Resolves once the file is gone, or when the URL names nothing this app
  /// may remove. Rejects when a picker copy it owns could not be removed.
  @objc public func releasePickedPhoto(
    _ uri: String, resolve: @escaping () -> Void, reject: @escaping (String, String) -> Void
  ) {
    photoWorker.async {
      let outcome = URL(string: uri).map { Self.unlinkPickedPhoto($0) } ?? .notOwned
      if case .failed = outcome {
        reject("release_failed", "the picked photo's copy could not be removed")
      } else {
        resolve()
      }
    }
  }

  /// `completion` runs on the photo worker with false when the directory
  /// could not be read or a matching file could not be removed.
  private func sweepPickedPhotoLeftovers(
    createdBefore: Double, completion: ((Bool) -> Void)? = nil
  ) {
    photoWorker.async {
      let root = FileManager.default.temporaryDirectory.resolvingSymlinksInPath()
      guard let files = try? FileManager.default.contentsOfDirectory(atPath: root.path) else {
        completion?(false)
        return
      }
      var removedAll = true
      for name in files {
        if case .failed = Self.unlinkPickedPhoto(root.appendingPathComponent(name), createdBefore: createdBefore) {
          removedAll = false
        }
      }
      completion?(removedAll)
    }
  }

  private enum PickedPhotoRelease {
    /// Not a picker copy this app may remove: wrong place, name, kind or age.
    case notOwned
    case absent
    case removed
    case failed
  }

  /// Picker ownership is by place and name form, not a creation record.
  /// Never resolve the leaf or follow a link. The picker writes an uppercase
  /// version-4 UUID with one of these extensions directly in the app temp root.
  /// A sweep only takes previous-process files: presentation can end before
  /// the provider's write or the QR scanner's read in this process finishes.
  private static func unlinkPickedPhoto(_ url: URL, createdBefore: Double? = nil) -> PickedPhotoRelease {
    guard url.isFileURL, url.host?.isEmpty != false, url.user == nil,
          url.password == nil, url.port == nil, url.query == nil, url.fragment == nil else { return .notOwned }
    let temp = FileManager.default.temporaryDirectory.standardizedFileURL
    let root = temp.resolvingSymlinksInPath()
    let parent = url.deletingLastPathComponent()
    let stem = url.deletingPathExtension().lastPathComponent
    guard parent.path == temp.path || parent.path == root.path,
          parent.resolvingSymlinksInPath().path == root.path,
          ["jpg", "png", "gif"].contains(url.pathExtension),
          UUID(uuidString: stem)?.uuidString == stem,
          stem.utf8.dropFirst(14).first == 52 else { return .notOwned }

    let path = root.appendingPathComponent(url.lastPathComponent).path
    var before = stat()
    guard lstat(path, &before) == 0 else { return errno == ENOENT ? .absent : .failed }
    guard (before.st_mode & mode_t(S_IFMT)) == mode_t(S_IFREG), before.st_nlink == 1 else { return .notOwned }
    if let createdBefore {
      let created = Double(before.st_birthtimespec.tv_sec) + Double(before.st_birthtimespec.tv_nsec) / 1e9
      guard created > 0, created < createdBefore else { return .notOwned }
    }
    var current = stat()
    guard lstat(path, &current) == 0 else { return errno == ENOENT ? .absent : .failed }
    guard (current.st_mode & mode_t(S_IFMT)) == mode_t(S_IFREG),
          current.st_nlink == 1, before.st_dev == current.st_dev,
          before.st_ino == current.st_ino,
          before.st_birthtimespec.tv_sec == current.st_birthtimespec.tv_sec,
          before.st_birthtimespec.tv_nsec == current.st_birthtimespec.tv_nsec else { return .notOwned }
    guard unlink(path) == 0 else { return errno == ENOENT ? .absent : .failed }
    return .removed
  }

  // MARK: - document pick

  @objc public func pickDocument(
    _ maxBytes: Double,
    resolve: @escaping ([String: Any]?) -> Void,
    reject: @escaping (String, String) -> Void
  ) {
    DispatchQueue.main.async {
      guard self.pickDelegate == nil,
            self.previewOperation == nil, self.previewCleanup == nil else {
        reject("busy", "another picker or preview is already presented")
        return
      }
      guard let host = Self.topViewController() else {
        reject("no_ui", "no view controller to present from")
        return
      }
      let picker = UIDocumentPickerViewController(forOpeningContentTypes: [.item], asCopy: true)
      // asCopy: true — the system copies into our sandbox, so there is no
      // security-scoped bookmark to hold and nothing of ours ever touches
      // the provider's URL after this call.
      let delegate = PickDelegate(maxBytes: Int(maxBytes)) { [weak self] outcome in
        // Back to MAIN before touching `pickDelegate`: the busy guard above
        // reads it there, and the read completion runs on a global queue.
        DispatchQueue.main.async { self?.pickDelegate = nil }
        switch outcome {
        case .picked(let doc): resolve(doc)
        case .cancelled: resolve(nil)
        case .failed(let code, let message): reject(code, message)
        }
      }
      self.pickDelegate = delegate
      picker.delegate = delegate
      picker.allowsMultipleSelection = false
      self.watchHostScene(of: host)
      // A presentation UIKit refuses (another controller mid-transition) has
      // no delegate callback at all: without this the JS promise hangs
      // forever and `pickDelegate` stays set, wedging every later pick as
      // 'busy'. The completion nils it either way.
      host.present(picker, animated: true) { [weak picker, weak delegate] in
        guard let picker else { return }
        if picker.presentingViewController == nil {
          delegate?.finish(.failed("present_failed", "the picker did not appear"))
        } else if delegate?.isSettled ?? true {
          // It appeared only after its promise was settled (the limit below
          // ran out first): nothing would take its answer, so it goes.
          if let presenter = picker.presentingViewController,
             presenter.presentedViewController === picker {
            presenter.dismiss(animated: false)
          }
        }
      }
      // A refused presentation may never call that completion either. The
      // picker presents after the call returns, so this is judged only once
      // the limit has passed, and only if it neither appeared nor answered.
      DispatchQueue.main.asyncAfter(deadline: .now() + Self.presentationLimit) {
        [weak picker, weak delegate] in
        guard let delegate, !delegate.answered, picker?.presentingViewController == nil else { return }
        delegate.finish(.failed("present_failed", "the picker did not appear"))
      }
    }
  }

  private enum PickOutcome {
    case picked([String: Any])
    case cancelled
    case failed(String, String)
  }

  private final class PickDelegate: NSObject, UIDocumentPickerDelegate {
    private let maxBytes: Int
    private var completion: ((PickOutcome) -> Void)?
    /// The pick's read finishes on a global queue while cancellation arrives
    /// on main. Reading and nilling `completion` without this lock let both
    /// observe it non-nil and resolve the SAME JS promise twice.
    private let lock = NSLock()
    /// The picker reported a pick or a cancellation. Main thread only.
    private(set) var answered = false
    init(maxBytes: Int, completion: @escaping (PickOutcome) -> Void) {
      self.maxBytes = maxBytes
      self.completion = completion
    }
    var isSettled: Bool {
      lock.lock()
      defer { lock.unlock() }
      return completion == nil
    }
    func finish(_ outcome: PickOutcome) {
      lock.lock()
      let c = completion
      completion = nil
      lock.unlock()
      c?(outcome)
    }
    func documentPicker(
      _ controller: UIDocumentPickerViewController,
      didPickDocumentsAt urls: [URL]
    ) {
      answered = true
      guard let url = urls.first else { return finish(.cancelled) }
      // Reading happens OFF the main thread: a 10 MB read on main would hitch
      // the dismiss animation, and the size check must come from the disk,
      // not from a provider's claim.
      DispatchQueue.global(qos: .userInitiated).async {
        defer { try? FileManager.default.removeItem(at: url) }
        do {
          let attrs = try FileManager.default.attributesOfItem(atPath: url.path)
          let size = (attrs[.size] as? NSNumber)?.intValue ?? Int.max
          guard size <= self.maxBytes else {
            return self.finish(.failed("too_large", "file is \(size) bytes"))
          }
          let data = try Data(contentsOf: url)
          guard data.count <= self.maxBytes else {
            return self.finish(.failed("too_large", "file is \(data.count) bytes"))
          }
          let mime = UTType(filenameExtension: url.pathExtension)?
            .preferredMIMEType ?? "application/octet-stream"
          self.finish(.picked([
            "name": url.lastPathComponent,
            "size": data.count,
            "mime": mime,
            "dataB64": data.base64EncodedString(),
          ]))
        } catch {
          self.finish(.failed("read_failed", error.localizedDescription))
        }
      }
    }
    func documentPickerWasCancelled(_ controller: UIDocumentPickerViewController) {
      answered = true
      finish(.cancelled)
    }
  }

  // MARK: - one-shot location

  @objc public func currentLocation(
    _ timeoutMs: Double,
    resolve: @escaping ([String: Any]) -> Void,
    reject: @escaping (String, String) -> Void
  ) {
    DispatchQueue.main.async {
      guard self.locationOneShot == nil else {
        reject("busy", "a location request is already running")
        return
      }
      let shot = LocationOneShot(timeout: timeoutMs / 1000.0) { [weak self] result in
        self?.locationOneShot = nil
        switch result {
        case .success(let loc):
          resolve([
            "lat": loc.coordinate.latitude,
            "lng": loc.coordinate.longitude,
            "acc": loc.horizontalAccuracy,
          ])
        case .failure(let code):
          reject(code.rawValue, code.rawValue)
        }
      }
      self.locationOneShot = shot
      shot.start()
    }
  }

  private enum LocationFailure: String, Error {
    case denied
    case timeout
    case unavailable
  }

  private final class LocationOneShot: NSObject, CLLocationManagerDelegate {
    private let manager = CLLocationManager()
    private let timeout: TimeInterval
    private var completion: ((Result<CLLocation, LocationFailure>) -> Void)?
    private var timer: Timer?

    init(timeout: TimeInterval, completion: @escaping (Result<CLLocation, LocationFailure>) -> Void) {
      self.timeout = timeout
      self.completion = completion
      super.init()
      manager.delegate = self
      manager.desiredAccuracy = kCLLocationAccuracyHundredMeters
    }
    func start() {
      timer = Timer.scheduledTimer(withTimeInterval: timeout, repeats: false) { [weak self] _ in
        self?.finish(.failure(.timeout))
      }
      switch manager.authorizationStatus {
      case .notDetermined:
        manager.requestWhenInUseAuthorization()
      case .denied, .restricted:
        finish(.failure(.denied))
      default:
        manager.requestLocation()
      }
    }
    private func finish(_ result: Result<CLLocation, LocationFailure>) {
      timer?.invalidate()
      timer = nil
      let c = completion
      completion = nil
      c?(result)
    }
    func locationManagerDidChangeAuthorization(_ manager: CLLocationManager) {
      guard completion != nil else { return }
      switch manager.authorizationStatus {
      case .authorizedWhenInUse, .authorizedAlways:
        manager.requestLocation()
      case .denied, .restricted:
        finish(.failure(.denied))
      case .notDetermined:
        break
      @unknown default:
        break
      }
    }
    func locationManager(_ manager: CLLocationManager, didUpdateLocations locations: [CLLocation]) {
      guard let loc = locations.last else { return }
      finish(.success(loc))
    }
    func locationManager(_ manager: CLLocationManager, didFailWithError error: Error) {
      finish(.failure((error as? CLError)?.code == .denied ? .denied : .unavailable))
    }
  }

  // MARK: - preview

  @objc public func previewFile(
    _ dataB64: String,
    name: String,
    resolve: @escaping () -> Void,
    reject: @escaping (String, String) -> Void
  ) {
    DispatchQueue.main.async {
      guard self.previewOperation == nil, self.previewCleanup == nil,
            self.pickDelegate == nil else {
        reject("busy", "another picker or preview is already presented")
        return
      }
      guard let host = Self.topViewController(), host.view.window?.windowScene != nil else {
        reject("no_ui", "no view controller to present from")
        return
      }
      self.watchHostScene(of: host)
      // Filename sanitised to its last path component so a hostile name like
      // "../../x" cannot steer the write; the directory is ours and private.
      // Traversal is only half of it. Bidi controls and newlines spoof the
      // QuickLook title exactly as they spoof the bubble, and a name that is
      // fine in UTF-16 units can still exceed the filesystem's 255-BYTE
      // component limit (emoji cost four bytes each), which fails the write.
      var safeName = (name as NSString).lastPathComponent
        .components(separatedBy: .controlCharacters).joined()
        .replacingOccurrences(of: "\u{202A}", with: "")
        .replacingOccurrences(of: "\u{202B}", with: "")
        .replacingOccurrences(of: "\u{202C}", with: "")
        .replacingOccurrences(of: "\u{202D}", with: "")
        .replacingOccurrences(of: "\u{202E}", with: "")
        .replacingOccurrences(of: "\u{2066}", with: "")
        .replacingOccurrences(of: "\u{2067}", with: "")
        .replacingOccurrences(of: "\u{2068}", with: "")
        .replacingOccurrences(of: "\u{2069}", with: "")
        .replacingOccurrences(of: "\u{200B}", with: "")
      while safeName.utf8.count > 200, !safeName.isEmpty {
        safeName.removeLast()
      }
      if ["", ".", ".."].contains(safeName) { safeName = "file" }
      let directory = Self.previewDir.appendingPathComponent(UUID().uuidString, isDirectory: true)
      let operation = PreviewOperation(directory: directory, resolve: resolve, reject: reject)
      self.previewOperation = operation
      let url = directory.appendingPathComponent(safeName)
      // The serial worker queues deletion behind any write already under way.
      self.previewWorker.async {
        guard DispatchQueue.main.sync(execute: { self.previewOperation === operation }) else { return }
        guard let data = Data(base64Encoded: dataB64) else {
          DispatchQueue.main.async { self.endPreview(operation, "bad_data", "not base64") }
          return
        }
        guard DispatchQueue.main.sync(execute: { self.previewOperation === operation }) else { return }
        do {
          try FileManager.default.createDirectory(
            at: directory,
            withIntermediateDirectories: true,
            attributes: [.protectionKey: FileProtectionType.complete]
          )
          try data.write(to: url, options: [.completeFileProtection])
        } catch {
          DispatchQueue.main.async { self.endPreview(operation, "write_failed", "could not write preview") }
          return
        }
        DispatchQueue.main.async {
          guard self.previewOperation === operation else { return }
          guard let scene = self.hostScene, let host = Self.topViewController(),
                host.view.window?.windowScene === scene else {
            self.endPreview(operation, "no_ui", "no view controller to present from")
            return
          }
          let preview = PreviewHost(url: url) { [weak self, weak operation] in
            guard let operation else { return }
            self?.endPreview(operation)
          }
          operation.controller = preview
          operation.presenting = true
          host.present(preview, animated: true) { [weak self, weak operation, weak preview] in
            guard let self else { return }
            guard let operation,
                  self.previewOperation === operation || self.previewCleanup === operation else {
              // Revoked and released, file and all, before Quick Look finished
              // appearing: what just appeared goes too.
              if let preview, let presenter = preview.presentingViewController,
                 presenter.presentedViewController === preview {
                presenter.dismiss(animated: false)
              }
              return
            }
            operation.presenting = false
            if self.previewCleanup === operation {
              self.dismissPreviewController(operation)
              return
            }
            if operation.controller?.presentingViewController == nil {
              self.endPreview(operation, "present_failed", "the preview did not appear")
            } else {
              operation.resolveOnce()
            }
          }
          // A refused UIKit presentation may never call its completion. Quick
          // Look presents after the call returns, so this is judged only once
          // the limit has passed, and only if nothing has appeared by then.
          DispatchQueue.main.asyncAfter(deadline: .now() + Self.presentationLimit) {
            [weak self, weak operation, weak preview] in
            guard let self, let operation, operation.presenting,
                  self.previewOperation === operation,
                  preview?.presentingViewController == nil else { return }
            operation.presenting = false
            self.endPreview(operation, "present_failed", "the preview did not appear")
          }
        }
      }
    }
  }

  /// Why a dismissal could not be confirmed. The dismissal promise rejects with it.
  private struct DismissalFailure {
    let code: String
    let message: String
  }

  private static let dismissalUnconfirmed = DismissalFailure(
    code: "dismiss_unconfirmed", message: "the preview is still on screen"
  )
  private static let previewFileKept = DismissalFailure(
    code: "remove_failed", message: "the preview file could not be removed"
  )
  private static let sweepIncomplete = DismissalFailure(
    code: "sweep_failed", message: "an earlier photo copy could not be removed"
  )

  /// How long a presentation may take before one that never appeared counts as refused.
  private static let presentationLimit: DispatchTimeInterval = .seconds(5)

  /// How long a dismissal may wait on UIKit before the file is removed anyway
  /// and the promise settles by what is still on screen.
  private static let dismissalLimit: DispatchTimeInterval = .seconds(3)

  /// A preview whose dismissal could not be confirmed in time. The next
  /// dismissal tries it again rather than reporting that nothing is open.
  private weak var lingeringPreview: UIViewController?

  /// Resolves once the owned preview is off screen, its file is removed and
  /// the leftover sweep has run; rejects when any of that failed. Bounded:
  /// UIKit gets `dismissalLimit` to confirm, then the file goes regardless.
  @objc public func dismissPreview(
    resolve: @escaping () -> Void, reject: @escaping (String, String) -> Void
  ) {
    DispatchQueue.main.async {
      var pending = 3
      var failure: DismissalFailure?
      let part: (DismissalFailure?) -> Void = { partFailure in
        // Both parts report on main.
        failure = failure ?? partFailure
        pending -= 1
        guard pending == 0 else { return }
        if let failure { reject(failure.code, failure.message) } else { resolve() }
      }
      if let processBeganAt = self.processBeganAt {
        self.sweepPickedPhotoLeftovers(createdBefore: processBeganAt) { swept in
          DispatchQueue.main.async { part(swept ? nil : Self.sweepIncomplete) }
        }
      } else {
        part(nil)
      }
      if let operation = self.previewOperation {
        operation.dismissals.append(part)
        self.endPreview(operation)
      } else if let cleanup = self.previewCleanup {
        cleanup.dismissals.append(part)
      } else {
        part(nil)
      }
      self.dismissLingeringPreview(part)
    }
  }

  private func endPreview(_ operation: PreviewOperation, _ code: String = "revoked",
                          _ message: String = "preview was dismissed") {
    guard previewOperation === operation else { return }
    previewOperation = nil
    previewCleanup = operation
    operation.rejectOnce(code, message)
    operation.controller?.viewIfLoaded?.isHidden = true
    if !operation.presenting || operation.sceneDisconnected { dismissPreviewController(operation) }
    // UIKit may never call a completion this cleanup waits on: a dismissal
    // already under way, a presentation that never finishes. The file goes
    // at the limit whatever UIKit does.
    DispatchQueue.main.asyncAfter(deadline: .now() + Self.dismissalLimit) { [weak self, weak operation] in
      guard let self, let operation else { return }
      self.removePreviewFile(operation)
    }
  }

  private func dismissPreviewController(_ operation: PreviewOperation) {
    guard previewCleanup === operation else { return }
    // The scene tears down its own UI. Its transition completions are not
    // needed to release this operation's file.
    guard !operation.sceneDisconnected, let controller = operation.controller else {
      removePreviewFile(operation)
      return
    }
    if controller.isBeingDismissed, let transition = controller.transitionCoordinator,
       transition.animate(alongsideTransition: nil, completion: { context in
         if context.isCancelled {
           DispatchQueue.main.async { self.dismissPreviewController(operation) }
         } else {
           self.removePreviewFile(operation)
         }
       }) {
      return
    }
    // Dismissing from the exact presenter removes Quick Look and any share
    // controller above it. It must not dismiss an unrelated replacement.
    if let presenter = controller.presentingViewController,
       presenter.presentedViewController === controller {
      presenter.dismiss(animated: false) { self.removePreviewFile(operation) }
    } else {
      removePreviewFile(operation)
    }
  }

  private func removePreviewFile(_ operation: PreviewOperation) {
    guard previewCleanup === operation, !operation.cleaning else { return }
    operation.cleaning = true
    previewWorker.async {
      try? FileManager.default.removeItem(at: operation.directory)
      let kept = FileManager.default.fileExists(atPath: operation.directory.path)
      DispatchQueue.main.async { self.finishPreviewCleanup(operation, fileKept: kept) }
    }
  }

  private func finishPreviewCleanup(_ operation: PreviewOperation, fileKept: Bool) {
    guard previewCleanup === operation else { return }
    previewCleanup = nil
    // A disconnected scene took its window, and everything shown in it, along.
    let onScreen = !operation.sceneDisconnected && operation.controller?.viewIfLoaded?.window != nil
    if onScreen { lingeringPreview = operation.controller }
    let failure = fileKept ? Self.previewFileKept : (onScreen ? Self.dismissalUnconfirmed : nil)
    let dismissals = operation.dismissals
    operation.dismissals.removeAll()
    for finish in dismissals { finish(failure) }
  }

  /// A preview left on screen by an earlier dismissal that could not be
  /// confirmed is dismissed from its exact presenter; otherwise there is
  /// nothing to do.
  private func dismissLingeringPreview(_ finish: @escaping (DismissalFailure?) -> Void) {
    guard let controller = lingeringPreview, controller.viewIfLoaded?.window != nil else {
      lingeringPreview = nil
      finish(nil)
      return
    }
    var settled = false
    let settle = { [weak self, weak controller] in
      guard !settled else { return }
      settled = true
      let onScreen = controller?.viewIfLoaded?.window != nil
      if !onScreen { self?.lingeringPreview = nil }
      finish(onScreen ? Self.dismissalUnconfirmed : nil)
    }
    if let presenter = controller.presentingViewController,
       presenter.presentedViewController === controller {
      presenter.dismiss(animated: false) { settle() }
    }
    DispatchQueue.main.asyncAfter(deadline: .now() + Self.dismissalLimit) { settle() }
  }

  private final class PreviewOperation {
    let directory: URL
    var controller: PreviewHost?
    var presenting = false
    var sceneDisconnected = false
    var cleaning = false
    var dismissals: [(DismissalFailure?) -> Void] = []
    private var resolve: (() -> Void)?
    private var reject: ((String, String) -> Void)?

    init(directory: URL, resolve: @escaping () -> Void, reject: @escaping (String, String) -> Void) {
      self.directory = directory
      self.resolve = resolve
      self.reject = reject
    }

    func resolveOnce() {
      let finish = resolve
      resolve = nil
      reject = nil
      finish?()
    }

    func rejectOnce(_ code: String, _ message: String) {
      let finish = reject
      resolve = nil
      reject = nil
      finish?(code, message)
    }
  }

  private final class PreviewHost: QLPreviewController, QLPreviewControllerDataSource {
    private let url: URL
    private var onDismiss: (() -> Void)?
    init(url: URL, onDismiss: @escaping () -> Void) {
      self.url = url
      self.onDismiss = onDismiss
      super.init(nibName: nil, bundle: nil)
      dataSource = self
    }
    required init?(coder: NSCoder) { return nil }
    override func viewDidDisappear(_ animated: Bool) {
      super.viewDidDisappear(animated)
      if isBeingDismissed || presentingViewController == nil { close() }
    }
    /// The one way a preview ends, whichever way it is dismissed: runs the
    /// dismissal path once (deletes the file, frees the module's slot).
    func close() {
      let done = onDismiss
      onDismiss = nil
      done?()
    }
    func numberOfPreviewItems(in controller: QLPreviewController) -> Int { 1 }
    func previewController(
      _ controller: QLPreviewController,
      previewItemAt index: Int
    ) -> QLPreviewItem {
      url as NSURL
    }
  }

  // MARK: - plumbing

  private static func topViewController() -> UIViewController? {
    let scenes = UIApplication.shared.connectedScenes
      .compactMap { $0 as? UIWindowScene }
    let window = scenes
      .flatMap { $0.windows }
      .first { $0.isKeyWindow }
    var top = window?.rootViewController
    while let presented = top?.presentedViewController { top = presented }
    return top
  }
}
