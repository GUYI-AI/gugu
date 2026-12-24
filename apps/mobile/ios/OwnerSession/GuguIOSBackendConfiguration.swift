import Foundation

struct GuguIOSBackendConfiguration: Decodable {
    let version: Int
    let supabaseUrl: String
    let anonKey: String

    func baseURL() throws -> URL {
        guard version == 1, let url = URL(string: supabaseUrl), url.scheme == "https", url.host != nil,
              url.user == nil, url.password == nil, url.query == nil, url.fragment == nil,
              !anonKey.isEmpty, anonKey.utf8.count <= 16384,
              !anonKey.contains("\r"), !anonKey.contains("\n") else { throw Self.invalid() }
        return url
    }

    /// The self-hosted server typed on the sign-in screen; it replaces the packaged backend.
    static let ownServerDefaultsKey = "gugu.own-server"

    static func load(bundle: Bundle = .main, defaults: UserDefaults = .standard) throws -> GuguIOSBackendConfiguration {
        if let own = defaults.dictionary(forKey: ownServerDefaultsKey) as? [String: String] {
            let typed = GuguIOSBackendConfiguration(version: 1, supabaseUrl: own["url"] ?? "", anonKey: own["anonKey"] ?? "")
            _ = try typed.baseURL()
            return typed
        }
        guard let path = bundle.url(forResource: "GuguBackend", withExtension: "json", subdirectory: "HostRuntime") else { throw invalid() }
        let bytes = try Data(contentsOf: path)
        guard bytes.count <= 32768 else { throw invalid() }
        let configuration = try JSONDecoder().decode(Self.self, from: bytes)
        _ = try configuration.baseURL()
        return configuration
    }

    private static func invalid() -> GuguHostFailure {
        GuguHostFailure(code: "backend_not_configured", message: "Packaged iOS backend configuration is missing or invalid")
    }
}
