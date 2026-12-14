#if DEBUG && os(iOS) && targetEnvironment(simulator)
import XCTest
import Security
import UIKit
import WebKit
@testable import App

final class IOSAccountClosureTests: XCTestCase {
    func testRealKeychainLocalOwnerCaptureAndABErasure() throws {
        XCTAssertEqual(Bundle.main.bundleIdentifier, "app.gugu.chat")
        let expected = try XCTUnwrap(ProcessInfo.processInfo.environment["GUGU_D_EXPECTED_SIMULATOR_UDID"])
        XCTAssertEqual(ProcessInfo.processInfo.environment["SIMULATOR_UDID"], expected)
        XCTAssertEqual(GuguAccountClosurePlugin.publicCode(GuguPushFailure(code: "closure_not_prepared", message: "synthetic private message")), "closure_not_prepared")
        XCTAssertEqual(GuguAccountClosurePlugin.publicCode(NSError(domain: "synthetic-private-error", code: 1)), "closure_storage_unavailable")
        let configURL = try XCTUnwrap(Bundle.main.url(forResource: "capacitor.config", withExtension: "json"))
        let config = try XCTUnwrap(JSONSerialization.jsonObject(with: Data(contentsOf: configURL)) as? [String: Any])
        XCTAssertEqual(config["loggingBehavior"] as? String, "none")
        let bundle = "app.gugu.closure-fixture." + UUID().uuidString.lowercased()
        let root = FileManager.default.temporaryDirectory.appendingPathComponent(UUID().uuidString)
        try FileManager.default.createDirectory(at: root, withIntermediateDirectories: true)
        defer {
            try? FileManager.default.removeItem(at: root)
            for service in [bundle + ".auth-storage", bundle + ".account-closure"] {
                SecItemDelete([kSecClass as String: kSecClassGenericPassword, kSecAttrService as String: service] as CFDictionary)
            }
        }
        func seedMain(_ owner: String) throws {
            let raw = String(decoding: try JSONSerialization.data(withJSONObject: ["user": ["id": owner]]), as: UTF8.self)
            let bytes = try JSONSerialization.data(withJSONObject: ["state": "SESSION", "raw": raw])
            let q: [String: Any] = [kSecClass as String: kSecClassGenericPassword, kSecAttrService as String: bundle + ".auth-storage", kSecAttrAccount as String: "sb-main"]
            SecItemDelete(q as CFDictionary)
            XCTAssertEqual(SecItemAdd(q.merging([kSecValueData as String: bytes, kSecAttrAccessible as String: kSecAttrAccessibleWhenUnlockedThisDeviceOnly]) { _, n in n } as CFDictionary, nil), errSecSuccess)
        }
        let a = GuguIOSClosureScope(ownerId: UUID().uuidString.lowercased(), localOperationId: UUID().uuidString.lowercased())
        let b = GuguIOSClosureScope(ownerId: UUID().uuidString.lowercased(), localOperationId: UUID().uuidString.lowercased())
        let slot = GuguIOSClosureAuthSlot(bundleIdentifier: bundle), secrets = GuguIOSClosureKeychain(bundleIdentifier: bundle)
        let files = GuguIOSClosureFiles(root: root), installation = UUID().uuidString.lowercased()
        let lock = NSRecursiveLock()
        func open() -> GuguIOSAccountClosure {
            GuguIOSAccountClosure(secrets: secrets, installation: { installation }, localAuthBarrier: { body in lock.lock(); defer { lock.unlock() }; try body() }, mainOwner: slot.owner,
                steps: [{ scope in try slot.eraseMainIfOwned(by: scope.ownerId); return true }] + GuguIOSClosureFiles.directories.map { dir in { scope in try files.erase(ownerId: scope.ownerId, directory: dir); return true } }, retained: slot.retainedUnattributed)
        }
        try seedMain(a.ownerId)
        try open().put(a, receipt: "synthetic-secret-A")
        try seedMain(b.ownerId)
        try open().put(b, receipt: "synthetic-secret-B")
        for dir in GuguIOSClosureFiles.directories {
            for owner in [a.ownerId, b.ownerId] {
                let path = root.appendingPathComponent(dir).appendingPathComponent(owner)
                try FileManager.default.createDirectory(at: path, withIntermediateDirectories: true)
                try Data(owner.utf8).write(to: path.appendingPathComponent("fixture"))
            }
        }
        let tempQuery: [String: Any] = [kSecClass as String: kSecClassGenericPassword,
            kSecAttrService as String: bundle + ".auth-storage", kSecAttrAccount as String: "sb-main-code-verifier"]
        XCTAssertEqual(SecItemAdd(tempQuery.merging([kSecValueData as String: Data("synthetic-unattributed".utf8)]) { _, n in n } as CFDictionary, nil), errSecSuccess)
        let native = open()
        let outcome = try native.eraseLocal(a)
        XCTAssertEqual(outcome.status, "complete")
        XCTAssertEqual(outcome.retainedUnattributed, ["auth-code-verifier"])
        var retainedData: CFTypeRef?
        XCTAssertEqual(SecItemCopyMatching(tempQuery.merging([kSecReturnData as String: true]) { _, n in n } as CFDictionary, &retainedData), errSecSuccess)
        XCTAssertEqual(retainedData as? Data, Data("synthetic-unattributed".utf8))
        XCTAssertEqual(try slot.owner(), b.ownerId)
        XCTAssertEqual(try native.get(b), "synthetic-secret-B")
        for dir in GuguIOSClosureFiles.directories {
            XCTAssertFalse(FileManager.default.fileExists(atPath: root.appendingPathComponent(dir).appendingPathComponent(a.ownerId).path))
            XCTAssertEqual(try Data(contentsOf: root.appendingPathComponent(dir).appendingPathComponent(b.ownerId).appendingPathComponent("fixture")), Data(b.ownerId.utf8))
        }
        try native.remove(a); try native.remove(a)
        XCTAssertNil(try native.get(a))
        XCTAssertEqual(try open().eraseLocal(a).status, "complete")
        let uncaptured = GuguIOSClosureScope(ownerId: a.ownerId, localOperationId: UUID().uuidString.lowercased())
        XCTAssertThrowsError(try native.get(uncaptured))
        XCTAssertThrowsError(try native.eraseLocal(uncaptured))
    }
}
// The page's theme, not the device's, colours the native strips behind the status bar and the home indicator, and the
// status bar's text.
@MainActor
final class IOSShellThemeTests: XCTestCase {
    func testStripsTakeThePagesTheme() async throws {
        let controller = try XCTUnwrap(UIApplication.shared.connectedScenes.compactMap { $0 as? UIWindowScene }
            .flatMap { $0.windows }.compactMap { $0.rootViewController as? GuguViewController }.first)
        let web = try XCTUnwrap(controller.webView)
        for _ in 0..<120 where web.isLoading { try await Task.sleep(nanoseconds: 250_000_000) }
        XCTAssertFalse(web.isOpaque, "An opaque web view flashes white before a dark page paints")
        // The page tells the shell its own theme once as it boots (startShellChromeTone, before it renders), and again whenever
        // its theme changes. Wait for it to render: the bridge then handles that boot call before any call below. A page
        // following the system would answer each override below with its own call and undo it, so it must have a fixed one.
        let pagePreference = try await web.callAsyncJavaScript("for (let i = 0; i < 120 && !document.getElementById('root')?.childElementCount; i++) await new Promise(r => setTimeout(r, 250)); return document.documentElement.dataset.themePreference ?? null",
                                                               arguments: [:], in: nil, contentWorld: .page) as? String
        XCTAssertTrue(pagePreference == "light" || pagePreference == "dark", "the page's own theme must not follow the system here: \(pagePreference ?? "none")")
        // One of the two is opposite to the system's appearance: the window then carries a saved theme the system does not
        // have, as at a cold start with them different (the scene delegate sets the same override from the saved one).
        let system = try XCTUnwrap(controller.view.window?.windowScene).traitCollection.userInterfaceStyle
        XCTAssertTrue(system == .light || system == .dark)
        for (preference, style, level) in [("dark", UIUserInterfaceStyle.dark, 15.0 / 255), ("light", .light, 1)] {
            // A call to a plugin the shell does not have is never answered, so ask first.
            _ = try await web.callAsyncJavaScript("if (!window.Capacitor.isPluginAvailable('GuguShellChrome')) throw new Error('not registered'); await window.Capacitor.nativePromise('GuguShellChrome', 'syncTone', { tone: theme, preference: theme })",
                                                  arguments: ["theme": preference], in: nil, contentWorld: .page)
            // Bridge completion means the window override was set, not that UIKit propagated its traits.
            XCTAssertEqual(controller.view.window?.overrideUserInterfaceStyle, style)
            let deadline = ProcessInfo.processInfo.systemUptime + 3
            while !hasShellTone(controller, style: style, level: level), ProcessInfo.processInfo.systemUptime < deadline {
                try await Task.sleep(nanoseconds: 16_000_000)
            }
            XCTAssertEqual(controller.traitCollection.userInterfaceStyle, style)
            // What the scene's status bar shows, not just what the controller would answer (@@@ios-status-bar-style).
            let shown = await statusBarStyle(of: controller, becoming: style == .dark ? .lightContent : .darkContent)
            XCTAssertEqual(shown, style == .dark ? .lightContent : .darkContent)
            var white: CGFloat = -1
            XCTAssertTrue(try XCTUnwrap(controller.view.backgroundColor).resolvedColor(with: controller.traitCollection).getWhite(&white, alpha: nil))
            XCTAssertEqual(white, level, accuracy: 0.001)
        }
    }

    /// The full-screen image viewer turns the status bar white on its black page, and leaving it gives back the theme's.
    func testStatusBarFollowsTheImageViewerInAndOut() async throws {
        let controller = try shellController()
        // The theme as it stands (changing it here would set the page re-syncing it under the next test).
        let themed: UIStatusBarStyle = controller.traitCollection.userInterfaceStyle == .dark ? .lightContent : .darkContent
        let before = await statusBarStyle(of: controller, becoming: themed)
        XCTAssertEqual(before, themed)
        controller.setImageViewerActive(true)
        let viewing = await statusBarStyle(of: controller, becoming: .lightContent)
        XCTAssertEqual(viewing, .lightContent)
        controller.setImageViewerActive(false)
        let left = await statusBarStyle(of: controller, becoming: themed)
        XCTAssertEqual(left, themed)
    }

    private func shellController() throws -> GuguViewController {
        try XCTUnwrap(UIApplication.shared.connectedScenes.compactMap { $0 as? UIWindowScene }
            .flatMap { $0.windows }.compactMap { $0.rootViewController as? GuguViewController }.first)
    }

    /// The style the scene's status bar shows, read until it is `expected` or 3 s pass (UIKit applies it on a later pass).
    private func statusBarStyle(of controller: GuguViewController, becoming expected: UIStatusBarStyle) async -> UIStatusBarStyle? {
        let deadline = ProcessInfo.processInfo.systemUptime + 3
        var shown = controller.view.window?.windowScene?.statusBarManager?.statusBarStyle
        while shown != expected, ProcessInfo.processInfo.systemUptime < deadline {
            try? await Task.sleep(nanoseconds: 16_000_000)
            shown = controller.view.window?.windowScene?.statusBarManager?.statusBarStyle
        }
        return shown
    }

    private func hasShellTone(_ controller: GuguViewController, style: UIUserInterfaceStyle, level: CGFloat) -> Bool {
        let traits = controller.traitCollection
        guard traits.userInterfaceStyle == style, let background = controller.view.backgroundColor else { return false }
        var white: CGFloat = -1
        return background.resolvedColor(with: traits).getWhite(&white, alpha: nil) && abs(white - level) <= 0.001
    }
}
// The keyboard shortens the web view; nothing scrolls the page up under the shell (@@@keyboard-ends-web-view).
@MainActor
final class IOSKeyboardShellTests: XCTestCase {
    private func shell() throws -> (controller: GuguViewController, web: WKWebView, container: UIView, window: UIWindow) {
        let controller = try XCTUnwrap(UIApplication.shared.connectedScenes.compactMap { $0 as? UIWindowScene }
            .flatMap { $0.windows }.compactMap { $0.rootViewController as? GuguViewController }.first)
        let container = try XCTUnwrap(controller.view)
        let web = try XCTUnwrap(controller.webView)
        let window = try XCTUnwrap(container.window)
        let home = web.url
        addTeardownBlock { @MainActor [self] in
            keyboard(docked(0, on: window), on: window)
            if let home { web.load(URLRequest(url: home)) }
        }
        return (controller, web, container, window)
    }

    /// A keyboard change as UIKit announces it: the end frame in the screen's coordinates, with the screen as the object,
    /// first as it starts to move and then once it is there.
    private func keyboard(_ end: CGRect, on window: UIWindow, arrived: Bool = true, screen: AnyObject? = nil) {
        keyboard(will: true, end, on: window, screen: screen)
        if arrived { keyboard(will: false, end, on: window, screen: screen) }
    }

    private func keyboard(will: Bool, _ end: CGRect, on window: UIWindow, screen: AnyObject? = nil) {
        NotificationCenter.default.post(name: will ? UIResponder.keyboardWillChangeFrameNotification : UIResponder.keyboardDidChangeFrameNotification,
                                        object: screen ?? window.windowScene?.screen, userInfo: [UIResponder.keyboardFrameEndUserInfoKey: end])
    }

    private func docked(_ height: CGFloat, on window: UIWindow) -> CGRect {
        let screen = window.screen.bounds
        return CGRect(x: 0, y: screen.maxY - height, width: screen.width, height: height)
    }

    /// The keyboard frame for a window: screen coordinates are the window's own only when it starts at the screen's top.
    private func keyboardTop(_ height: CGFloat, in window: UIWindow) -> CGFloat {
        window.screen.bounds.maxY - height - window.frame.minY
    }

    /// A page of the test's own, served from the app's origin: the app's navigation rules turn any other origin away.
    private func load(_ body: String, _ web: WKWebView) async throws {
        let home = try XCTUnwrap(web.url)
        web.loadHTMLString("<!doctype html><html style='background:#fff'><body style='margin:0'>\(body)<script>window.ready = true</script></body></html>", baseURL: home)
        var ready = false
        for _ in 0..<100 where !ready {
            try await Task.sleep(nanoseconds: 50_000_000)
            let marked = (try? await web.evaluateJavaScript("window.ready === true")) as? Bool == true
            ready = marked && !web.isLoading
        }
        XCTAssertTrue(ready, "the test page did not load")
        try await Task.sleep(nanoseconds: 300_000_000)
    }

    /// A page whose frames and height the test hands out: `flush()` runs one frame, `shown` is its innerHeight.
    private let handPaced = "<script>window.frames = []; window.requestAnimationFrame = f => frames.push(f);"
        + "window.flush = () => { const due = frames; frames = []; due.forEach(f => f()); return due.length };"
        + "window.shown = 0; Object.defineProperty(window, 'innerHeight', { get: () => shown, configurable: true })</script>"

    private func flush(_ web: WKWebView, _ count: Int = 1, shown: CGFloat? = nil) async throws {
        if let shown { _ = try await web.evaluateJavaScript("shown = \(shown)") }
        for _ in 0..<count { _ = try await web.evaluateJavaScript("flush()") }
        try await pause(0.05)
    }

    private func pause(_ seconds: Double) async throws { try await Task.sleep(nanoseconds: UInt64(seconds * 1e9)) }

    /// Red pixels in the middle column of what the screen shows now, as rows in window points.
    private func redRows(_ window: UIWindow) -> [CGFloat] {
        let format = UIGraphicsImageRendererFormat(for: window.traitCollection)
        format.preferredRange = .standard
        let image = UIGraphicsImageRenderer(bounds: window.bounds, format: format).image { _ in
            window.drawHierarchy(in: window.bounds, afterScreenUpdates: false)
        }
        guard let cg = image.cgImage, let data = cg.dataProvider?.data, let bytes = CFDataGetBytePtr(data) else { return [] }
        let scale = image.scale, x = cg.width / 2, step = cg.bitsPerPixel / 8
        return stride(from: 0, to: cg.height, by: Int(scale)).compactMap { y in
            let p = bytes + y * cg.bytesPerRow + x * step
            let (r, g, b) = cg.bitmapInfo.contains(.byteOrder32Little) ? (p[2], p[1], p[0]) : (p[0], p[1], p[2])
            return r > 200 && g < 60 && b < 60 ? CGFloat(y) / scale : nil
        }
    }

    // WKWebView reveals a focused field by scrolling its own scroll view, with the keyboard's animation: the whole page
    // slides up under the shell. The page is never scrolled.
    func testThePageIsNeverScrolled() async throws {
        let (_, web, _, window) = try shell()
        try await load("<div style='height:3000px'></div>", web)
        XCTAssertGreaterThan(web.scrollView.contentSize.height, web.scrollView.bounds.height)
        keyboard(docked(336, on: window), on: window)
        web.scrollView.setContentOffset(CGPoint(x: 0, y: 336), animated: true)
        XCTAssertEqual(web.scrollView.contentOffset, .zero)
        XCTAssertNil(web.scrollView.layer.animationKeys())
        web.scrollView.setContentOffset(CGPoint(x: 0, y: 200), animated: false)
        XCTAssertEqual(web.scrollView.contentOffset, .zero)
    }

    // The web view is cut before the page lays out in the space left; until it has, the page as it was must still show.
    // A rising keyboard covers the bottom only gradually, so a page clipped at the new end shows nothing where its
    // input was. Every frame shows the input, from the cut until it is drawn above the keyboard.
    func testTheInputShowsOnEveryFrameAsTheKeyboardRises() async throws {
        let (_, web, _, window) = try shell()
        try await load("<div style='position:fixed;left:0;right:0;bottom:0;height:48px;background:#f00'></div>", web)
        var shown = redRows(window)
        for _ in 0..<20 where shown.isEmpty {
            try await pause(0.05)
            shown = redRows(window)
        }
        let resting = try XCTUnwrap(shown.max(), "the input is not on screen before the keyboard")
        keyboard(docked(336, on: window), on: window)
        let top = keyboardTop(336, in: window)
        var landed = false
        for frame in 0..<60 where !landed {
            let rows = redRows(window)
            XCTAssertFalse(rows.isEmpty, "frame \(frame): the input is not on screen")
            landed = rows.contains { abs($0 - (top - 1)) <= 2 } && rows.allSatisfy { $0 < top }
            try await pause(0.016)
        }
        XCTAssertTrue(landed, "the input never landed above the keyboard")
        // Going down, the space comes back only once the keyboard is down: before that, the page would put its input
        // under the falling keyboard.
        keyboard(docked(0, on: window), on: window, arrived: false)
        XCTAssertEqual(web.convert(web.bounds, to: window).maxY, top, accuracy: 0.5)
        keyboard(will: false, docked(0, on: window), on: window)
        XCTAssertGreaterThan(web.convert(web.bounds, to: window).maxY, resting)
    }

    // A second height before the page answers the first: only the page drawn at the second takes the picture away.
    func testAnEarlierHeightsAnswerLeavesThePicture() async throws {
        let (controller, web, _, window) = try shell()
        try await load(handPaced, web)
        keyboard(docked(300, on: window), on: window, arrived: false)
        let first = web.bounds.height
        keyboard(docked(360, on: window), on: window, arrived: false)
        let second = web.bounds.height
        let picture = try XCTUnwrap(controller.lastPicture)
        try await flush(web, 4, shown: first)
        XCTAssertNotNil(picture.superview, "the page drawn at the first height took the second's picture away")
        try await flush(web, 4, shown: second)
        XCTAssertNil(picture.superview)
    }

    // The half-second fallback of an earlier height does not cut a later height's wait short.
    func testAnEarlierHeightsDeadlineLeavesThePicture() async throws {
        let (controller, web, _, window) = try shell()
        try await load(handPaced, web)
        keyboard(docked(300, on: window), on: window, arrived: false)
        let picture = try XCTUnwrap(controller.lastPicture)
        try await pause(0.3)
        keyboard(docked(360, on: window), on: window, arrived: false)
        try await pause(0.35)
        XCTAssertNotNil(picture.superview, "the first height's deadline took the second's picture away")
        try await pause(0.3)
        XCTAssertNil(picture.superview, "nothing took the picture away after the last height's deadline")
    }

    // A page that fails to answer, or never shows the new height, has not drawn it: the picture waits for the deadline.
    func testAPageThatIsNotReadyKeepsThePictureUntilTheDeadline() async throws {
        let (controller, web, _, window) = try shell()
        for page in ["<script>window.requestAnimationFrame = () => { throw new Error('no frames') }</script>",
                     "<script>window.requestAnimationFrame = f => setTimeout(f, 1);"
                        + "Object.defineProperty(window, 'innerHeight', { get: () => 1, configurable: true })</script>"] {
            try await load(page, web)
            keyboard(docked(336, on: window), on: window, arrived: false)
            let picture = try XCTUnwrap(controller.lastPicture)
            try await pause(0.2)
            XCTAssertNotNil(picture.superview, "a page that had not drawn the new height took the picture away: \(page)")
            try await pause(0.45)
            XCTAssertNil(picture.superview)
            keyboard(docked(0, on: window), on: window)
        }
    }

    // A page that never answers, through a run of keyboard changes, is left without a picture over it.
    func testNoPictureOutlivesTheLastChange() async throws {
        let (controller, web, _, window) = try shell()
        try await load(handPaced, web)
        for height: CGFloat in [300, 360, 0, 336] { keyboard(docked(height, on: window), on: window) }
        XCTAssertNotNil(controller.lastPicture)
        try await pause(0.65)
        XCTAssertNil(controller.lastPicture)
    }

    // Closing the keyboard and focusing again at once: the close arrives after the keyboard is on its way back up.
    func testAKeyboardSentBackBeforeArrivingDoesNotGiveTheSpaceBack() throws {
        let (_, web, _, window) = try shell()
        keyboard(docked(336, on: window), on: window)
        let top = keyboardTop(336, in: window)
        keyboard(docked(0, on: window), on: window, arrived: false)
        keyboard(docked(336, on: window), on: window, arrived: false)
        keyboard(will: false, docked(0, on: window), on: window)
        XCTAssertEqual(web.convert(web.bounds, to: window).maxY, top, accuracy: 0.5)
    }

    // A controller that is gone hears no keyboard.
    func testAReleasedControllerIgnoresTheKeyboard() throws {
        let (_, _, _, window) = try shell()
        weak var released: GuguViewController?
        autoreleasepool {
            let controller = GuguViewController()
            controller.loadViewIfNeeded()
            released = controller
        }
        XCTAssertNil(released, "the controller outlived its last reference")
        keyboard(docked(336, on: window), on: window)
    }

    // A window that does not start at the top of the screen (Stage Manager): the keyboard's screen top is not its window top.
    func testAWindowLowerOnTheScreenEndsAtTheKeyboardsScreenTop() throws {
        let (_, web, container, window) = try shell()
        let original = window.frame
        defer {
            keyboard(docked(0, on: window), on: window)
            window.frame = original
        }
        window.frame = CGRect(x: original.minX, y: original.minY + 100, width: original.width, height: original.height - 100)
        container.layoutIfNeeded()
        keyboard(docked(336, on: window), on: window)
        XCTAssertEqual(web.convert(web.bounds, to: window).maxY, keyboardTop(336, in: window), accuracy: 0.5)
    }

    // A keyboard on another screen comes and goes while this one is docked, and in the middle of this one's close.
    func testAKeyboardOnAnotherScreenLeavesThisOneAlone() throws {
        let (_, web, _, window) = try shell()
        // Only the screen's identity counts: any object other than this window's screen names another one.
        let other = NSObject()
        let whole = web.convert(web.bounds, to: window).maxY
        keyboard(docked(336, on: window), on: window)
        let top = keyboardTop(336, in: window)
        keyboard(docked(300, on: window), on: window, screen: other)
        XCTAssertEqual(web.convert(web.bounds, to: window).maxY, top, accuracy: 0.5, "the other screen's rising keyboard moved this page")
        keyboard(docked(0, on: window), on: window, screen: other)
        XCTAssertEqual(web.convert(web.bounds, to: window).maxY, top, accuracy: 0.5, "the other screen's closing keyboard moved this page")
        keyboard(docked(336, on: window), on: window)
        XCTAssertEqual(web.convert(web.bounds, to: window).maxY, top, accuracy: 0.5)
        keyboard(docked(0, on: window), on: window, arrived: false)
        keyboard(will: true, docked(300, on: window), on: window, screen: other)
        keyboard(will: false, docked(0, on: window), on: window)
        XCTAssertEqual(web.convert(web.bounds, to: window).maxY, whole, accuracy: 0.5, "the other screen's keyboard kept this one's close")
    }

    // Older systems name no screen: the keyboard is this window's.
    func testAKeyboardThatNamesNoScreenIsThisOnes() throws {
        let (_, web, _, window) = try shell()
        let whole = web.convert(web.bounds, to: window).maxY
        for (end, will) in [(docked(336, on: window), true), (docked(336, on: window), false)] {
            NotificationCenter.default.post(name: will ? UIResponder.keyboardWillChangeFrameNotification : UIResponder.keyboardDidChangeFrameNotification,
                                            object: nil, userInfo: [UIResponder.keyboardFrameEndUserInfoKey: end])
        }
        XCTAssertEqual(web.convert(web.bounds, to: window).maxY, keyboardTop(336, in: window), accuracy: 0.5)
        for will in [true, false] {
            NotificationCenter.default.post(name: will ? UIResponder.keyboardWillChangeFrameNotification : UIResponder.keyboardDidChangeFrameNotification,
                                            object: nil, userInfo: [UIResponder.keyboardFrameEndUserInfoKey: docked(0, on: window)])
        }
        XCTAssertEqual(web.convert(web.bounds, to: window).maxY, whole, accuracy: 0.5)
    }

    // A floating keyboard, or one in the window beside this one, covers nothing here.
    func testAKeyboardOutsideTheWindowLeavesThePageWhole() throws {
        let (_, web, container, window) = try shell()
        let resting = container.bounds.maxY - container.safeAreaInsets.bottom
        let screen = window.screen.bounds
        keyboard(CGRect(x: screen.maxX + 20, y: screen.midY, width: 320, height: 260), on: window)
        XCTAssertEqual(web.frame.maxY, resting, accuracy: 0.5)
    }

    // Undocking a keyboard into a floating one mid-window: it overlaps the page but not its bottom edge.
    func testAFloatingKeyboardOverThePageGivesBackTheDockedCut() throws {
        let (_, web, container, window) = try shell()
        let resting = container.bounds.maxY - container.safeAreaInsets.bottom
        let screen = window.screen.bounds
        keyboard(docked(336, on: window), on: window)
        XCTAssertEqual(web.convert(web.bounds, to: window).maxY, keyboardTop(336, in: window), accuracy: 0.5)
        keyboard(CGRect(x: screen.midX - 160, y: screen.midY - 130, width: 320, height: 260), on: window)
        XCTAssertEqual(web.frame.maxY, resting, accuracy: 0.5)
    }
}
// Explicitly opt in only on a newly created simulator; ordinary native suites never seed a login.
@MainActor
final class IOSChannelIdentityTests: XCTestCase {
    @available(iOS 16.4, *)
    func testWebInspectionIsRestrictedToBeta() {
        let web = WKWebView()
        GuguViewController.configureInspection(web, bundleIdentifier: "app.gugu.chat.beta")
        XCTAssertTrue(web.isInspectable)
        for identifier: String? in ["app.gugu.chat", "app.gugu.chat.beta.other", nil] {
            // Explicitly turn it off even when a prior configuration/debug default enabled it.
            web.isInspectable = true
            GuguViewController.configureInspection(web, bundleIdentifier: identifier)
            XCTAssertFalse(web.isInspectable)
        }
    }
    private let sentinel = Data("synthetic-channel-isolation-not-a-credential".utf8)
    private func isolatedSimulator() throws {
        let expected = ProcessInfo.processInfo.environment["GUGU_IDENTITY_ISOLATION_UDID"] ?? ""
        guard !expected.isEmpty, !expected.contains("$(") else { throw XCTSkip("Requires an isolated channel simulator") }
        XCTAssertEqual(ProcessInfo.processInfo.environment["SIMULATOR_UDID"], expected)
    }
    private func query(_ bundle: String) -> [String: Any] {
        [kSecClass as String: kSecClassGenericPassword, kSecAttrService as String: bundle + ".auth-storage",
         kSecAttrAccount as String: "sb-main"]
    }
    func testProductionSeedsLoginSlot() throws {
        try isolatedSimulator()
        guard Bundle.main.bundleIdentifier == "app.gugu.chat" else { throw XCTSkip("Production phase") }
        let q = query("app.gugu.chat")
        XCTAssertEqual(SecItemCopyMatching(q as CFDictionary, nil), errSecItemNotFound)
        XCTAssertEqual(SecItemAdd(q.merging([kSecValueData as String: sentinel,
            kSecAttrAccessible as String: kSecAttrAccessibleWhenUnlockedThisDeviceOnly]) { _, n in n } as CFDictionary, nil), errSecSuccess)
    }
    func testBetaFirstLaunchHasNoProductionLogin() async throws {
        try isolatedSimulator()
        guard Bundle.main.bundleIdentifier == "app.gugu.chat.beta" else { throw XCTSkip("Beta phase") }
        XCTAssertEqual(SecItemCopyMatching(query("app.gugu.chat") as CFDictionary, nil), errSecItemNotFound)
        XCTAssertNil(try GuguIOSOwnerKeychain(bundleIdentifier: "app.gugu.chat.beta").read())
        func findWeb(_ view: UIView) -> WKWebView? {
            if let web = view as? WKWebView { return web }
            return view.subviews.lazy.compactMap { findWeb($0) }.first
        }
        var realWeb: WKWebView?
        for _ in 0..<120 {
            realWeb = UIApplication.shared.connectedScenes.compactMap { $0 as? UIWindowScene }
                .flatMap { $0.windows }.compactMap { findWeb($0) }.first
            if realWeb != nil { break }
            try await Task.sleep(nanoseconds: 250_000_000)
        }
        let web = try XCTUnwrap(realWeb, "The actual app scene must contain its packaged WebView")
        var loginVisible = false
        for _ in 0..<120 {
            loginVisible = (try? await web.evaluateJavaScript("(() => { const e = document.querySelector('.gugu-auth-login input'); if (!e) return false; const r = e.getBoundingClientRect(); return r.width > 0 && r.height > 0 && document.elementFromPoint(r.x + r.width/2, r.y + r.height/2) === e })()")) as? Bool == true
            if loginVisible { break }
            try await Task.sleep(nanoseconds: 250_000_000)
        }
        XCTAssertTrue(loginVisible, "The real packaged renderer must show the first-launch login form")
        let result = try await web.callAsyncJavaScript("const r = await window.Capacitor.Plugins.GuguAuthStorage.get({key:'sb-main'}); if (r.value === null) return true; const e = JSON.parse(r.value); return e.state === 'RETIRED_EMPTY' && Object.keys(e).length === 1", arguments: [:], in: nil, contentWorld: .page)
        XCTAssertEqual(result as? Bool, true, "The native bridge must expose only an empty login envelope")
        try await Task.sleep(nanoseconds: 1_000_000_000)
        let picture = try await web.takeSnapshot(configuration: nil)
        let attachment = XCTAttachment(image: picture); attachment.name = "beta-first-launch-login"; attachment.lifetime = .keepAlways
        add(attachment)
    }
    func testProductionLoginSlotIsRetained() throws {
        try isolatedSimulator()
        guard Bundle.main.bundleIdentifier == "app.gugu.chat" else { throw XCTSkip("Production phase") }
        var value: CFTypeRef?
        XCTAssertEqual(SecItemCopyMatching(query("app.gugu.chat").merging([kSecReturnData as String: true]) { _, n in n } as CFDictionary, &value), errSecSuccess)
        XCTAssertEqual(value as? Data, sentinel)
        XCTAssertEqual(SecItemDelete(query("app.gugu.chat") as CFDictionary), errSecSuccess)
    }
}
#endif
