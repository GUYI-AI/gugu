import Capacitor
import UIKit
import UserNotifications
import WebKit

final class GuguViewController: CAPBridgeViewController {
    private var imageViewerActive = false
    private var normalBackground: UIColor?
    private var textScaleScript: WKUserScript?
    private var documentPin: NSKeyValueObservation?
    private var keyboardObservers: [NSObjectProtocol] = []
    /// The part of the web view the keyboard was last told to be going to cover (@@@keyboard-told-to-page).
    private(set) var keyboardInset: CGFloat = 0
    /// Where the page was last told it ends: a move cut short leaves it short of the target.
    private var toldInset: CGFloat = 0
    deinit {
        for observer in keyboardObservers { NotificationCenter.default.removeObserver(observer) }
    }
    // @@@ios-status-bar-style - Named from this view's own appearance, not `.default`. With the system dark and Gugu light,
    // `.default` kept the system's white text through the cold-start cross-fade into the white app (Beta 1213 F58).
    override var preferredStatusBarStyle: UIStatusBarStyle {
        imageViewerActive || traitCollection.userInterfaceStyle == .dark ? .lightContent : .darkContent
    }

    override func traitCollectionDidChange(_ previous: UITraitCollection?) {
        super.traitCollectionDidChange(previous)
        if previous?.userInterfaceStyle != traitCollection.userInterfaceStyle { setNeedsStatusBarAppearanceUpdate() }
    }

    func setImageViewerActive(_ active: Bool) {
        if active == imageViewerActive { return }
        if active { normalBackground = view.backgroundColor }
        imageViewerActive = active
        view.backgroundColor = active ? .black : normalBackground
        setNeedsStatusBarAppearanceUpdate()
    }

    override func capacitorDidLoad() {
        do {
            let runtime = try GuguIOSAppRuntime.open()
            for plugin in try runtime.plugins() { bridge?.registerPluginInstance(plugin) }
        } catch {
            // A shell without validated packaged configuration cannot publish a
            // native owner or expose calendar access. Keep shared login usable.
            bridge?.registerPluginInstance(GuguAuthStoragePlugin())
            let code = (error as? GuguHostFailure)?.code ?? "native_setup_failed"
            NSLog("Gugu native identity unavailable (%@)", code)
        }
        bridge?.registerPluginInstance(GuguOwnServerPlugin())
        bridge?.registerPluginInstance(GuguTextSelectionPlugin())
        bridge?.registerPluginInstance(GuguSharePlugin())
        bridge?.registerPluginInstance(GuguImageViewerChromePlugin())
        bridge?.registerPluginInstance(GuguShellChromePlugin())
        bridge?.registerPluginInstance(GuguApplicationIconPlugin())
        bridge?.registerPluginInstance(GuguNotificationStylePlugin())
        bridge?.registerPluginInstance(GuguDeviceIdentityPlugin())
        installTextScale()
        NotificationCenter.default.addObserver(forName: UIContentSizeCategory.didChangeNotification, object: nil, queue: .main) { [weak self] _ in
            self?.installTextScale()
        }
    }

    // @@@text-scale - Dynamic Type reaches the page the way Android's font scale does (GuguPageScale.java): a number set
    // before the page's first script, which mobile/textScale.ts turns into text sizes. Body text at the default size is
    // 17 pt, so the scale is the body style's size over 17. A change while the app runs replaces the script for later
    // loads and tells the live page, which reloads itself.
    private func installTextScale() {
        guard let controller = webView?.configuration.userContentController else { return }
        let assign = "window.__guguFontScale=\(UIFontMetrics(forTextStyle: .body).scaledValue(for: 17) / 17);"
        if let old = textScaleScript {
            let others = controller.userScripts.filter { $0 !== old }
            controller.removeAllUserScripts()
            others.forEach(controller.addUserScript)
        }
        let script = WKUserScript(source: assign, injectionTime: .atDocumentStart, forMainFrameOnly: true)
        controller.addUserScript(script)
        textScaleScript = script
        webView?.evaluateJavaScript(assign + "window.dispatchEvent(new Event('gugu:font-scale'))")
    }

    override func viewDidLoad() {
        // An opaque web view is white until the page paints. Set before Capacitor starts the first load: it puts back
        // whatever it finds here when that load ends.
        webView?.isOpaque = false
        super.viewDidLoad()
        guard let content = webView else { return }
        Self.configureInspection(content, bundleIdentifier: Bundle.main.bundleIdentifier)
        // Capacitor uses the WebView as its root view. Give it a container rather than changing
        // that root's own frame on every layout pass. The phone shell then fills a safe viewport.
        let container = UIView(frame: content.frame)
        container.backgroundColor = GuguShellTheme.background
        content.backgroundColor = .clear
        content.scrollView.backgroundColor = .clear
        view = container
        container.addSubview(content)
        content.translatesAutoresizingMaskIntoConstraints = false
        NSLayoutConstraint.activate([
            content.topAnchor.constraint(equalTo: container.safeAreaLayoutGuide.topAnchor),
            content.bottomAnchor.constraint(equalTo: container.safeAreaLayoutGuide.bottomAnchor),
            content.leadingAnchor.constraint(equalTo: container.safeAreaLayoutGuide.leadingAnchor),
            content.trailingAnchor.constraint(equalTo: container.safeAreaLayoutGuide.trailingAnchor),
        ])
        tellPageTheKeyboard()
    }

    // @@@keyboard-told-to-page - The keyboard never changes the web view's size: a resized WKWebView shows its last
    // picture, cut at the new edge, for the frames before it draws the page at the new height (a sheet sitting at the old
    // bottom vanishes, a gap shows the window behind). The page is told how much of it the keyboard will cover, how long
    // the keyboard takes and on what curve, and leaves that space itself (mobile/usePhoneViewport.ts), so every frame is
    // the page's own. Android does the same (MobileShellChrome.java).
    // Each report has a phase, as on Android: "target" when the keyboard is about to move, "settled" when it rests where
    // it was going (told even when nothing changed), "interrupted" when it stopped elsewhere because another move began.
    // WKWebView still scrolls its own scroll view to reveal a focused field, with the keyboard's animation: the whole page
    // slides up under the shell. The phone page never scrolls its document, so the scroll view stays at zero.
    private func tellPageTheKeyboard() {
        keyboardObservers = [
            NotificationCenter.default.addObserver(forName: UIResponder.keyboardWillChangeFrameNotification, object: nil,
                                                   queue: .main) { [weak self] note in self?.keyboardWillChange(note) },
            NotificationCenter.default.addObserver(forName: UIResponder.keyboardDidChangeFrameNotification, object: nil,
                                                   queue: .main) { [weak self] note in self?.keyboardDidChange(note) },
        ]
        documentPin = webView?.scrollView.observe(\.contentOffset) { scroller, _ in
            guard scroller.contentOffset != .zero else { return }
            scroller.contentOffset = .zero
            scroller.layer.removeAllAnimations()
        }
    }

    private func keyboardWillChange(_ note: Notification) {
        guard let container = view, let inset = keyboardCover(note) else { return }
        keyboardInset = inset
        // Nothing to move: the page already ends there. After a move cut short, the old target is a move again.
        if inset == toldInset { return }
        let duration = note.userInfo?[UIResponder.keyboardAnimationDurationUserInfoKey] as? Double ?? 0
        let curve = note.userInfo?[UIResponder.keyboardAnimationCurveUserInfoKey] as? UInt ?? UInt(UIView.AnimationCurve.easeInOut.rawValue)
        let (milliseconds, easing) = Self.motion(duration: duration, curve: curve, in: container)
        tellPage(inset: inset, milliseconds: milliseconds, easing: easing, phase: "target")
    }

    private func keyboardDidChange(_ note: Notification) {
        guard let inset = keyboardCover(note) else { return }
        tellPage(inset: inset, milliseconds: 0, easing: "linear", phase: inset == keyboardInset ? "settled" : "interrupted")
    }

    private func tellPage(inset: CGFloat, milliseconds: Int, easing: String, phase: String) {
        toldInset = inset
        webView?.evaluateJavaScript("window.dispatchEvent(Object.assign(new Event('gugu:phone-keyboard'),"
            + " { visible: \(inset > 0), inset: \(inset), duration: \(milliseconds), easing: '\(easing)', phase: '\(phase)' }))")
    }

    /// How much of the web view the keyboard's end frame covers; nil when the keyboard is not this window's.
    private func keyboardCover(_ note: Notification) -> CGFloat? {
        guard let container = view, let content = webView, let screen = container.window?.windowScene?.screen,
              let end = note.userInfo?[UIResponder.keyboardFrameEndUserInfoKey] as? CGRect else { return nil }
        // A keyboard on another screen is not this window's. Before iOS 16.1 the notification names no screen.
        if let named = note.object as AnyObject?, named !== screen { return nil }
        // The frame is in the coordinates of this screen. Only a keyboard rising from this window's bottom edge covers the
        // page: a floating keyboard, or one beside or below a window that does not reach the screen's bottom, covers none.
        let over = screen.coordinateSpace.convert(end, to: container).intersection(container.bounds)
        let docked = !over.isNull && over.height > 0 && over.maxY >= container.bounds.maxY - 0.5
        let cover = docked ? content.frame.intersection(over) : .null
        return cover.isNull ? 0 : cover.height
    }

    /// The keyboard's own motion as CSS: UIKit turns a curve into a Core Animation timing (curve 7, the keyboard's, is a
    /// spring), which is read off an animation made with it rather than guessed.
    static func motion(duration: Double, curve: UInt, in container: UIView) -> (milliseconds: Int, easing: String) {
        guard duration > 0 else { return (0, "linear") }
        let probe = UIView()
        container.addSubview(probe)
        defer { probe.removeFromSuperview() }
        UIView.animate(withDuration: duration, delay: 0, options: UIView.AnimationOptions(rawValue: curve << 16)) { probe.alpha = 0.5 }
        let made = probe.layer.animationKeys()?.compactMap { probe.layer.animation(forKey: $0) }.first
        probe.layer.removeAllAnimations()
        if let spring = made as? CASpringAnimation {
            let settles = spring.settlingDuration
            let steps = 24
            let points = (0...steps).map { step in String(format: "%.4f", Self.spring(spring, at: settles * Double(step) / Double(steps))) }
            return (Int((settles * 1000).rounded()), "linear(\(points.joined(separator: ", ")))")
        }
        let timing = (made as? CABasicAnimation)?.timingFunction ?? CAMediaTimingFunction(name: .easeInEaseOut)
        var first = [Float](repeating: 0, count: 2), second = [Float](repeating: 0, count: 2)
        timing.getControlPoint(at: 1, values: &first)
        timing.getControlPoint(at: 2, values: &second)
        let bezier = [first[0], first[1], second[0], second[1]].map { String(format: "%.4f", $0) }.joined(separator: ", ")
        return (Int(((made?.duration ?? duration) * 1000).rounded()), "cubic-bezier(\(bezier))")
    }

    /// Where a spring from 0 to 1, at rest, is after `time` seconds.
    static func spring(_ spring: CASpringAnimation, at time: Double) -> Double {
        let mass = Double(spring.mass), stiffness = Double(spring.stiffness), damping = Double(spring.damping)
        let natural = (stiffness / mass).squareRoot()
        // Core Animation overdamps a spring only when asked (allowsOverdamping, iOS 17; never before): a heavier damping moves
        // as a critically damped one. The keyboard's curve 7 is such a spring (mass 3, stiffness 1000, damping 500, ratio
        // 4.6): read as overdamped it is at 0.70 when Core Animation has it settled.
        var ratio = damping / (2 * (stiffness * mass).squareRoot())
        if !overdamps(spring) { ratio = min(ratio, 1) }
        let velocity = Double(spring.initialVelocity)
        if ratio < 1 {
            let damped = natural * (1 - ratio * ratio).squareRoot()
            let decay = exp(-ratio * natural * time)
            return 1 - decay * (cos(damped * time) + (ratio * natural - velocity) / damped * sin(damped * time))
        }
        if ratio == 1 { return 1 - exp(-natural * time) * (1 + (natural - velocity) * time) }
        let root = natural * (ratio * ratio - 1).squareRoot()
        let fast = -ratio * natural - root, slow = -ratio * natural + root
        return 1 + ((velocity + slow) * exp(fast * time) - (velocity + fast) * exp(slow * time)) / (fast - slow)
    }

    private static func overdamps(_ spring: CASpringAnimation) -> Bool {
        if #available(iOS 17.0, *) { return spring.allowsOverdamping }
        return false
    }

    /// Internal Beta diagnostics only; never inherit Capacitor's debug-build default in production.
    static func configureInspection(_ content: WKWebView, bundleIdentifier: String?) {
        if #available(iOS 16.4, *) {
            content.isInspectable = bundleIdentifier == "app.gugu.chat.beta"
        }
    }
}

// @@@ios-shell-theme - The strips behind the status bar and the home indicator are native, outside the page. The window
// takes the page's theme preference, so the strips, the status bar's text and native sheets all follow it. The last
// preference is kept because a cold start draws the window before the page can tell it (StartupTheme.java does the same).
enum GuguShellTheme {
    private static let key = "gugu-shell-theme"
    /// The page's `--bg` in tokens.css, light and dark.
    static let background = UIColor { $0.userInterfaceStyle == .dark ? UIColor(white: 15 / 255, alpha: 1) : .white }
    static var saved: UIUserInterfaceStyle { style(UserDefaults.standard.string(forKey: key)) ?? .unspecified }

    static func style(_ preference: String?) -> UIUserInterfaceStyle? {
        switch preference {
        case "light": return .light
        case "dark": return .dark
        case "system": return .unspecified
        default: return nil
        }
    }

    static func save(_ preference: String) { UserDefaults.standard.set(preference, forKey: key) }
}

/// Whether a notification drops down from the top of the screen (Settings → Gugu → Notifications → Banners).
@objc(GuguNotificationStylePlugin)
public final class GuguNotificationStylePlugin: CAPPlugin, CAPBridgedPlugin {
    public let identifier = "GuguNotificationStylePlugin"
    public let jsName = "GuguNotificationStyle"
    public let pluginMethods: [CAPPluginMethod] = [CAPPluginMethod(name: "read", returnType: CAPPluginReturnPromise)]

    @objc public func read(_ call: CAPPluginCall) {
        UNUserNotificationCenter.current().getNotificationSettings { settings in
            let style: String
            switch settings.alertSetting == .enabled ? settings.alertStyle : .none {
            case .banner: style = "banner"
            case .alert: style = "alert"
            default: style = "none"
            }
            call.resolve(["style": style])
        }
    }
}

/// The iOS side of `syncTone` (capacitorShellChrome.ts); Android's is MobileShellChrome.java.
@objc(GuguShellChromePlugin)
public final class GuguShellChromePlugin: CAPPlugin, CAPBridgedPlugin {
    public let identifier = "GuguShellChromePlugin"
    public let jsName = "GuguShellChrome"
    public let pluginMethods: [CAPPluginMethod] = [CAPPluginMethod(name: "syncTone", returnType: CAPPluginReturnPromise)]

    @objc public func syncTone(_ call: CAPPluginCall) {
        guard let preference = call.getString("preference"), let style = GuguShellTheme.style(preference) else {
            call.reject("preference must be light, dark or system")
            return
        }
        GuguShellTheme.save(preference)
        DispatchQueue.main.async {
            guard let window = self.bridge?.viewController?.view.window else { call.reject("Window unavailable"); return }
            window.overrideUserInterfaceStyle = style
            call.resolve()
        }
    }
}

/// The device identifier for the per-device free-credit claim (startPhoneFreeCredits.ts); Android's is ANDROID_ID in
/// GuguPhoneActionsPlugin.java. identifierForVendor stays the same across reinstalls while any app from this vendor
/// remains on the device. The page only sends its sha256 to the cloud (shared/device-free-credits.ts).
@objc(GuguDeviceIdentityPlugin)
public final class GuguDeviceIdentityPlugin: CAPPlugin, CAPBridgedPlugin {
    public let identifier = "GuguDeviceIdentityPlugin"
    public let jsName = "GuguDeviceIdentity"
    public let pluginMethods: [CAPPluginMethod] = [CAPPluginMethod(name: "freeCreditsDeviceId", returnType: CAPPluginReturnPromise)]

    @objc public func freeCreditsDeviceId(_ call: CAPPluginCall) {
        DispatchQueue.main.async {
            // nil until the device is unlocked after a restart; the claim asks again on the next launch.
            guard let id = UIDevice.current.identifierForVendor?.uuidString else {
                call.reject("identifierForVendor unavailable", "unavailable")
                return
            }
            call.resolve(["id": id])
        }
    }
}

// iOS-only capability: the shared viewer never changes Android or desktop chrome.
@objc(GuguImageViewerChromePlugin)
public final class GuguImageViewerChromePlugin: CAPPlugin, CAPBridgedPlugin {
    public let identifier = "GuguImageViewerChromePlugin"
    public let jsName = "GuguImageViewerChrome"
    public let pluginMethods: [CAPPluginMethod] = [CAPPluginMethod(name: "setActive", returnType: CAPPluginReturnPromise)]

    @objc public func setActive(_ call: CAPPluginCall) {
        guard let active = call.getBool("active") else { call.reject("Missing active state"); return }
        DispatchQueue.main.async {
            guard let controller = self.bridge?.viewController as? GuguViewController else {
                call.reject("Image viewer controller unavailable")
                return
            }
            controller.setImageViewerActive(active)
            call.resolve()
        }
    }
}

/// Saves the self-hosted server for native code, then starts the app's native side and page again so that nothing
/// keeps the backend it opened with.
@objc(GuguOwnServerPlugin)
final class GuguOwnServerPlugin: CAPPlugin, CAPBridgedPlugin {
    let identifier = "GuguOwnServerPlugin"
    let jsName = "GuguOwnServer"
    let pluginMethods: [CAPPluginMethod] = [
        CAPPluginMethod(name: "set", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "clear", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "certificateFault", returnType: CAPPluginReturnPromise)
    ]

    /// Why the page could not reach an address, when it was the certificate: "cert", "cert-expired" or "".
    /// The handshake is under the system's own trust, nothing relaxed.
    @objc func certificateFault(_ call: CAPPluginCall) {
        guard let text = call.getString("url"), text.hasPrefix("https://"), let url = URL(string: text) else {
            call.reject("invalid_server"); return
        }
        var request = URLRequest(url: url, cachePolicy: .reloadIgnoringLocalCacheData, timeoutInterval: 5)
        request.httpMethod = "HEAD"
        URLSession(configuration: .ephemeral).dataTask(with: request) { _, _, error in
            let failure = error as? URLError
            switch failure?.code {
            case .serverCertificateHasBadDate?: call.resolve(["fault": "cert-expired"])
            case .serverCertificateUntrusted?, .serverCertificateHasUnknownRoot?, .serverCertificateNotYetValid?:
                // An expired certificate also arrives as untrusted; its trust object says which it was.
                var why: CFError?
                let expired = failure?.failureURLPeerTrust.map { !SecTrustEvaluateWithError($0, &why) } == true
                    && why.map(CFErrorGetCode) == Int(errSecCertificateExpired)
                call.resolve(["fault": expired ? "cert-expired" : "cert"])
            default: call.resolve(["fault": ""])
            }
        }.resume()
    }

    @objc func set(_ call: CAPPluginCall) {
        guard let url = call.getString("url"), url.hasPrefix("https://"),
              let key = call.getString("anonKey"), !key.isEmpty else { call.reject("invalid_server"); return }
        UserDefaults.standard.set(["url": url, "anonKey": key], forKey: GuguIOSBackendConfiguration.ownServerDefaultsKey)
        restart(call)
    }

    @objc func clear(_ call: CAPPluginCall) {
        UserDefaults.standard.removeObject(forKey: GuguIOSBackendConfiguration.ownServerDefaultsKey)
        restart(call)
    }

    private func restart(_ call: CAPPluginCall) {
        DispatchQueue.main.async {
            call.resolve()
            guard let window = self.bridge?.viewController?.view.window else { return }
            GuguIOSAppRuntime.forget()
            window.rootViewController = UIStoryboard(name: "Main", bundle: nil).instantiateInitialViewController()
        }
    }
}
