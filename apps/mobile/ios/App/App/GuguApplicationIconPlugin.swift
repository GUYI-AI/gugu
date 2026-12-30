import Capacitor
import UIKit

@MainActor
private struct ApplicationIcons: GuguIconSystem {
    var current: String? { UIApplication.shared.alternateIconName }
    var active: Bool { UIApplication.shared.applicationState == .active }
    var supported: Bool { UIApplication.shared.supportsAlternateIcons }

    func change(to name: String?, completion: @escaping @MainActor (Error?) -> Void) {
        UIApplication.shared.setAlternateIconName(name) { error in
            DispatchQueue.main.async { completion(error) }
        }
    }
}

@objc(GuguApplicationIconPlugin)
public final class GuguApplicationIconPlugin: CAPPlugin, CAPBridgedPlugin {
    public let identifier = "GuguApplicationIconPlugin"
    public let jsName = "GuguApplicationIcon"
    public let pluginMethods: [CAPPluginMethod] = [CAPPluginMethod(name: "apply", returnType: CAPPluginReturnPromise)]

    @MainActor private static let icons = GuguApplicationIcon(
        system: ApplicationIcons(), info: Bundle.main.infoDictionary ?? [:], isPad: UIDevice.current.userInterfaceIdiom == .pad
    )

    public override func load() {
        NotificationCenter.default.addObserver(self, selector: #selector(activated(_:)),
                                               name: UIApplication.didBecomeActiveNotification, object: nil)
    }

    @objc private func activated(_ notification: Notification) {
        DispatchQueue.main.async { Self.icons.resume() }
    }

    @objc public func apply(_ call: CAPPluginCall) {
        guard let id = call.getString("id") else { call.reject("Missing application icon id"); return }
        DispatchQueue.main.async {
            Self.icons.apply(id) { error in
                if let failure = error as? GuguApplicationIcon.Failure { call.reject(failure.rawValue) }
                else if let error { call.reject(error.localizedDescription) }
                else { call.resolve() }
            }
        }
    }
}
