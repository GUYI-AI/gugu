// Keychain: read one generic password in this process, for importing logins from a Chromium browser (its "<Browser> Safe
// Storage" secret). Reading it here instead of through /usr/bin/security makes macOS's dialogs name Gugu. They still come
// twice in a row: the item is another program's, and macOS checks its access list and then its partition list.
// The secret goes back only in the reply; it is never written to stderr, an error message or details.
import Foundation
import Security

func registerKeychain(_ r: Router) {
    /// { service, account } → { password }. A refusal, a missing item or a keychain that cannot ask (no window session) is
    /// its own error code, so the caller can tell the person which one it was.
    r.on("keychain.genericPassword") { p in
        let service = try p.requireString("service")
        let account = try p.requireString("account")
        let query: [String: Any] = [
            kSecClass as String: kSecClassGenericPassword,
            kSecAttrService as String: service,
            kSecAttrAccount as String: account,
            kSecReturnData as String: true,
            kSecMatchLimit as String: kSecMatchLimitOne,
        ]
        var item: CFTypeRef?
        let status = SecItemCopyMatching(query as CFDictionary, &item)
        switch status {
        case errSecSuccess:
            guard let data = item as? Data, let password = String(data: data, encoding: .utf8) else {
                throw HelperError.failed("The keychain item \(service) is not text")
            }
            return ["password": password]
        case errSecItemNotFound:
            throw HelperError(code: "not_found", message: "No keychain item \(service)")
        case errSecUserCanceled, errSecAuthFailed:
            throw HelperError(code: "denied", message: "macOS did not allow reading \(service) from the keychain")
        case errSecInteractionNotAllowed:
            throw HelperError(code: "interaction_not_allowed", message: "macOS could not ask for permission to read \(service) (no window session)")
        default:
            throw HelperError.failed("Reading \(service) from the keychain failed (OSStatus \(status))")
        }
    }
}
