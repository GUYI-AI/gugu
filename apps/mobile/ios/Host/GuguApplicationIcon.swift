import Foundation

@MainActor
protocol GuguIconSystem {
    var current: String? { get }
    var active: Bool { get }
    var supported: Bool { get }
    func change(to name: String?, completion: @escaping @MainActor (Error?) -> Void)
}

/// Only UIKit knows which icon survived a cold launch or an update.
@MainActor
final class GuguApplicationIcon {
    enum Failure: String, Error {
        case unknown = "Unknown application icon"
        case unsupported = "Application icon changes unavailable"
        case superseded = "Application icon request superseded"
        case unchanged = "Application icon change not applied"
    }

    private struct Request {
        let name: String?
        var completions: [(Error?) -> Void]

        func finish(_ error: Error?) {
            for completion in completions { completion(error) }
        }
    }

    private let system: GuguIconSystem
    private let alternates: Set<String>
    private var running: Request?
    private var waiting: Request?

    init(system: GuguIconSystem, info: [String: Any], isPad: Bool) {
        self.system = system
        let tablet = isPad ? info["CFBundleIcons~ipad"] : nil
        let icons = (tablet ?? info["CFBundleIcons"]) as? [String: Any]
        let names = icons?["CFBundleAlternateIcons"] as? [String: Any] ?? [:]
        alternates = Set(names.keys)
    }

    func apply(_ id: String, completion: @escaping (Error?) -> Void) {
        let name: String? = id == "default" ? nil : "GuguIcon-" + id
        if let name, !alternates.contains(name) {
            completion(Failure.unknown)
            return
        }
        // One system prompt per actual change. While inactive, only the latest backend matters.
        if let waiting, waiting.name == name {
            self.waiting?.completions.append(completion)
            resume()
            return
        }
        let replaced = waiting
        waiting = nil
        if let running, running.name == name {
            self.running?.completions.append(completion)
        } else {
            waiting = Request(name: name, completions: [completion])
        }
        replaced?.finish(Failure.superseded)
        resume()
    }

    func resume() {
        guard running == nil, let request = waiting else { return }
        // An empty catalog may disable changes. A phone already on its primary icon needs none.
        if system.current == request.name {
            waiting = nil
            request.finish(nil)
            return
        }
        guard system.active else { return }
        waiting = nil
        guard system.supported else {
            request.finish(Failure.unsupported)
            return
        }
        running = request
        system.change(to: request.name) { [self] error in
            let finished = running
            running = nil
            if let error { finished?.finish(error) }
            else { finished?.finish(system.current == request.name ? nil : Failure.unchanged) }
            resume()
        }
    }
}
