import Foundation

// A publication stop for an owner whose token expired in background used to need the server to verify that expired
// token before any later Keychain write, so the same login's refreshed session could never be written.
let owner = "11111111-1111-4111-8111-111111111111"
let installation = "33333333-3333-4333-8333-333333333333"
let authSession = "44444444-4444-4444-8444-444444444444"
let otherSession = "55555555-5555-4555-8555-555555555555"
func jwt(_ session: String, _ nonce: String) throws -> String {
    let bytes = try JSONSerialization.data(withJSONObject: ["sub": owner, "session_id": session, "nonce": nonce], options: .sortedKeys)
    return "fixture." + bytes.base64EncodedString().replacingOccurrences(of: "+", with: "-")
        .replacingOccurrences(of: "/", with: "_").replacingOccurrences(of: "=", with: "") + ".synthetic"
}
let expiredToken = try jwt(authSession, "before-background")
let refreshedToken = try jwt(authSession, "refreshed")
let otherLoginToken = try jwt(otherSession, "new-login")
let root = URL(fileURLWithPath: ProcessInfo.processInfo.environment["GUGU_OWNER_TEST_ROOT"]!)

var count = 0
func check(_ value: @autoclosure () throws -> Bool, _ label: String) {
    do { guard try value() else { print("FAIL \(label)"); exit(1) }; count += 1; print("PASS \(label)") }
    catch { print("FAIL \(label): \(error)"); exit(1) }
}
func succeeded<T>(_ result: Result<T, Error>?) -> Bool { if case .success? = result { return true }; return false }

final class Fixture {
    let store: GuguIOSOwnerRetirementStore
    var stored: GuguIOSStoredSession? = .init(ownerId: owner, accessToken: expiredToken, expiresAt: Date(timeIntervalSince1970: 3000))
    var now = Date(timeIntervalSince1970: 1000)
    var verifies: [(Result<String, Error>) -> Void] = []
    var stops = 0
    var nativeRetirements = 0
    init(_ directory: URL) throws {
        try FileManager.default.createDirectory(at: directory, withIntermediateDirectories: true)
        store = GuguIOSOwnerRetirementStore(directory: directory)
    }
    func session() -> GuguIOSOwnerSession {
        GuguIOSOwnerSession(readStored: { self.stored }, installationId: { installation },
            verifyUser: { _, done in self.verifies.append(done) }, stopNative: { self.stops += 1; $0(.success(())) },
            retireNative: { _, done in self.nativeRetirements += 1; done(.success(())) }, retirementStore: store, now: { self.now })
    }
    /// The 0.3.9 path: published, suspended past expiry, and on resume the publication was withdrawn. Its cleanup sent
    /// the expired token to the server, which refused it, leaving the durable publication-only record behind.
    func stuckPublicationStop() throws -> GuguIOSOwnerSession {
        let session = session()
        var published: Result<GuguIOSHostBinding, Error>?
        session.publish(ownerId: owner, accessToken: expiredToken) { published = $0 }
        verifies.removeFirst()(.success(owner))
        check(succeeded(published), "the login is published before background")
        now = Date(timeIntervalSince1970: 4000)
        var retired: Result<Void, Error>?
        session.retire(expectedOwnerId: owner) { retired = $0 }
        check(verifies.count == 1, "a withdrawn publication asks the server to verify the stored token")
        verifies.removeFirst()(.failure(GuguHostFailure(code: "auth_check_failed", message: "token is expired")))
        let record = try store.snapshot()
        check(!succeeded(retired) && record?.isPublicationOnly == true && record?.cleanupComplete == false,
              "a refused verification leaves the publication-only record")
        return session
    }
}

// Same login, refreshed token, in a fresh process (an App updated from the version that left the record behind).
let refresh = try Fixture(root.appendingPathComponent("refresh"))
_ = try refresh.stuckPublicationStop()
let upgraded = refresh.session()
let stopsBefore = refresh.stops
var permit: Result<GuguIOSMainWritePermit, Error>?
upgraded.prepareMainWrite(nextOwnerId: owner, nextAccessToken: refreshedToken) { permit = $0 }
check(succeeded(permit), "the same login's refreshed session is admitted")
check(refresh.verifies.isEmpty && refresh.nativeRetirements == 0, "no expired token is sent for verification and no remote cleanup runs")
check(refresh.stops == stopsBefore + 1, "native execution stops locally first")
check(try refresh.store.snapshot() == nil, "the superseded publication-only record is released")
if case .success(let admitted)? = permit {
    try upgraded.commitMainWrite(admitted) {
        refresh.stored = .init(ownerId: owner, accessToken: refreshedToken, expiresAt: Date(timeIntervalSince1970: 7600))
    }
}
var republished: Result<GuguIOSHostBinding, Error>?
upgraded.publish(ownerId: owner, accessToken: refreshedToken) { republished = $0 }
check(refresh.verifies.count == 1, "the refreshed token is verified on publication")
refresh.verifies.removeFirst()(.success(owner))
check(succeeded(republished), "the refreshed login is published again")

// A different Auth session for the same owner is not a refresh: the original stop still needs its verified cleanup.
let relogin = try Fixture(root.appendingPathComponent("relogin"))
let stuck = try relogin.stuckPublicationStop()
var reloginPermit: Result<GuguIOSMainWritePermit, Error>?
stuck.prepareMainWrite(nextOwnerId: owner, nextAccessToken: otherLoginToken) { reloginPermit = $0 }
check(reloginPermit == nil && relogin.verifies.count == 1, "another Auth session still waits for verified cleanup")
check(try relogin.store.snapshot()?.isPublicationOnly == true, "the publication-only record stays until that cleanup")

print("SUMMARY \(count) checks; private files and injected identity; no Keychain/HTTP/App")
