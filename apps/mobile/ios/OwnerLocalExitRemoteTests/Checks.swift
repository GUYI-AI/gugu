import Foundation

@main struct LocalSignOutRemoteChecks {
    @MainActor static func main() async throws {
        let root = URL(fileURLWithPath: ProcessInfo.processInfo.environment["GUGU_OWNER_TEST_ROOT"]!)
        let owner = "11111111-1111-4111-8111-111111111111", install = "33333333-3333-4333-8333-333333333333"
        let originalSession = "44444444-4444-4444-8444-444444444444"
        func token(_ session: String) throws -> String {
            let data = try JSONSerialization.data(withJSONObject: ["sub": owner, "session_id": session, "exp": Date().addingTimeInterval(3600).timeIntervalSince1970])
            return "fixture." + data.base64EncodedString().replacingOccurrences(of: "+", with: "-").replacingOccurrences(of: "/", with: "_").replacingOccurrences(of: "=", with: "") + ".synthetic"
        }
        let old = try token(originalSession), next = try token("55555555-5555-4555-8555-555555555555")
        var checks = 0
        func check(_ value: Bool, _ name: String) {
            guard value else { print("FAIL \(name)"); exit(1) }; checks += 1; print("PASS \(name)")
        }
        for mode in ["online", "offline", "new-login", "expired", "community", "malformed"] {
            let store = GuguIOSOwnerRetirementStore(directory: root.appendingPathComponent(mode))
            var stored: GuguIOSStoredSession? = .init(ownerId: owner, accessToken: old, expiresAt: Date().addingTimeInterval(mode == "expired" ? -60 : 3600))
            var calls: [URLRequest] = [], localStops = 0
            var work: Task<Bool, Never>?, held: CheckedContinuation<Void, Never>?
            let session = GuguIOSOwnerSession(readStored: { stored }, installationId: { install },
                verifyUser: { _, _ in fatalError("Local exit cannot verify online") }, stopNative: { done in done(.success(())) },
                retirementStore: store, stopLocal: { done in localStops += 1; done(.success(())) },
                localSignOutCommitted: { original, id in
                    check(stored == nil, "\(mode): network cleanup starts only after the empty Keychain commit")
                    work = Task { @MainActor in
                        let result = await GuguIOSLocalSignOutCleanup.run(original: original, configuration: .init(version: 1, supabaseUrl: "https://logout.invalid", anonKey: "synthetic"), send: { request in
                            calls.append(request)
                            if request.url!.path == "/rest/v1/rpc/capabilities" {
                                check(request.value(forHTTPHeaderField: "Authorization") == "Bearer synthetic", "\(mode): anonymous capability request")
                                if mode == "offline" { throw URLError(.notConnectedToInternet) }
                                let answer: [String: Any] = mode == "malformed" ? [:] :
                                    ["release": "test", "capabilities": mode == "community" ? [] : ["mobile_push"]]
                                return (try JSONSerialization.data(withJSONObject: answer), HTTPURLResponse(url: request.url!, statusCode: 200, httpVersion: nil, headerFields: nil)!)
                            }
                            check(request.value(forHTTPHeaderField: "Authorization") == "Bearer " + old, "\(mode): cleanup always uses the captured original token")
                            if mode == "offline" { throw URLError(.notConnectedToInternet) }
                            if request.url!.path.contains("mobile_push_close_installation") {
                                if mode == "new-login" { await withCheckedContinuation { held = $0 } }
                                let args = try JSONSerialization.jsonObject(with: request.httpBody!) as! [String: String]
                                check(args["p_original_session_id"] == originalSession && args["p_installation_id"] == install, "\(mode): push close is bound to the old installation and Auth session")
                                let body: [String: Any] = ["v": 1, "closed": true, "owner_id": owner, "session_id": originalSession, "installation_id": install, "device_id": "phone-\(install)-\(owner)", "evidence": "session_absent", "fence_id": NSNull()]
                                return (try JSONSerialization.data(withJSONObject: body), HTTPURLResponse(url: request.url!, statusCode: 200, httpVersion: nil, headerFields: nil)!)
                            }
                            check(request.url!.path == "/auth/v1/logout" && request.url!.query == "scope=local", "\(mode): only the original Auth session is revoked")
                            return (Data(), HTTPURLResponse(url: request.url!, statusCode: 204, httpVersion: nil, headerFields: nil)!)
                        })
                        if let result {
                            if case .confirmed(let proof) = result {
                                check(mode != "community" && proof.scope.originalSessionId == originalSession && proof.scope.binding.ownerId == owner &&
                                      proof.scope.binding.installationId == install, "\(mode): release only the captured notification scope")
                            } else {
                                check(mode == "community", "only a valid negative answer skips push cleanup")
                            }
                            try! store.confirmDeferredCleanup(id: id, original: .init(binding: original.binding,
                                sessionId: try! original.originalSessionId(), accessSHA256: GuguIOSOwnerRetirementStore.digest(original.accessToken)))
                        }
                        return result != nil
                    }
                })
            let permit = try await withCheckedThrowingContinuation { continuation in
                session.prepareLocalMainWrite(nextOwnerId: nil) { continuation.resume(with: $0) }
            }
            check(calls.isEmpty, "\(mode): local stop and permission never wait for HTTP")
            try session.commitMainWrite(permit) { stored = nil }
            check(stored == nil && localStops == 1, "\(mode): local exit and notification withdrawal complete immediately")
            if mode == "expired" { check(work == nil, "expired: no expired credential is sent"); continue }
            check(work != nil, "\(mode): committed logout schedules best-effort remote cleanup")
            if mode == "new-login" {
                for _ in 0..<100 { if held != nil { break }; await Task.yield() }
                check(held != nil, "new-login: old revocation can remain in flight")
                let login = try await withCheckedThrowingContinuation { continuation in
                    session.prepareLocalMainWrite(nextOwnerId: owner, nextAccessToken: next) { continuation.resume(with: $0) }
                }
                try session.commitMainWrite(login) { stored = .init(ownerId: owner, accessToken: next, expiresAt: Date().addingTimeInterval(3600)) }
                held!.resume()
            }
            let complete = await work!.value
            check(complete == (mode != "offline" && mode != "malformed"), "\(mode): cleanup is reported only when all required operations succeed")
            let deferred = try FileManager.default.contentsOfDirectory(at: root.appendingPathComponent(mode).appendingPathComponent(owner), includingPropertiesForKeys: nil)
            check(deferred.isEmpty == complete, "\(mode): only confirmed cleanup removes its exact deferred metadata")
            let needsPush = mode == "online" || mode == "new-login"
            check(calls.filter { $0.url?.path == "/rest/v1/rpc/mobile_push_close_installation" }.count == (needsPush ? 1 : 0),
                  "\(mode): contact push only after a positive answer")
            check(calls.last?.url?.path == "/auth/v1/logout", "\(mode): always attempt local Auth logout")
            if needsPush {
                check(calls.count == 3, "\(mode): push close then Auth revoke each run once, without retries")
            } else {
                check(calls.count == 2, "\(mode): capability check and Auth revoke each run once")
            }
            if mode == "new-login" { check(stored?.accessToken == next, "new-login: late old cleanup cannot alter the new login") }
            else { check(stored == nil, "\(mode): remote completion cannot restore the old login") }
        }
        // A login put away for another account or server is not signed out: this device stops, the server hears nothing.
        let store = GuguIOSOwnerRetirementStore(directory: root.appendingPathComponent("set-aside"))
        var stored: GuguIOSStoredSession? = .init(ownerId: owner, accessToken: old, expiresAt: Date().addingTimeInterval(3600))
        var localStops = 0, cleanups = 0
        let session = GuguIOSOwnerSession(readStored: { stored }, installationId: { install },
            verifyUser: { _, _ in fatalError("Setting aside cannot verify online") }, stopNative: { done in done(.success(())) },
            retirementStore: store, stopLocal: { done in localStops += 1; done(.success(())) },
            localSignOutCommitted: { _, _ in cleanups += 1 })
        let aside = try await withCheckedThrowingContinuation { continuation in
            session.prepareLocalMainWrite(nextOwnerId: nil, keepsLogin: true) { continuation.resume(with: $0) }
        }
        try session.commitMainWrite(aside) { stored = nil }
        check(stored == nil && localStops == 1, "set-aside: the main login is cleared and this device stops")
        check(cleanups == 0, "set-aside: no push close and no logout follow")
        check(!FileManager.default.fileExists(atPath: root.appendingPathComponent("set-aside").appendingPathComponent(owner).path), "set-aside: no cleanup is recorded as owed")
        let settled = try store.snapshot() == nil
        check(settled, "set-aside: no retirement is left open")
        let back = try await withCheckedThrowingContinuation { continuation in
            session.prepareLocalMainWrite(nextOwnerId: owner, nextAccessToken: old) { continuation.resume(with: $0) }
        }
        try session.commitMainWrite(back) { stored = .init(ownerId: owner, accessToken: old, expiresAt: Date().addingTimeInterval(3600)) }
        check(stored?.accessToken == old, "set-aside: the same login can be put back")
        print("SUMMARY \(checks) native local-first remote cleanup checks; injected HTTP, no live account")
    }
}
