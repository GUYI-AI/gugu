import Capacitor
import UIKit
import WebKit

final class GuguViewController: CAPBridgeViewController {
    private var imageViewerActive = false
    private var normalBackground: UIColor?
    private var textScaleScript: WKUserScript?
    private var documentPin: NSKeyValueObservation?
    /// The page's last picture, held over the web view while the page draws at a new height (@@@keyboard-ends-web-view).
    private(set) var lastPicture: UIView?
    private var heightChanges = 0
    private var keyboardBound: CGRect?
    private var keyboardObservers: [NSObjectProtocol] = []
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
        bridge?.registerPluginInstance(GuguTextSelectionPlugin())
        bridge?.registerPluginInstance(GuguSharePlugin())
        bridge?.registerPluginInstance(GuguImageViewerChromePlugin())
        bridge?.registerPluginInstance(GuguShellChromePlugin())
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
        let bottom = content.bottomAnchor.constraint(equalTo: container.safeAreaLayoutGuide.bottomAnchor)
        NSLayoutConstraint.activate([
            content.topAnchor.constraint(equalTo: container.safeAreaLayoutGuide.topAnchor),
            bottom,
            content.leadingAnchor.constraint(equalTo: container.safeAreaLayoutGuide.leadingAnchor),
            content.trailingAnchor.constraint(equalTo: container.safeAreaLayoutGuide.trailingAnchor),
        ])
        endAtKeyboard(bottom)
    }

    // @@@keyboard-ends-web-view - The web view ends where the keyboard will end, set without animation, as Android's
    // window resizes; the page lays out in the space left and sees one height (innerHeight is its visual viewport).
    // WKWebView instead scrolls its own scroll view to reveal the focused field, by the keyboard's height and with the
    // keyboard's animation: the whole page, header first, slides down mid-screen and the page under the conversation,
    // tab bar and all, shows. The phone page never scrolls its document (the shell is fixed and scrolls inside itself),
    // so the scroll view stays at zero. Following keyboardLayoutGuide instead animates the web view's frame, which
    // slides the page the same way.
    // A rising keyboard cuts the web view as it starts to move. WKWebView drops what lies below its new end at once but
    // draws the page at the new height only a few frames later: the bottom of the page, the input with it, would show
    // nothing meanwhile. The last picture of the page stays on top until the page has drawn a frame at the new height.
    // A falling keyboard gives the space back once it is down: the page laid out at full height before that would put
    // its input under the keyboard still on screen.
    private func endAtKeyboard(_ bottom: NSLayoutConstraint) {
        for (name, rising) in [(UIResponder.keyboardWillChangeFrameNotification, true), (UIResponder.keyboardDidChangeFrameNotification, false)] {
            keyboardObservers.append(NotificationCenter.default.addObserver(forName: name, object: nil, queue: .main) { [weak self] note in
                self?.followKeyboard(note, rising: rising, bottom: bottom)
            })
        }
        documentPin = webView?.scrollView.observe(\.contentOffset) { scroller, _ in
            guard scroller.contentOffset != .zero else { return }
            scroller.contentOffset = .zero
            scroller.layer.removeAllAnimations()
        }
    }

    private func followKeyboard(_ note: Notification, rising: Bool, bottom: NSLayoutConstraint) {
        guard let container = view, let content = webView, let screen = container.window?.windowScene?.screen,
              let end = note.userInfo?[UIResponder.keyboardFrameEndUserInfoKey] as? CGRect else { return }
        // A keyboard on another screen is not this window's: it neither cuts the page nor gives the space back. The
        // notification names its screen (none on older systems, which have one).
        if let named = note.object as AnyObject?, named !== screen { return }
        // A keyboard that arrives where an earlier change was bound is stale: it was sent back before it got there.
        if rising { keyboardBound = end } else if end != keyboardBound { return }
        // The frame is in the coordinates of this screen. Only the part over this window counts, and only when it rises
        // from the window's bottom edge: a floating keyboard, or one beside or below a window that does not reach the
        // screen's bottom, leaves the page whole. The web view already ends at the safe area.
        let cover = screen.coordinateSpace.convert(end, to: container).intersection(container.bounds)
        let docked = !cover.isNull && cover.height > 0 && cover.maxY >= container.bounds.maxY - 0.5
        let constant = docked ? -max(0, cover.height - container.safeAreaInsets.bottom) : 0
        if rising ? constant >= bottom.constant : constant == bottom.constant { return }
        UIView.performWithoutAnimation {
            var whole = false
            let image = rising && lastPicture == nil ? UIGraphicsImageRenderer(bounds: content.bounds).image { _ in
                whole = content.drawHierarchy(in: content.bounds, afterScreenUpdates: false)
            } : nil
            if let image, whole {
                let picture = UIImageView(image: image)
                picture.frame = content.frame
                container.insertSubview(picture, aboveSubview: content)
                lastPicture = picture
            }
            bottom.constant = constant
            container.layoutIfNeeded()
        }
        // Only the page drawn at the latest height takes the picture away: answers and timeouts of an earlier height
        // are spent. A frame the page draws once it has its new height (innerHeight is whole points) reaches the screen
        // before the page's answer to the next frame does. A page that does not get there within 30 frames, or cannot
        // answer at all (it is navigating away, or suspended), is shown as it is half a second after the last change.
        heightChanges += 1
        guard lastPicture != nil else { return }
        let change = heightChanges
        let release = { [weak self] in
            guard let self, heightChanges == change else { return }
            lastPicture?.removeFromSuperview()
            lastPicture = nil
        }
        let drawn = "await new Promise((done, fail) => { let left = 30; const wait = () => Math.abs(innerHeight - height) < 1"
            + " ? requestAnimationFrame(() => requestAnimationFrame(done)) : --left ? requestAnimationFrame(wait) : fail(); wait() })"
        content.callAsyncJavaScript(drawn, arguments: ["height": content.bounds.height], in: nil, in: .page) {
            if case .success = $0 { release() }
        }
        DispatchQueue.main.asyncAfter(deadline: .now() + 0.5, execute: release)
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
