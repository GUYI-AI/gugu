import Foundation

@MainActor
private final class Icons: GuguIconSystem {
    var current: String?
    var active = true
    var supported = true
    var changes: [String?] = []
    private var completion: (@MainActor (Error?) -> Void)?

    func change(to name: String?, completion: @escaping @MainActor (Error?) -> Void) {
        precondition(self.completion == nil, "Only one UIKit request at a time")
        changes.append(name)
        self.completion = completion
    }

    func finish(_ error: Error? = nil, applied: Bool = true) {
        let callback = completion!
        completion = nil
        if error == nil && applied { current = changes.last! }
        callback(error)
    }
}

@main
struct IconChecks {
    @MainActor static func main() {
        let device = Icons()
        let sample = "GuguIcon-sample"
        let other = "GuguIcon-other"
        let icon: [String: Any] = ["CFBundleIconFiles": ["sample"]]
        let info: [String: Any] = [
            "CFBundleIcons": ["CFBundleAlternateIcons": [sample: icon, other: icon]],
            "CFBundleIcons~ipad": ["CFBundleAlternateIcons": [sample: icon]],
        ]
        let phone = GuguApplicationIcon(system: device, info: info, isPad: false)
        let pad = GuguApplicationIcon(system: device, info: info, isPad: true)
        var successes = 0
        var failures: [Error] = []
        func record(_ error: Error?) {
            if let error { failures.append(error) } else { successes += 1 }
        }

        for id in ["auto", "", "Default", "../other", "unknown", "sample.png", "other"] {
            pad.apply(id, completion: record)
        }
        precondition(failures.count == 7 && device.changes.isEmpty)
        device.current = sample
        pad.apply("sample", completion: record)
        precondition(successes == 1 && device.changes.isEmpty, "No alert on cold launch")

        device.active = false
        phone.apply("default", completion: record)
        phone.apply("other", completion: record)
        precondition(failures.count == 8 && device.changes.isEmpty, "Discard superseded background work")
        device.active = true
        phone.resume()
        phone.resume()
        phone.apply("other", completion: record)
        phone.apply("default", completion: record)
        precondition(device.changes == [other] && successes == 1)
        device.active = false
        device.finish()
        precondition(successes == 3 && device.changes == [other])
        device.active = true
        phone.resume()
        precondition(device.changes == [other, nil])
        device.finish()
        precondition(successes == 4 && device.current == nil)

        let denied = NSError(domain: "test", code: 1)
        pad.apply("sample", completion: record)
        device.finish(denied)
        precondition((failures.last! as NSError).domain == denied.domain && successes == 4)
        pad.resume()
        precondition(device.changes.count == 3, "Activation cannot retry a failed change")
        pad.apply("sample", completion: record)
        device.finish(applied: false)
        precondition(failures.count == 10 && successes == 4, "Read back the requested icon before resolving")

        let empty = GuguApplicationIcon(system: device, info: [:], isPad: false)
        device.supported = false
        empty.apply("default", completion: record)
        empty.apply("sample", completion: record)
        precondition(successes == 5 && failures.count == 11 && device.changes.count == 4)
        device.current = sample
        empty.apply("default", completion: record)
        precondition(failures.count == 12 && successes == 5, "Never claim a reset if the system forbids it")
        device.supported = true
        empty.apply("default", completion: record)
        precondition(device.changes.count == 5 && device.changes.last! == nil)
        device.finish()
        precondition(successes == 6 && device.current == nil)
    }
}
