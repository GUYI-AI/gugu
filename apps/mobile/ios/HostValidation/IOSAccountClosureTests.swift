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
// The page's theme, not the device's, colours the native strips behind the status bar and the home indicator.
@MainActor
final class IOSShellThemeTests: XCTestCase {
    func testStripsTakeThePagesTheme() async throws {
        let controller = try XCTUnwrap(UIApplication.shared.connectedScenes.compactMap { $0 as? UIWindowScene }
            .flatMap { $0.windows }.compactMap { $0.rootViewController as? GuguViewController }.first)
        let web = try XCTUnwrap(controller.webView)
        for _ in 0..<120 where web.isLoading { try await Task.sleep(nanoseconds: 250_000_000) }
        XCTAssertFalse(web.isOpaque, "An opaque web view flashes white before a dark page paints")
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
            var white: CGFloat = -1
            XCTAssertTrue(try XCTUnwrap(controller.view.backgroundColor).resolvedColor(with: controller.traitCollection).getWhite(&white, alpha: nil))
            XCTAssertEqual(white, level, accuracy: 0.001)
        }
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
        return (controller, try XCTUnwrap(controller.webView), container, try XCTUnwrap(container.window))
    }

    /// The keyboard's end frame as UIKit gives it: in the screen's coordinates, with the screen as the object.
    private func keyboard(_ end: CGRect, on window: UIWindow) {
        NotificationCenter.default.post(name: UIResponder.keyboardWillChangeFrameNotification, object: window.windowScene?.screen,
                                        userInfo: [UIResponder.keyboardFrameEndUserInfoKey: end])
    }

    private func docked(_ height: CGFloat, on window: UIWindow) -> CGRect {
        let screen = window.screen.bounds
        return CGRect(x: 0, y: screen.maxY - height, width: screen.width, height: height)
    }

    func testWebViewEndsAtTheKeyboardAndNeverPans() throws {
        let (_, web, container, window) = try shell()
        let resting = container.bounds.maxY - container.safeAreaInsets.bottom
        keyboard(docked(336, on: window), on: window)
        XCTAssertEqual(web.frame.maxY, window.screen.bounds.maxY - 336, accuracy: 0.5)
        // WKWebView reveals a focused field by scrolling itself, with the keyboard's animation.
        web.scrollView.setContentOffset(CGPoint(x: 0, y: 336), animated: true)
        XCTAssertEqual(web.scrollView.contentOffset, .zero)
        XCTAssertNil(web.scrollView.layer.animationKeys())
        keyboard(docked(0, on: window), on: window)
        XCTAssertEqual(web.frame.maxY, resting, accuracy: 0.5)
    }

    // A window that does not start at the top of the screen (Stage Manager): the keyboard's screen top is not its window top.
    func testAWindowLowerOnTheScreenEndsAtTheKeyboardsScreenTop() throws {
        let (_, web, container, window) = try shell()
        let original = window.frame
        defer {
            window.frame = original
            keyboard(docked(0, on: window), on: window)
        }
        window.frame = CGRect(x: original.minX, y: original.minY + 100, width: original.width, height: original.height - 100)
        container.layoutIfNeeded()
        keyboard(docked(336, on: window), on: window)
        XCTAssertEqual(web.frame.maxY, window.screen.bounds.maxY - 336 - window.frame.minY, accuracy: 0.5)
    }

    // A floating keyboard, or one in the window beside this one, covers nothing here.
    func testAKeyboardOutsideTheWindowLeavesThePageWhole() throws {
        let (_, web, container, window) = try shell()
        let resting = container.bounds.maxY - container.safeAreaInsets.bottom
        let screen = window.screen.bounds
        keyboard(CGRect(x: screen.maxX + 20, y: screen.midY, width: 320, height: 260), on: window)
        XCTAssertEqual(web.frame.maxY, resting, accuracy: 0.5)
        keyboard(docked(0, on: window), on: window)
    }

    // Undocking a keyboard into a floating one mid-window: it overlaps the page but not its bottom edge.
    func testAFloatingKeyboardOverThePageGivesBackTheDockedCut() throws {
        let (_, web, container, window) = try shell()
        let resting = container.bounds.maxY - container.safeAreaInsets.bottom
        let screen = window.screen.bounds
        keyboard(docked(336, on: window), on: window)
        XCTAssertLessThan(web.frame.maxY, resting - 300)
        keyboard(CGRect(x: screen.midX - 160, y: screen.midY - 130, width: 320, height: 260), on: window)
        XCTAssertEqual(web.frame.maxY, resting, accuracy: 0.5)
        keyboard(docked(0, on: window), on: window)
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
