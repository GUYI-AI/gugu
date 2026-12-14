import Capacitor
import UIKit
import WebKit

final class GuguViewController: CAPBridgeViewController {
    private var imageViewerActive = false
    private var normalBackground: UIColor?
    private var textScaleScript: WKUserScript?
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
        bridge?.registerPluginInstance(GuguTextSelectionPlugin())
        bridge?.registerPluginInstance(GuguSharePlugin())
        bridge?.registerPluginInstance(GuguImageViewerChromePlugin())
        bridge?.registerPluginInstance(GuguShellChromePlugin())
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
            // nil until the device is unlocked after a restart; the claim retries later.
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
