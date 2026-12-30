import Foundation

/// Native short-lease lifecycle for one registered session. Human authentication
/// remains outside this class. An uncertain issue is never issued again.
final class GuguIOSLeaseModel: GuguModelCompleting {
    private struct Pending {
        let context: GuguHostContext
        let body: [String: Any]
        let done: ([String: Any]) -> Void
    }
    private let queue = DispatchQueue(label: "app.gugu.ios.model-lease")
    private let binding: GuguIOSHostBinding
    private let agentId: String
    private let sessionId: String
    private var modelId: String
    /// A model chosen but not yet leased: a task runs on the model it started on, so this becomes the lease model at the
    /// first lease-free request that carries it (as the JS phone host, #4846).
    private var nextModelId: String?
    private let broker: GuguIOSCloudBroker
    private let store: GuguIOSBackendStore
    private let check: () throws -> Void
    private let makeTransport: (GuguNativeModelLease) throws -> GuguModelCompleting
    private var grant: GuguIOSModelGrant?
    private var grantJobId: String?
    private var issuingJobId: String?
    private var requests: [String: Pending] = [:]
    private var transports: [String: GuguModelCompleting] = [:]
    private var seen: Set<String> = []
    private var stopped = false
    private var externalRetirement = false
    private var renewal: DispatchWorkItem?
    private var settlementWaiters: [(Result<Void, Error>) -> Void] = []

    init(binding: GuguIOSHostBinding, agentId: String, sessionId: String, modelId: String, broker: GuguIOSCloudBroker,
         store: GuguIOSBackendStore, check: @escaping () throws -> Void,
         makeTransport: @escaping (GuguNativeModelLease) throws -> GuguModelCompleting = { try GuguModelTransport(lease: $0) }) {
        self.binding = binding; self.agentId = agentId; self.sessionId = sessionId; self.modelId = modelId
        self.broker = broker; self.store = store; self.check = check; self.makeTransport = makeTransport
    }

    func complete(id: String, context: GuguHostContext, body: [String: Any], completion: @escaping ([String: Any]) -> Void) {
        queue.async {
            do {
                try self.check()
                if self.grant == nil, self.issuingJobId == nil, let next = self.nextModelId, body["model"] as? String == next {
                    self.modelId = next; self.nextModelId = nil
                }
                guard !self.stopped, context.ownerId == self.binding.ownerId, context.installationId == self.binding.installationId,
                      context.agentUserId == self.agentId, context.sessionId == self.sessionId, body["model"] as? String == self.modelId else {
                    throw Self.failure("model_lease_mismatch", "Model request differs from the native session")
                }
                guard self.seen.insert(id).inserted else { throw Self.failure("duplicate_conflict", "Model request ID was already admitted") }
                guard self.grantJobId == nil || self.grantJobId == context.jobId, self.issuingJobId == nil || self.issuingJobId == context.jobId else {
                    throw Self.failure("session_busy", "Previous task model lease must settle before another turn")
                }
                self.requests[id] = Pending(context: context, body: body, done: completion)
                if let grant = self.grant { try self.send(id, grant); return }
                if self.issuingJobId != nil { return }
                // @@@ask-before-row - the job counts as issuing while capabilities are read, so its later requests queue and
                // other jobs stay busy; a refusal writes no `leases` row, since nothing was sent.
                let jobId = context.jobId
                self.issuingJobId = jobId
                self.broker.platformModels { answer in self.queue.async { self.issue(jobId: jobId, offered: answer) } }
            } catch {
                if self.requests[id] != nil { self.finish(id, Self.envelope(error)) } else { completion(Self.envelope(error)) }
            }
        }
    }

    private func issue(jobId: String, offered: Result<Void, Error>) {
        let key = "issue:\(jobId)"
        do {
            try offered.get(); try check()
            guard !stopped, requests.values.contains(where: { $0.context.jobId == jobId }) else { issuingJobId = nil; return }
            var created = false
            _ = try store.admit("leases", id: key, fingerprint: GuguHostJournal.digest(["agentId": agentId, "sessionId": sessionId, "modelId": modelId, "jobId": jobId])) {
                created = true
                return ["status": "issuing", "agentId": self.agentId, "sessionId": self.sessionId, "jobId": jobId]
            }
            guard created else { throw Self.failure("model_issue_uncertain", "Original model issue needs reconciliation; it will not be repeated") }
        } catch {
            issuingJobId = nil; failRequests(jobId: jobId, error: error); return
        }
        broker.issueModel(binding: binding, agentId: agentId, sessionId: sessionId, modelId: modelId, recordLease: { leaseId in
            try self.store.update("leases", id: key) { $0["leaseId"] = leaseId; $0["status"] = "issued" }
        }) { result in self.queue.async {
            self.issuingJobId = nil
            switch result {
            case .failure(let error):
                // Certainly no effect (not sent, not connected, or refused): no lease exists, so no row holds the next start.
                // During retirement the row stays: the retirement plan may already have captured it as a scope key.
                if (error as? GuguHostFailure)?.noEffect == true, !self.externalRetirement { try? self.store.remove("leases", id: key) }
                else { try? self.store.update("leases", id: key) { if $0["status"] as? String != "settled" { $0["status"] = $0["leaseId"] == nil ? "issue_uncertain" : "cleanup_required" } } }
                self.failRequests(jobId: jobId, error: error)
            case .success(let grant):
                if self.externalRetirement { return }
                self.grant = grant; self.grantJobId = jobId
                if self.stopped || !self.requests.values.contains(where: { $0.context.jobId == jobId }) {
                    self.settleCurrent { _ in }; return
                }
                self.armRenewal()
                for requestId in Array(self.requests.keys) {
                    do { try self.send(requestId, grant) } catch { self.finish(requestId, Self.envelope(error)) }
                }
            }
        } }
    }

    func selectModel(_ id: String, persist: @escaping () throws -> Void, completion: @escaping (Result<Void, Error>) -> Void) {
        queue.async {
            do {
                try self.check()
                guard !self.stopped, !id.isEmpty else { throw Self.failure("host_not_ready", "Native model session is unavailable") }
                // Recorded now; a task started before this keeps its model, the next task starts on this one (see `complete`).
                if self.grant == nil, self.issuingJobId == nil {
                    let rows = try self.store.snapshot()["leases"] as? [String: [String: Any]] ?? [:]
                    guard !rows.values.contains(where: { $0["agentId"] as? String == self.agentId && $0["sessionId"] as? String == self.sessionId && $0["status"] as? String != "settled" }) else { throw Self.failure("model_cleanup_pending", "Original model cleanup is still pending") }
                }
                try persist()
                self.nextModelId = id == self.modelId ? nil : id
                completion(.success(()))
            } catch { completion(.failure(error)) }
        }
    }

    func cancel(id: String) {
        queue.async {
            self.transports[id]?.cancel(id: id)
            self.finish(id, Self.failure("cancelled", "Model request was cancelled").envelope)
        }
    }

    /// Task completion closes its original lease; another task cannot issue a
    /// replacement until that cleanup succeeds. No token is persisted on failure.
    func finishTurn(jobId: String, completion: @escaping (Result<Void, Error>) -> Void) {
        queue.async {
            if self.externalRetirement {
                do {
                    let record = try self.store.record("leases", id: "issue:\(jobId)")
                    guard record == nil || record?["status"] as? String == "settled" else { throw Self.failure("model_cleanup_pending", "Original lease is held by native retirement cleanup") }
                    completion(.success(()))
                } catch { completion(.failure(error)) }; return
            }
            guard self.issuingJobId != jobId else { completion(.failure(Self.failure("model_issue_uncertain", "Model issue is still in flight"))); return }
            guard self.grantJobId == jobId else {
                do {
                    if let record = try self.store.record("leases", id: "issue:\(jobId)"), record["status"] as? String != "settled" {
                        throw Self.failure("model_cleanup_pending", "Original model issue or cleanup remains unresolved")
                    }
                    completion(.success(()))
                } catch { completion(.failure(error)) }
                return
            }
            self.settleCurrent(completion)
        }
    }
    func stop(completion: @escaping (Result<Void, Error>) -> Void) {
        queue.async {
            self.stopped = true; self.renewal?.cancel(); self.renewal = nil
            for (id, transport) in self.transports { transport.cancel(id: id) }
            for id in Array(self.requests.keys) { self.finish(id, Self.failure("cancelled", "Native model host stopped").envelope) }
            if self.issuingJobId != nil { completion(.failure(Self.failure("model_issue_uncertain", "Original issue must settle before retirement"))); return }
            self.settleCurrent(completion)
        }
    }

    /// Sealed/cold retirement stops local activity without requesting ordinary
    /// credentials. The separate cleanup runner reconciles the retained ledger.
    func quiesce(completion: @escaping (Result<Void, Error>) -> Void) {
        queue.async {
            self.externalRetirement = true; self.grant = nil; self.grantJobId = nil
            self.stopped = true; self.renewal?.cancel(); self.renewal = nil
            for (id, transport) in self.transports { transport.cancel(id: id) }
            for id in Array(self.requests.keys) { self.finish(id, Self.failure("cancelled", "Native model host retired").envelope) }
            if self.issuingJobId != nil { completion(.failure(Self.failure("model_issue_uncertain", "Original issue is still in flight"))) }
            else { completion(.success(())) }
        }
    }

    private func send(_ id: String, _ grant: GuguIOSModelGrant) throws {
        try check()
        guard !stopped, grant.lease.expiresAt > GuguServerClock.shared.now(), let request = requests[id], transports[id] == nil else {
            throw Self.failure("model_lease_expired", "Native model request is unavailable or expired")
        }
        var wire = request.body; wire["model"] = grant.lease.modelId
        let transport = try makeTransport(grant.lease); transports[id] = transport
        transport.complete(id: id, context: request.context, body: wire) { reply in self.queue.async {
            do { try self.check(); self.finish(id, reply) }
            catch { self.finish(id, Self.envelope(error)) }
        } }
    }
    private func finish(_ id: String, _ reply: [String: Any]) {
        transports.removeValue(forKey: id)
        requests.removeValue(forKey: id)?.done(reply)
    }
    private func failRequests(jobId: String, error: Error) {
        for (id, request) in requests where request.context.jobId == jobId { finish(id, Self.envelope(error)) }
    }
    private func armRenewal() {
        renewal?.cancel()
        guard !stopped, let grant else { return }
        let work = DispatchWorkItem { [weak self] in self?.renew() }; renewal = work
        queue.asyncAfter(deadline: .now() + max(1, grant.lease.expiresAt.timeIntervalSince(GuguServerClock.shared.now()) - 120), execute: work)
    }
    private func renew() {
        guard !stopped, let grant else { return }
        broker.renewModel(binding: binding, grant: grant) { result in self.queue.async {
            guard !self.stopped, self.grant?.leaseId == grant.leaseId else { return }
            switch result {
            case .success(let next): self.grant = next; self.armRenewal()
            case .failure(let error):
                if grant.lease.expiresAt <= GuguServerClock.shared.now() {
                    for (id, transport) in self.transports { transport.cancel(id: id) }
                    self.failRequests(jobId: self.grantJobId ?? "", error: error)
                }
                else {
                    let work = DispatchWorkItem { [weak self] in self?.renew() }; self.renewal = work
                    self.queue.asyncAfter(deadline: .now() + min(15, grant.lease.expiresAt.timeIntervalSince(GuguServerClock.shared.now())), execute: work)
                }
            }
        } }
    }
    private func settleCurrent(_ completion: @escaping (Result<Void, Error>) -> Void) {
        if externalRetirement {
            do {
                let rows = try store.snapshot()["leases"] as? [String: [String: Any]] ?? [:]
                guard !rows.values.contains(where: { $0["agentId"] as? String == agentId && $0["sessionId"] as? String == sessionId && $0["status"] as? String != "settled" }) else { throw Self.failure("model_cleanup_pending", "Original lease is held by native retirement cleanup") }
                completion(.success(()))
            } catch { completion(.failure(error)) }; return
        }
        renewal?.cancel(); renewal = nil
        guard let grant, let jobId = grantJobId else {
            do {
                let rows = try store.snapshot()["leases"] as? [String: [String: Any]] ?? [:]
                guard !rows.values.contains(where: { $0["agentId"] as? String == agentId && $0["sessionId"] as? String == sessionId && $0["status"] as? String != "settled" }) else {
                    throw Self.failure("model_cleanup_pending", "Native model issue or cleanup still needs reconciliation")
                }
                completion(.success(()))
            } catch { completion(.failure(error)) }
            return
        }
        settlementWaiters.append(completion)
        guard settlementWaiters.count == 1 else { return }
        let finish: (Result<Void, Error>) -> Void = { result in
            let callbacks = self.settlementWaiters; self.settlementWaiters.removeAll()
            for callback in callbacks { callback(result) }
        }
        broker.settleModel(binding: binding, leaseId: grant.leaseId) { result in self.queue.async {
            do {
                _ = try result.get()
                try self.store.update("leases", id: "issue:\(jobId)") { $0["status"] = "settled" }
                self.grant = nil; self.grantJobId = nil; finish(.success(()))
            } catch {
                try? self.store.update("leases", id: "issue:\(jobId)") { if $0["status"] as? String != "settled" { $0["status"] = "cleanup_required" } }
                finish(.failure(error))
            }
        } }
    }
    private static func failure(_ code: String, _ text: String) -> GuguHostFailure { GuguHostFailure(code: code, message: text) }
    private static func envelope(_ error: Error) -> [String: Any] { (error as? GuguHostFailure ?? failure("model_failed", "Native model lease operation failed")).envelope }
}
