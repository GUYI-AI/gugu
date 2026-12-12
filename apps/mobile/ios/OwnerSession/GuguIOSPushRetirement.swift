import Foundation

private final class GuguLocalSignOutRedirects: NSObject, URLSessionTaskDelegate {
    func urlSession(_ session: URLSession, task: URLSessionTask, willPerformHTTPRedirection response: HTTPURLResponse,
                    newRequest request: URLRequest, completionHandler: @escaping (URLRequest?) -> Void) { completionHandler(nil) }
}

/// One bounded attempt after local commit. This immutable original scope never
/// reads current Auth, refreshes credentials or mutates a later login.
@MainActor enum GuguIOSLocalSignOutCleanup {
    static func run(original: GuguIOSOwnerCredentials, configuration: GuguIOSBackendConfiguration,
                    send injected: GuguIOSPushTransport.Send? = nil) async -> GuguPushCleanupEvidence? {
        do {
            let payload = original.accessToken.split(separator: ".", omittingEmptySubsequences: false)
            guard payload.count == 3 else { return nil }
            var base64 = String(payload[1]).replacingOccurrences(of: "-", with: "+").replacingOccurrences(of: "_", with: "/")
            base64 += String(repeating: "=", count: (4 - base64.count % 4) % 4)
            guard let bytes = Data(base64Encoded: base64),
                  let claims = try JSONSerialization.jsonObject(with: bytes) as? [String: Any],
                  let exp = claims["exp"] as? TimeInterval else { return nil }
            let expires = min(original.expiresAt, Date(timeIntervalSince1970: exp))
            guard expires > Date() else { return nil }
            let scope = GuguPushRetirementScope(binding: .init(ownerId: original.binding.ownerId,
                deviceId: original.binding.deviceId, installationId: original.binding.installationId),
                originalSessionId: try original.originalSessionId())
            let settings = URLSessionConfiguration.ephemeral
            settings.httpCookieStorage = nil; settings.urlCache = nil
            settings.timeoutIntervalForRequest = 5; settings.timeoutIntervalForResource = 5
            let session = URLSession(configuration: settings, delegate: GuguLocalSignOutRedirects(), delegateQueue: nil)
            defer { session.invalidateAndCancel() }
            let send: GuguIOSPushTransport.Send = injected ?? { request in
                var request = request; request.timeoutInterval = min(5, expires.timeIntervalSinceNow)
                guard request.timeoutInterval > 0 else { throw GuguPushFailure.stale }
                let (bytes, response) = try await session.data(for: request)
                guard let response = response as? HTTPURLResponse else { throw GuguPushFailure.stale }
                return (bytes, response)
            }
            let transport = try GuguIOSPushTransport(configuration: configuration, authorize: { function, _, binding in
                guard function == "mobile_push_close_installation", binding == original.binding, expires > Date() else { throw GuguPushFailure.stale }
                return .init(credentials: original, validateReceipt: {})
            }, send: send)
            let proof = try? await GuguPushRPCProvider(retirementTransport: transport).closeInstallation(scope: scope)
            guard expires > Date() else { return nil }
            var request = URLRequest(url: try configuration.baseURL().appendingPathComponent("auth/v1/logout"))
            request.url = URL(string: request.url!.absoluteString + "?scope=local")
            request.httpMethod = "POST"; request.timeoutInterval = min(5, expires.timeIntervalSinceNow)
            request.setValue(configuration.anonKey, forHTTPHeaderField: "apikey")
            request.setValue("Bearer " + original.accessToken, forHTTPHeaderField: "Authorization")
            let (_, response) = try await send(request)
            guard response.url == request.url, (200..<300).contains(response.statusCode) else { return nil }
            return proof
        } catch { return nil }
    }
}

/// The native credential-write barrier. Empty local push state never proves
/// server cleanup; only a matching original-session close can release the write.
@MainActor final class GuguIOSPushRetirement {
    typealias Close = (GuguPushRetirementScope, GuguIOSRetirementAccess) async throws -> GuguPushCleanupEvidence
    private let ownerSession: GuguIOSOwnerSession
    private let client: GuguPushClient
    private let close: Close

    init(ownerSession: GuguIOSOwnerSession, client: GuguPushClient, close: @escaping Close) {
        self.ownerSession = ownerSession; self.client = client; self.close = close
    }

    /// Used by the App and the injected composition check with identical request
    /// authorization. This provider has no register/revoke or APNs environment.
    static func close(configuration: GuguIOSBackendConfiguration, ownerSession: GuguIOSOwnerSession,
                      capability: GuguIOSRetirementAccess, scope: GuguPushRetirementScope,
                      send: GuguIOSPushTransport.Send? = nil) async throws -> GuguPushCleanupEvidence {
        let binding = capability.binding
        guard scope.binding == GuguPushBinding(ownerId: binding.ownerId, deviceId: binding.deviceId,
                                               installationId: binding.installationId) else { throw GuguPushFailure.stale }
        let transport = try GuguIOSPushTransport(configuration: configuration,
            authorize: { function, _, expected in
                guard function == "mobile_push_close_installation", expected == binding else { throw GuguPushFailure.stale }
                let original = try ownerSession.retirementCredentials(capability, expectedBinding: binding)
                guard try original.originalSessionId() == scope.originalSessionId else { throw GuguPushFailure.stale }
                return .init(credentials: original, validateReceipt: {
                    let current = try ownerSession.retirementCredentials(capability, expectedBinding: binding)
                    guard try current.originalSessionId() == scope.originalSessionId else { throw GuguPushFailure.stale }
                })
            }, send: send)
        return try await GuguPushRPCProvider(retirementTransport: transport).closeInstallation(scope: scope)
    }

    func retire(_ capability: GuguIOSRetirementAccess?) async throws {
        // No original credential envelope exists on first login. This does not
        // assert that an old server scope was cleaned; none is admitted here.
        guard let capability else { client.invalidate(); return }
        let binding = capability.binding
        let push = GuguPushBinding(ownerId: binding.ownerId, deviceId: binding.deviceId,
                                   installationId: binding.installationId)
        let validate: GuguPushClient.RetirementBinding = { expected in
            guard expected == push else { throw GuguPushFailure.stale }
            let original = try self.ownerSession.retirementCredentials(capability, expectedBinding: binding)
            return .init(binding: push, originalSessionId: try original.originalSessionId())
        }
        let scope = try validate(push)
        let report = try await client.retire(expectedBinding: push, retirementBinding: validate,
            cleanupEvidence: { expected in
                guard expected == scope else { throw GuguPushFailure.stale }
                let proof = try await self.close(expected, capability)
                try proof.validate(expectedScope: scope)
                return proof
            })
        guard try validate(push) == scope, report.serverCleanupVerified,
              let evidence = report.cleanupEvidence else {
            throw GuguPushFailure(code: "revocation_unknown", message: "Original notification installation cleanup remains unverified")
        }
        try evidence.validate(expectedScope: scope)
    }
}
