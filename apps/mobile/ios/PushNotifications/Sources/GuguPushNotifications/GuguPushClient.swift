import Foundation

/// App-lifetime custody. Epoch is local; registration generation comes from RPC.
@MainActor final class GuguPushClient {
    private let platform: GuguPushPlatform
    private var provider: GuguPushProvider?
    private let currentSessionId: (GuguPushBinding) throws -> String
    private let currentBinding: () throws -> GuguPushBinding
    private let requireOwnerUI: () throws -> Void
    private var preferences: () -> GuguPushPreferences
    private var foregroundPresentation: (GuguPushEnvelope) -> Bool
    private var onHint: (GuguPushReconciliationHint) -> Void
    private var generation = UUID()
    private var receipt: GuguPushRegistrationReceipt?
    private var activeBinding: GuguPushBinding?
    private var phase: GuguPushPhase = .none
    private var rpc: (request: GuguPushRegistrationRequest, task: Task<GuguPushRegistrationReceipt, Error>)?
    private var uncertain: GuguPushRegistrationRequest?
    private var known: [String: GuguPushRegistrationReceipt] = [:]
    private var settled: [UUID: GuguPushRegistrationReceipt] = [:]
    private var serverClearedTickets: Set<UUID> = []
    private var waitingForClose: GuguPushRetirementScope?
    var onRegistrationUnblocked: (() -> Void)?
    private var registrationAttempted = false
    private var retiring = false
    private var cleanBindings: [GuguPushBinding] = []
    private var seen: Set<String> = []
    private var seenOrder: [String] = []

    init(platform: GuguPushPlatform, provider: GuguPushProvider?,
         currentBinding: @escaping () throws -> GuguPushBinding,
         currentSessionId: @escaping (GuguPushBinding) throws -> String,
         requireOwnerUI: @escaping () throws -> Void,
         preferences: @escaping () -> GuguPushPreferences,
         foregroundPresentation: @escaping (GuguPushEnvelope) -> Bool,
         onHint: @escaping (GuguPushReconciliationHint) -> Void) {
        self.platform = platform; self.provider = provider
        self.currentSessionId = currentSessionId
        self.currentBinding = currentBinding; self.requireOwnerUI = requireOwnerUI
        self.preferences = preferences; self.foregroundPresentation = foregroundPresentation; self.onHint = onHint
    }

    /// Bridge composition reuses the native retirement client's side-effect ledger.
    func connect(provider: GuguPushProvider, preferences: @escaping () -> GuguPushPreferences,
                 onHint: @escaping (GuguPushReconciliationHint) -> Void) {
        invalidate()
        self.provider = provider; self.preferences = preferences; self.onHint = onHint
        // The existing local consumer owns the single foreground OS outlet.
        self.foregroundPresentation = { _ in false }
    }

    func status(expectedBinding: GuguPushBinding) async throws -> GuguPushSnapshot {
        try check(expectedBinding)
        let epoch = generation
        let settings = await platform.settings()
        try check(expectedBinding, generation: epoch)
        if activeBinding == expectedBinding, [.registered, .awaitingAPNs, .registering].contains(phase),
           (!settings.visibleAlertsAllowed || receipt.map({ $0.preferences != preferences() }) == true) {
            invalidate(); activeBinding = expectedBinding; phase = .blocked
        }
        return snapshot(settings, binding: expectedBinding)
    }

    func requestAuthorization(expectedBinding: GuguPushBinding) async throws -> GuguPushSnapshot {
        try check(expectedBinding, ownerUI: true)
        let epoch = generation
        let before = await platform.settings()
        try check(expectedBinding, generation: epoch, ownerUI: true)
        if before.authorization == .notDetermined {
            do {
                try await platform.requestAuthorization {
                    try self.check(expectedBinding, generation: epoch, ownerUI: true)
                }
            } catch let error as GuguPushFailure { throw error }
            catch { throw GuguPushFailure.permission }
        }
        try check(expectedBinding, generation: epoch)
        return try await status(expectedBinding: expectedBinding)
    }

    func register(expectedBinding: GuguPushBinding) async throws -> GuguPushSnapshot {
        try check(expectedBinding, ownerUI: true)
        guard let provider else { throw GuguPushFailure.unavailable }
        let sessionId = try currentSessionId(expectedBinding)
        try requireRegistrationIdle(expectedBinding, sessionId: sessionId)
        let previous = generation
        let settings = await platform.settings()
        try check(expectedBinding, generation: previous, ownerUI: true)
        try requireRegistrationIdle(expectedBinding, sessionId: sessionId)
        guard settings.visibleAlertsAllowed else { throw GuguPushFailure.permission }
        invalidate(); activeBinding = expectedBinding; phase = .awaitingAPNs
        waitingForClose = nil
        let ticket = GuguPushTicket(binding: expectedBinding, generation: generation, originalSessionId: sessionId)
        let selected = preferences()
        do {
            let token = try await platform.deviceToken(ticket: ticket) {
                try self.check(expectedBinding, generation: ticket.generation, ownerUI: true)
            }
            try check(expectedBinding, generation: ticket.generation)
            // Server limit is 4096 hexadecimal characters, not 4096 bytes.
            guard !token.isEmpty, token.count <= 2048 else {
                throw GuguPushFailure(code: "registration_failed", message: "APNs did not return a valid token")
            }
            let current = await platform.settings()
            try check(expectedBinding, generation: ticket.generation)
            guard current.visibleAlertsAllowed else { throw GuguPushFailure.permission }
            guard selected == preferences(), try currentSessionId(expectedBinding) == sessionId else { throw GuguPushFailure.stale }
            phase = .registering
            registrationAttempted = true
            cleanBindings.removeAll { $0 == expectedBinding }
            let request = GuguPushRegistrationRequest(ticket: ticket, preferences: selected,
                deviceToken: token)
            let task = Task { try await provider.register(request) }
            rpc = (request, task)
            let ack: GuguPushRegistrationReceipt
            do { ack = try await task.value }
            catch let failure as GuguPushFailure where failure == .staleSequence {
                // A definitive rejection adds no side effect and cannot settle an earlier unknown one.
                if rpc?.request.ticket == ticket { rpc = nil }
                throw failure
            } catch {
                // Retain cleanup evidence until a newer same-session write is acknowledged or the installation closes.
                if !serverClearedTickets.contains(request.ticket.generation) { uncertain = request }
                if rpc?.request.ticket == ticket { rpc = nil }
                throw GuguPushFailure(code: "registration_unknown", message: "Notification registration was not confirmed; resolve before signing out")
            }
            // Book known side effects BEFORE cancellation/retirement rejection.
            do { try remember(ack, request: request) }
            catch {
                if !serverClearedTickets.contains(request.ticket.generation) { uncertain = request }
                if rpc?.request.ticket == ticket { rpc = nil }
                throw GuguPushFailure(code: "registration_unknown", message: "Notification registration acknowledgement was not confirmed")
            }
            if rpc?.request.ticket == ticket { rpc = nil }
            try check(expectedBinding, generation: ticket.generation)
            guard selected == preferences(), try currentSessionId(expectedBinding) == sessionId else { throw GuguPushFailure.stale }
            let finalSettings = await platform.settings()
            try check(expectedBinding, generation: ticket.generation)
            guard try currentSessionId(expectedBinding) == sessionId else { throw GuguPushFailure.stale }
            guard finalSettings.visibleAlertsAllowed else { throw GuguPushFailure.permission }
            receipt = ack; phase = .registered
            return snapshot(finalSettings, binding: expectedBinding)
        } catch {
            if generation == ticket.generation { receipt = nil; phase = .failed }
            if let error = error as? GuguPushFailure { throw error }
            throw GuguPushFailure(code: "registration_unknown", message: "Notification registration was not confirmed")
        }
    }

    /// Explicit recovery of a prior unknown idempotent register. It only saves
    /// cleanup metadata, never publishes registration authority or reuses it as
    /// a new owner/session. Call before credential retirement when requested.
    typealias RetirementBinding = (GuguPushBinding) throws -> GuguPushRetirementScope
    typealias CleanupEvidence = (GuguPushRetirementScope) async throws -> GuguPushCleanupEvidence?

    func resolveUncertainRegistration(expectedBinding: GuguPushBinding,
                                     retirementBinding: @escaping RetirementBinding) async throws {
        let scope = try checkRetirement(expectedBinding, using: retirementBinding)
        let epoch = generation
        guard !retiring, rpc == nil, let request = uncertain,
              request.ticket.binding == expectedBinding, let provider else { throw GuguPushFailure.unavailable }
        guard request.originalSessionId == scope.originalSessionId, request.preferences == preferences() else {
            throw GuguPushFailure.stale
        }
        registrationAttempted = true
        let task = Task { try await provider.register(request) }
        rpc = (request, task)
        do {
            let ack = try await task.value
            try remember(ack, request: request)
            if rpc?.request.ticket == request.ticket { rpc = nil }
            guard try checkRetirement(expectedBinding, using: retirementBinding) == scope,
                  generation == epoch else { throw GuguPushFailure.stale }
        } catch {
            if rpc?.request.ticket == request.ticket { rpc = nil }
            if let failure = error as? GuguPushFailure { throw failure }
            throw GuguPushFailure(code: "registration_unknown", message: "Notification registration recovery was not confirmed")
        }
    }

    func revoke(expectedBinding: GuguPushBinding) async throws -> GuguPushSnapshot {
        try check(expectedBinding, ownerUI: true)
        let report = try await retireCore(expectedBinding: expectedBinding,
            validateBinding: { try self.check(expectedBinding) }, cleanupEvidence: nil)
        guard report.disposition == .exactRegistrationsRevoked else {
            throw GuguPushFailure(code: "revocation_unknown", message: "Server notification cleanup remains unverified")
        }
        return try await status(expectedBinding: expectedBinding)
    }

    /// Another account is taken over this one with both staying signed in (@@@phone-sign-ins). The registration is removed
    /// as by revoke, but one the server does not confirm is no longer held against the next account: its registration of
    /// this installation and token replaces the row (mobile_push_register). The failure is still thrown, to be logged.
    func leave(expectedBinding: GuguPushBinding) async throws {
        try check(expectedBinding, ownerUI: true)
        guard !retiring else { throw GuguPushFailure.busy }
        let pending = rpc?.request.ticket
        defer {
            // A register still in flight must not come back as an unknown outcome after this.
            if let pending, pending.binding == expectedBinding { serverClearedTickets.insert(pending.generation) }
            known = known.filter { $0.value.ticket.binding != expectedBinding }
            if uncertain?.ticket.binding == expectedBinding { uncertain = nil }
            if waitingForClose?.binding == expectedBinding { waitingForClose = nil }
        }
        _ = try await retireCore(expectedBinding: expectedBinding,
            validateBinding: { try self.check(expectedBinding) }, cleanupEvidence: nil)
    }

    /// Only native retirement receives this validator; ordinary APIs cannot
    /// fall back to it when OwnerSession has sealed general publication.
    func retire(expectedBinding: GuguPushBinding, retirementBinding: @escaping RetirementBinding,
                cleanupEvidence: CleanupEvidence? = nil) async throws -> GuguPushRetirementReport {
        let scope = try checkRetirement(expectedBinding, using: retirementBinding)
        for request in [uncertain, rpc?.request].compactMap({ $0 }) where request.ticket.binding == expectedBinding {
            guard request.originalSessionId == scope.originalSessionId else { throw GuguPushFailure.stale }
        }
        return try await retireCore(expectedBinding: expectedBinding,
            validateBinding: {
                guard try self.checkRetirement(expectedBinding, using: retirementBinding) == scope else {
                    throw GuguPushFailure.stale
                }
            }, cleanupEvidence: cleanupEvidence.map { getEvidence in {
                guard let proof = try await getEvidence(scope) else { return nil }
                try proof.validate(expectedScope: scope)
                return proof
            } })
    }

    private func retireCore(expectedBinding: GuguPushBinding, validateBinding: @escaping () throws -> Void,
                            cleanupEvidence: (() async throws -> GuguPushCleanupEvidence?)?) async throws -> GuguPushRetirementReport {
        try validateBinding()
        guard !retiring else { throw GuguPushFailure.busy }
        let pending = rpc
        invalidate(); activeBinding = expectedBinding; phase = .revoking; retiring = true
        platform.unregister(); platform.clearDelivered()
        let epoch = generation
        let ensure: () throws -> Void = {
            try validateBinding()
            guard self.generation == epoch else { throw GuguPushFailure.stale }
        }
        defer { retiring = false }
        do {
            var pendingUnknown = false
            if let pending {
                do {
                    let ack = try await pending.task.value
                    try remember(ack, request: pending.request)
                } catch { pendingUnknown = true }
            }
            try ensure()
            if let cleanupEvidence {
                let proof = try await cleanupEvidence()
                try ensure()
                if let proof {
                    // A durable close covers this original session/install,
                    // including an unknown or late registration result.
                    if let pending { serverClearedTickets.insert(pending.request.ticket.generation) }
                    if let unknown = uncertain, unknown.ticket.binding == expectedBinding {
                        serverClearedTickets.insert(unknown.ticket.generation); uncertain = nil
                    }
                    for old in known.values where old.ticket.binding == expectedBinding {
                        serverClearedTickets.insert(old.ticket.generation)
                    }
                    known = known.filter { $0.value.ticket.binding != expectedBinding }
                    if !cleanBindings.contains(expectedBinding) { cleanBindings.append(expectedBinding) }
                    phase = .revoked
                    return report(proof.kind == .installationFenced ? .installationFenced : .sessionAbsent, evidence: proof)
                }
            }
            guard !pendingUnknown, uncertain == nil else {
                throw GuguPushFailure(code: "revocation_unknown", message: "Unknown notification registration must be resolved before signing out")
            }
            let targets = known.values.filter { $0.ticket.binding == expectedBinding }
            if targets.isEmpty, !cleanBindings.contains(expectedBinding) {
                // Empty process memory is not evidence of server absence. Return
                // a local outcome so A can obtain cleanup evidence rather than
                // trapping every first/cold logout in an identical retry error.
                phase = .retiredUnverified
                return report(.serverCleanupUnverified)
            }
            if !targets.isEmpty {
                guard let provider else { throw GuguPushFailure.unavailable }
                for target in targets {
                    try ensure()
                    let removed = try await provider.revoke(.init(receipt: target))
                    if removed, known[target.registrationId] == target { known.removeValue(forKey: target.registrationId) }
                    guard removed else {
                        throw GuguPushFailure(code: "revocation_unknown", message: "The exact server notification registration was not removed")
                    }
                }
            }
            if !cleanBindings.contains(expectedBinding) { cleanBindings.append(expectedBinding) }
            try ensure(); phase = .revoked
            return report(.exactRegistrationsRevoked)
        } catch {
            if generation == epoch { phase = .failed }
            if let failure = error as? GuguPushFailure { throw failure }
            throw GuguPushFailure(code: "revocation_unknown", message: "Server notification revocation was not confirmed")
        }
    }

    private func report(_ disposition: GuguPushRetirementDisposition, evidence: GuguPushCleanupEvidence? = nil) -> GuguPushRetirementReport {
        .init(disposition: disposition, registrationAttemptedThisProcess: registrationAttempted, cleanupEvidence: evidence)
    }

    private func checkRetirement(_ binding: GuguPushBinding, using validate: RetirementBinding) throws -> GuguPushRetirementScope {
        guard !Task.isCancelled else { throw GuguPushFailure(code: "cancelled", message: "Notification retirement was cancelled") }
        try binding.validate()
        do {
            let scope = try validate(binding)
            try scope.validate()
            guard scope.binding == binding else { throw GuguPushFailure.stale }
            return scope
        }
        catch let failure as GuguPushFailure { throw failure }
        catch { throw GuguPushFailure(code: "retirement_unavailable", message: "The restricted native retirement capability is no longer valid") }
    }

    /// No server call: unknown registration effects still require the original
    /// pre-confirm cleanup and must not be discarded by local erasure.
    func forgetClosedOwner(_ ownerId: String) throws {
        guard rpc?.request.ticket.binding.ownerId != ownerId,
              uncertain?.ticket.binding.ownerId != ownerId,
              !known.values.contains(where: { $0.ticket.binding.ownerId == ownerId }) else {
            throw GuguPushFailure(code: "closure_not_prepared", message: "Original push cleanup has not completed")
        }
        let owned = settled.filter { $0.value.ticket.binding.ownerId == ownerId }
        serverClearedTickets.subtract(owned.keys)
        settled = settled.filter { $0.value.ticket.binding.ownerId != ownerId }
        cleanBindings.removeAll { $0.ownerId == ownerId }
        if activeBinding?.ownerId == ownerId {
            generation = UUID(); receipt = nil; activeBinding = nil; phase = .none
            // seen has no owner index; preserve it and report it as unattributed.
        }
    }
    var hasUnattributedDeduplication: Bool { !seen.isEmpty }

    /// An installation without push cannot confirm a previous registration.
    func requireNoRegistration(for binding: GuguPushBinding) throws {
        guard rpc?.request.ticket.binding != binding, uncertain?.ticket.binding != binding,
              waitingForClose?.binding != binding, !known.values.contains(where: { $0.ticket.binding == binding }) else {
            throw GuguPushFailure(code: "revocation_unknown", message: "Previous push registration still requires cleanup")
        }
    }

    /// Ordinary logout completes after the next login may already have published.
    /// The close proves absence for exactly one login, never for its successor.
    func confirmLocalSignOut(_ proof: GuguPushCleanupEvidence) throws {
        try proof.validate(expectedScope: proof.scope)
        if let pending = rpc?.request.ticket, pending.scope == proof.scope {
            // A late acknowledgement or timeout cannot recreate the closed write.
            serverClearedTickets.insert(pending.generation)
            rpc = nil
        }
        if uncertain?.ticket.scope == proof.scope { uncertain = nil }
        known = known.filter { $0.value.ticket.scope != proof.scope }
        if waitingForClose == proof.scope {
            waitingForClose = nil
            onRegistrationUnblocked?()
        }
    }

    /// Local withdrawal only. Known/pending writes survive for exact cleanup.
    func invalidate() {
        generation = UUID(); receipt = nil; activeBinding = nil; phase = .none
        seen.removeAll(); seenOrder.removeAll()
    }

    func handle(_ envelope: GuguPushEnvelope, kind: GuguPushEventKind) async -> Bool {
        do {
            let epoch = generation
            try check(envelope.binding, generation: epoch)
            guard matches(envelope) else { return false }
            let settings = await platform.settings()
            try check(envelope.binding, generation: epoch)
            guard settings.visibleAlertsAllowed else { invalidate(); return false }
            guard matches(envelope), UUID(uuidString: envelope.eventId)?.uuidString.lowercased() == envelope.eventId,
                  GuguPushPayload.validRevision(envelope.revision), let receipt else { return false }
            let key = kind.rawValue + ":" + envelope.eventId
            guard seen.insert(key).inserted else { return false }
            seenOrder.append(key)
            if seenOrder.count > 512 { seen.remove(seenOrder.removeFirst()) }
            onHint(.init(receipt: receipt, eventId: envelope.eventId, kind: kind,
                         notificationKind: envelope.kind, revision: envelope.revision, chatId: envelope.chatId))
            return true
        } catch { return false }
    }

    func presentation(for envelope: GuguPushEnvelope) -> GuguPushPresentation {
        guard (try? check(envelope.binding)) != nil, matches(envelope), foregroundPresentation(envelope), let receipt else { return .none }
        // An injected foreground policy cannot make an earlier binding check
        // authorize an account transition performed while it was consulted.
        guard (try? check(envelope.binding)) != nil, matches(envelope) else { return .none }
        return receipt.preferences.sound(for: envelope.kind) ? .alertWithSound : .alert
    }

    private func matches(_ envelope: GuguPushEnvelope) -> Bool {
        phase == .registered && receipt?.ticket.binding == envelope.binding && receipt?.registrationId == envelope.registrationId &&
        receipt?.serverGeneration == envelope.serverGeneration && receipt?.preferences == preferences() &&
        receipt?.preferences.allows(envelope.kind) == true
    }
    private func remember(_ ack: GuguPushRegistrationReceipt, request: GuguPushRegistrationRequest) throws {
        try ack.validate()
        guard ack.ticket == request.ticket, ack.preferences == request.preferences else { throw GuguPushFailure.stale }
        if serverClearedTickets.contains(request.ticket.generation) { return }
        // Both the original register caller and a retirement barrier may await
        // one RPC. A later reader must not reinsert an already-revoked receipt.
        if let prior = settled[request.ticket.generation] {
            guard prior == ack else { throw GuguPushFailure.stale }
            return
        }
        settled[request.ticket.generation] = ack
        known[ack.registrationId] = ack
        if uncertain?.ticket.scope == request.ticket.scope {
            uncertain = nil
        }
        cleanBindings.removeAll { $0 == ack.ticket.binding }
    }
    private func requireRegistrationIdle(_ binding: GuguPushBinding, sessionId: String) throws {
        let scope = GuguPushRetirementScope(binding: binding, originalSessionId: sessionId)
        try scope.validate()
        if let pending = rpc?.request.ticket, pending.scope != scope {
            waitingForClose = pending.scope
        }
        guard !retiring, rpc == nil, phase != .awaitingAPNs,
              !platform.registrationPending else { throw GuguPushFailure.busy }
        // Supersede an unknown outcome only with a fresh write from the very same login.
        if let uncertain, uncertain.ticket.scope != scope {
            waitingForClose = uncertain.ticket.scope
            throw GuguPushFailure.stale
        }
        if let previous = known.values.first(where: { $0.ticket.binding != binding }) {
            waitingForClose = previous.ticket.scope
            throw GuguPushFailure(code: "revocation_unknown", message: "Previous owner notification registration must be retired first")
        }
    }
    private func check(_ binding: GuguPushBinding, generation expected: UUID? = nil, ownerUI: Bool = false) throws {
        guard !Task.isCancelled else { throw GuguPushFailure(code: "cancelled", message: "Notification operation was cancelled") }
        try binding.validate()
        let current: GuguPushBinding
        do { current = try currentBinding() }
        catch let failure as GuguPushFailure { throw failure }
        catch { throw GuguPushFailure(code: "owner_unavailable", message: "A current verified native owner is required") }
        guard current == binding, expected == nil || expected == generation else { throw GuguPushFailure.stale }
        if ownerUI {
            do { try requireOwnerUI() }
            catch let failure as GuguPushFailure { throw failure }
            catch { throw GuguPushFailure(code: "not_granted", message: "Open notification settings in the foreground application") }
        }
    }
    private func snapshot(_ settings: GuguPushSettings, binding: GuguPushBinding) -> GuguPushSnapshot {
        let ours = activeBinding == binding
        return .init(binding: binding, settings: settings, phase: ours ? phase : .none,
                     serverRegistered: ours && phase == .registered && receipt != nil && settings.visibleAlertsAllowed && receipt?.preferences == preferences(),
                     providerAvailable: provider != nil, apnsCallbackPending: platform.registrationPending)
    }
}
