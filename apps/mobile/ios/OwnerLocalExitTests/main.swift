import Foundation
import Darwin

// Real owner/retirement code, synthetic identity and private files; no Keychain,
// network, App or account. The child executable models an actual cold upgrade.
let root = URL(fileURLWithPath: ProcessInfo.processInfo.environment["GUGU_OWNER_TEST_ROOT"]!)
let owner = "11111111-1111-4111-8111-111111111111"
let installation = "33333333-3333-4333-8333-333333333333"
let authSession = "44444444-4444-4444-8444-444444444444"
func jwt(_ nonce: String, session: String = authSession) throws -> String {
    let bytes = try JSONSerialization.data(withJSONObject: ["sub": owner, "session_id": session, "nonce": nonce], options: .sortedKeys)
    return "fixture." + bytes.base64EncodedString().replacingOccurrences(of: "+", with: "-")
        .replacingOccurrences(of: "/", with: "_").replacingOccurrences(of: "=", with: "") + ".synthetic"
}
let expired = try jwt("expired")
let fresh = try jwt("fresh")
var count = 0
func check(_ value: @autoclosure () throws -> Bool, _ name: String) throws {
    guard try value() else { print("FAIL \(name)"); exit(1) }
    count += 1; print("PASS \(name)")
}
func succeeds<T>(_ result: Result<T, Error>?) -> Bool { if case .success? = result { return true }; return false }
func rejects(_ body: () throws -> Void) -> Bool { do { try body(); return false } catch { return true } }

final class Fixture {
    struct Saved: Codable { var token: String; var expiry: Double }
    let directory: URL
    let store: GuguIOSOwnerRetirementStore
    var verifies: [(String, (Result<String, Error>) -> Void)] = []
    var heldStop: ((Result<Void, Error>) -> Void)?
    var holdStop = false
    var clock = Date(timeIntervalSince1970: 4000)
    var install = installation
    var failRead = false
    init(_ name: String) throws {
        directory = root.appendingPathComponent(name)
        try FileManager.default.createDirectory(at: directory, withIntermediateDirectories: true)
        store = GuguIOSOwnerRetirementStore(directory: directory)
        if !FileManager.default.fileExists(atPath: savedURL.path) { try save(expired, expiry: 3000) }
    }
    var savedURL: URL { directory.appendingPathComponent("synthetic-keychain.json") }
    func save(_ token: String?, expiry: Double = 7600) throws {
        try JSONEncoder().encode(token.map { Saved(token: $0, expiry: expiry) }).write(to: savedURL, options: .atomic)
    }
    func read() throws -> GuguIOSStoredSession? {
        if failRead { throw GuguHostFailure(code: "auth_storage_invalid", message: "Injected unreadable Keychain") }
        let saved = try JSONDecoder().decode(Saved?.self, from: Data(contentsOf: savedURL))
        return saved.map { .init(ownerId: owner, accessToken: $0.token, expiresAt: Date(timeIntervalSince1970: $0.expiry)) }
    }
    func session() -> GuguIOSOwnerSession {
        .init(readStored: { try self.read() }, installationId: { self.install },
              verifyUser: { token, done in self.verifies.append((token, done)) },
              stopNative: { done in if self.holdStop { self.heldStop = done } else { done(.success(())) } },
              retireNative: { _, done in done(.success(())) },
              retirementStore: store, now: { self.clock })
    }
    func legacyRejectedCleanup(manual: Bool = false) throws {
        let before = session()
        var refused = false
        if manual { before.prepareSignOut(expectedOwnerId: owner) { refused = !succeeds($0) } }
        else { before.prepareMainWrite(nextOwnerId: nil) { refused = !succeeds($0) } }
        try check(verifies.count == 1 && verifies[0].0 == expired, "legacy cleanup asks to verify the expired original")
        verifies.removeFirst().1(.failure(GuguHostFailure(code: "auth_check_failed", message: "Cannot verify the current native login")))
        try check(refused && (try store.snapshot())?.cleanupComplete == false, "refused automatic/manual cleanup persists its unfinished intent")
    }
    func permit(_ session: GuguIOSOwnerSession, next: String? = fresh) -> Result<GuguIOSMainWritePermit, Error>? {
        var result: Result<GuguIOSMainWritePermit, Error>?
        session.prepareLocalMainWrite(nextOwnerId: next == nil ? nil : owner, nextAccessToken: next) { result = $0 }
        return result
    }
    func commit(_ session: GuguIOSOwnerSession, _ result: Result<GuguIOSMainWritePermit, Error>?, next: String? = fresh) throws {
        guard case .success(let permit)? = result else { print("FAIL missing permit"); exit(1) }
        try session.commitMainWrite(permit) { try self.save(next) }
    }
}

if CommandLine.arguments.contains("--cold-recover") {
    let f = try Fixture("automatic"), cold = f.session()
    let result = f.permit(cold)
    try check(succeeds(result) && f.verifies.isEmpty, "cold upgrade admits the same Auth session refresh without old-token verification")
    try f.commit(cold, result)
    try check(try f.read()?.accessToken == fresh && f.store.snapshot() == nil, "cold recovery commits and reads back the fresh credential")
    exit(0)
}

let control = try Fixture("control"), clean = control.session()
try check(succeeds(control.permit(clean)) && control.verifies.isEmpty, "a clean same-session refresh needs no retirement verification")

// Server rejection can trigger automatic terminal cleanup before a user ever
// presses sign out. Reproduce that exact pre-upgrade path, not only manual exit.
let automatic = try Fixture("automatic")
try automatic.legacyRejectedCleanup()
let legacyID = try automatic.store.snapshot()!.id
let blocked = automatic.session()
var oldResult: Result<GuguIOSMainWritePermit, Error>?
blocked.prepareMainWrite(nextOwnerId: owner, nextAccessToken: fresh) { oldResult = $0 }
try check(oldResult == nil && automatic.verifies.count == 1 && automatic.verifies[0].0 == expired,
          "the old cold path checks the expired token even when the refresh already returned a fresh token")
automatic.verifies.removeFirst().1(.failure(GuguHostFailure(code: "auth_check_failed", message: "expired")))
try check(!succeeds(oldResult) && (try automatic.read())?.accessToken == expired, "the old path cannot commit the refreshed credential")
let child = Process()
child.executableURL = URL(fileURLWithPath: CommandLine.arguments[0]); child.arguments = ["--cold-recover"]
child.environment = ProcessInfo.processInfo.environment
try child.run(); child.waitUntilExit()
try check(child.terminationStatus == 0 && (try automatic.read())?.accessToken == fresh, "upgrade heals existing disk state without deleting the App or custody")
let deferred = try JSONDecoder().decode(GuguIOSOwnerRetirementStore.Record.self,
    from: Data(contentsOf: automatic.directory.appendingPathComponent(owner).appendingPathComponent("retirement-\(legacyID).json")))
try check(deferred.id == legacyID && !deferred.cleanupComplete && deferred.original?.accessSHA256 == GuguIOSOwnerRetirementStore.digest(expired),
          "unverified remote cleanup retains the exact original transaction and digest without fabricated success")

let manual = try Fixture("manual")
try manual.legacyRejectedCleanup(manual: true)
let exiting = manual.session(), exitPermit = manual.permit(manual.session(), next: nil)
// A permit is scoped to its issuing handle, even when both read the same files.
try check(rejects { try manual.commit(exiting, exitPermit, next: nil) }, "a different owner handle cannot use the exit permit")
let sameHandle = manual.session(), localExit = manual.permit(sameHandle, next: nil)
try check(succeeds(localExit) && manual.verifies.isEmpty, "expired or offline local exit never asks the server to verify the old token")
try check(try sameHandle.preparedSignOut(expectedOwnerId: owner) == nil, "local stop cannot authorize account closure or its cancellation")
try manual.commit(sameHandle, localExit, next: nil)
try check(try manual.read() == nil && manual.store.snapshot() == nil, "local exit commits the empty envelope and releases only its local write")

let normal = try Fixture("normal"), normalHandle = normal.session()
normal.clock = Date(timeIntervalSince1970: 1000)
let normalExit = normal.permit(normalHandle, next: nil)
try check(succeeds(normalExit) && normal.verifies.isEmpty, "normal unexpired local logout also needs no online preflight")
try normal.commit(normalHandle, normalExit, next: nil)

let unknown = try Fixture("unknown")
_ = try unknown.store.begin(target: .init(ownerId: nil, accessToken: nil))
let unknownBefore = try unknown.store.snapshot()
try check(!succeeds(unknown.permit(unknown.session())) && (try unknown.store.snapshot()) == unknownBefore,
          "uncaptured or unattributed legacy intent remains sealed")
let corrupt = try Fixture("corrupt")
try Data("broken".utf8).write(to: corrupt.directory.appendingPathComponent("owner-retirement.json"))
try check(!succeeds(corrupt.permit(corrupt.session())), "corrupt custody cannot become a local permit")
let unreadable = try Fixture("unreadable")
unreadable.failRead = true
try check(!succeeds(unreadable.permit(unreadable.session())) && (try unreadable.store.snapshot())?.captureComplete == false,
          "an unreadable credential leaves durable uncaptured custody, never silent cleanup")

let other = try Fixture("other-session")
try other.legacyRejectedCleanup()
let otherBefore = try other.store.snapshot()
try check(!succeeds(other.permit(other.session(), next: jwt("new-login", session: "55555555-5555-4555-8555-555555555555"))) &&
          (try other.store.snapshot()) == otherBefore, "legacy custody cannot authorize a different Auth session")
let changedInstall = try Fixture("other-install")
try changedInstall.legacyRejectedCleanup()
changedInstall.install = "66666666-6666-4666-8666-666666666666"
try check(!succeeds(changedInstall.permit(changedInstall.session())), "a changed installation cannot claim old cleanup custody")

let closure = try Fixture("closure")
closure.clock = Date(timeIntervalSince1970: 1000)
var preparation: Result<Void, Error>?
let closing = closure.session()
closing.prepareSignOut(expectedOwnerId: owner) { preparation = $0 }
closure.verifies.removeFirst().1(.success(owner))
let prepared = try closure.store.snapshot()
try check(succeeds(preparation) && prepared?.cleanupComplete == true, "closure still requires verified original-session cleanup")
closure.clock = Date(timeIntervalSince1970: 4000)
try check(!succeeds(closure.permit(closure.session())) && (try closure.store.snapshot()) == prepared,
          "ordinary refresh cannot consume or retarget completed closure preparation")

let late = try Fixture("late-stop")
late.holdStop = true
let lateHandle = late.session()
var latePermit: Result<GuguIOSMainWritePermit, Error>?
lateHandle.prepareLocalMainWrite(nextOwnerId: nil) { latePermit = $0 }
try check(latePermit == nil && (try late.store.snapshot())?.localStopComplete == false, "local exit waits for the real native stop")
try late.save(fresh)
late.heldStop?(.success(()))
try check(!succeeds(latePermit), "a late stop cannot commit over a changed saved login")

print("SUMMARY \(count) checks; real owner/retirement code and cold executable, private files and synthetic identities; no App/Keychain/HTTP")
