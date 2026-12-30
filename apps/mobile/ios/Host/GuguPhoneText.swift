import Foundation

/// What this phone's host says to a person, in the App language. The sentences are the host catalog's `phoneHost` section,
/// written beside the packaged runtime by the build (scripts/build/build-ios-agent.mjs), so both phone hosts share them.
enum GuguPhoneText {
    private static let lock = NSLock()
    private static var locale = systemLocale()
    private static let texts: [String: [String: String]] = {
        guard let url = Bundle.main.url(forResource: "phone-text", withExtension: "json", subdirectory: "HostRuntime"),
              let data = try? Data(contentsOf: url) else { return [:] }
        return (try? JSONDecoder().decode([String: [String: String]].self, from: data)) ?? [:]
    }()

    /// The App sends its language with every configuration. A language this build has no text in changes nothing.
    static func use(locale value: String) {
        lock.lock(); defer { lock.unlock() }
        if texts[value] != nil { locale = value }
    }

    /// The language in use, for the packaged runtime, which writes a calendar action's question itself.
    static var current: String {
        lock.lock(); defer { lock.unlock() }
        return locale
    }

    /// A key that is missing shows as itself: a unit test keeps the ones used here in the catalog.
    static func say(_ key: String) -> String {
        lock.lock(); defer { lock.unlock() }
        return texts[locale]?[key] ?? key
    }

    /// Until the App has sent one: the phone's own languages, by the App's rule (`resolveSystemLocale`).
    private static func systemLocale() -> String {
        for language in Locale.preferredLanguages {
            if language.lowercased().hasPrefix("zh") { return "zh-CN" }
            if language.lowercased().hasPrefix("en") { return "en-US" }
        }
        return "zh-CN"
    }
}
