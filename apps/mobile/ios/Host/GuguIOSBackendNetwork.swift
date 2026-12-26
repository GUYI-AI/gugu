import Foundation

extension GuguIOSNativeBackend {
    func heartbeat() {
        guard !stopped, !heartbeatRunning, let expected = binding else { return }
        heartbeatRunning = true; let epoch = generation
        func finish(_ error: Error?) {
            heartbeatRunning = false
            if generation == epoch, !stopped {
                heartbeatError = error; heartbeatHealthy = error == nil
                if error == nil { heartbeatAt = Date(); scheduler?.reportAgents(); commandTick(); inboxTick() }
                publish()
            }
            let waiters = heartbeatWaiters; heartbeatWaiters.removeAll(); for waiter in waiters { waiter() }
        }
        do { try check(expected) } catch { finish(error); return }
        broker.perform(.heartbeat(instanceId: instanceId), binding: expected) { result in self.queue.async {
            do {
                _ = try result.get(); try self.check(expected)
                guard !self.stopped, self.generation == epoch else { finish(nil); return }
                let now = ISO8601DateFormatter().string(from: Date())
                let available = self.startupComplete && self.remoteConnected && self.missingDelivery == nil
                    && self.healthError == nil && self.commandError == nil && self.scheduler?.healthFailure() == nil
                var capabilities: [String: Any] = ["terminals": [], "runtimes": available ? ["pi"] : [],
                    "host_kind": "phone", "os_name": self.metadata["osName"]!, "remote_protocol": self.runtime.remoteProtocol, "min_client_protocol": self.runtime.minimumClientProtocol, "attention_events": 1, "text_attachments": 1,
                    "actions": ["v": 1, "actions": []]]
                // Version proof is independent of temporary connection/inbox readiness.
                if self.proof != nil { capabilities["host_runtime_capability"] = 1 }
                if let version = self.metadata["appVersion"] as? String { capabilities["app_version"] = version }
                let row: [String: Any] = ["device_id": expected.deviceId, "user_id": expected.ownerId, "label": self.metadata["label"]!, "hostname": self.metadata["hostname"]!,
                    "machine_id": expected.installationId, "platform": "ios", "tier": self.metadata["tier"]!, "status": "online", "last_seen_at": now, "updated_at": now, "capabilities": capabilities]
                self.broker.perform(.registerDevice(row), binding: expected) { result in self.queue.async {
                    do { _ = try result.get(); finish(nil) } catch { finish(error) }
                } }
            } catch { finish(error) }
        } }
    }
    func armHeartbeat() {
        heartbeatTimer?.cancel()
        let work = DispatchWorkItem { [weak self] in guard let self, !self.stopped else { return }; self.heartbeat(); self.armHeartbeat() }
        heartbeatTimer = work; queue.asyncAfter(deadline: .now() + 30, execute: work)
    }
    func withdraw(_ expected: GuguIOSHostBinding, completion: @escaping (Result<Void, Error>) -> Void) {
        broker.perform(.readDevice, binding: expected) { result in
            do {
                guard let rows = try result.get() as? [[String: Any]] else { throw Self.failure("cloud_protocol_error", "Device read returned no owned row list") }
                guard let row = rows.first else { completion(.success(())); return }
                guard row["device_id"] as? String == expected.deviceId, row["user_id"] as? String == expected.ownerId,
                      var capabilities = row["capabilities"] as? [String: Any], capabilities["host_kind"] as? String == "phone" else { throw Self.failure("stale_context", "Device capability belongs to another native host") }
                capabilities["runtimes"] = []
                self.broker.perform(.withdrawDevice(capabilities), binding: expected) { result in
                    completion(result.flatMap { raw in Result {
                        guard let rows = raw as? [[String: Any]], rows.count == 1, rows[0]["device_id"] as? String == expected.deviceId else { throw Self.failure("cloud_protocol_error", "Device did not confirm native capability withdrawal") }
                    } })
                }
            } catch { completion(.failure(error)) }
        }
    }
    func recoverLeases(_ expected: GuguIOSHostBinding, completion: @escaping (Result<Void, Error>) -> Void) {
        do {
            let rows = try store?.snapshot()["leases"] as? [String: [String: Any]] ?? [:]
            let pending = rows.filter { $0.value["status"] as? String != "settled" }
            var first: Error?
            let known = pending.compactMap { key, row -> (String, String)? in
                guard let id = row["leaseId"] as? String else { if first == nil { first = Self.failure("model_issue_uncertain", "An earlier model issue has no known lease ID; it will not be repeated") }; return nil }
                return (key, id)
            }
            func next(_ index: Int) {
                guard index < known.count else { completion(first.map { .failure($0) } ?? .success(())); return }
                let (key, lease) = known[index]
                broker.settleModel(binding: expected, leaseId: lease) { result in self.queue.async {
                    do { _ = try result.get(); try self.store?.update("leases", id: key) { $0["status"] = "settled" } }
                    catch { if first == nil { first = error } }
                    next(index + 1)
                } }
            }
            next(0)
        } catch { completion(.failure(error)) }
    }
    func commandTick() {
        guard !stopped, !commandRunning, let expected = binding else { return }
        commandRunning = true; let epoch = generation
        func finish(_ error: Error?) {
            guard generation == epoch else { return }
            commandRunning = false
            if !stopped { commandError = error; publish() }
        }
        func fetch() {
            broker.perform(.pendingCommands(perAgent: 5), binding: expected) { result in self.queue.async {
                do {
                    try self.check(expected); guard self.generation == epoch, !self.stopped else { finish(nil); return }
                    guard let rows = try result.get() as? [[String: Any]] else { throw Self.failure("cloud_protocol_error", "Pending native commands are not an array") }
                    func next(_ index: Int) {
                        guard self.generation == epoch, !self.stopped else { return }
                        guard index < rows.count else { finish(nil); return }
                        guard let id = rows[index]["id"] as? String else {
                            finish(Self.failure("cloud_protocol_error", "Native command has no original ID")); return
                        }
                        // One command's failure is its own: it holds neither the commands behind it nor the host.
                        let completed: (Result<Void, Error>) -> Void = { result in self.queue.async {
                            if case .failure(let error) = result { NSLog("Gugu iOS device command failed (%@)", Self.safe(error).code) }
                            else if self.generation == epoch { self.inboxTick() }
                            next(index + 1)
                        } }
                        if rows[index]["type"] as? String == "agent.create", let create = self.createCommand {
                            create.execute(id: id, completion: completed)
                        } else if rows[index]["type"] as? String == "agent.deliver", let delivery = self.deliveryCommand {
                            delivery.execute(id: id, completion: completed)
                        } else {
                            self.settleControl(rows[index], id: id, binding: expected, completion: completed)
                        }
                    }
                    next(0)
                } catch { finish(error) }
            } }
        }
        if recoveredCommands { fetch() }
        else {
            broker.perform(.recoverCommands, binding: expected) { result in self.queue.async {
                do {
                    guard let count = try result.get() as? Int, count >= 0 else { throw Self.failure("cloud_protocol_error", "Orphan recovery returned no count") }
                    try self.check(expected); guard self.generation == epoch, !self.stopped else { finish(nil); return }
                    self.recoveredCommands = true; fetch()
                } catch { finish(error) }
            } }
        }
    }
    /// Every other command: stop the agent's work, or say that this phone cannot do it. Either way the row is
    /// settled, since a pending command is fetched again on every heartbeat.
    private func settleControl(_ row: [String: Any], id: String, binding expected: GuguIOSHostBinding,
                               completion: @escaping (Result<Void, Error>) -> Void) {
        let token = UUID().uuidString.lowercased(), epoch = generation
        func now() -> String { ISO8601DateFormatter().string(from: Date()) }
        func settle(_ operation: GuguIOSCloudOperation) {
            broker.perform(operation, binding: expected) { result in self.queue.async {
                completion(result.flatMap { raw in Result {
                    guard (raw as? [[String: Any]])?.count == 1 else { throw Self.failure("admission_uncertain", "Native command did not confirm its settlement") }
                } })
            } }
        }
        func refuse(_ message: String) { settle(.failCommand(id: id, claimToken: token, message: message, at: now())) }
        broker.perform(.claimCommand(id: id, claimToken: token, instanceId: instanceId, at: now()), binding: expected) { result in self.queue.async {
            do {
                guard (try result.get() as? [[String: Any]])?.count == 1 else { throw Self.failure("admission_uncertain", "Native command claim was not confirmed") }
                try self.check(expected); guard self.generation == epoch, !self.stopped else { throw Self.failure("stale_context", "Native backend was retired") }
                let type = row["type"] as? String ?? "unknown"
                guard type == "agent.stop" else { refuse("This iPhone app cannot run \(type)"); return }
                guard let agentId = (row["payload"] as? [String: Any])?["agent_user_id"] as? String,
                      let agent = try self.activeRecords().first(where: { $0["agentUserId"] as? String == agentId }),
                      let session = agent["sessionId"] as? String, let scheduler = self.scheduler else { refuse("The agent has no session on this phone"); return }
                // Postgres timestamps carry microseconds, or none; whole seconds are enough here.
                guard let asked = (row["created_at"] as? String).map({ $0.replacingOccurrences(of: "\\.[0-9]+", with: "", options: .regularExpression) })
                    .flatMap({ ISO8601DateFormatter().date(from: $0) }) else { refuse("The stop request has no readable time"); return }
                scheduler.cancel(sessionId: session, requestId: id, admittedBefore: asked.timeIntervalSince1970 + 1) { cancelled in self.queue.async {
                    switch cancelled {
                    case .success(let stopped): settle(.completeCommand(id: id, claimToken: token, result: ["stopped": stopped], at: now()))
                    case .failure(let error): refuse(Self.safe(error).message)
                    }
                } }
            } catch { completion(.failure(error)) }
        } }
    }
    func inboxTick() {
        guard !stopped, !inboxRunning, let expected = binding, let inbox else { return }
        inboxRunning = true; let epoch = generation
        do {
            let agents = try activeRecords().compactMap { $0["agentUserId"] as? String }.sorted()
            var first: Error?
            func next(_ index: Int) {
                guard generation == epoch, !stopped else { return }
                guard index < agents.count else {
                    let changed = self.inboxHealthy != (first == nil)
                    self.inboxRunning = false; self.inboxHealthy = first == nil; self.inboxError = first
                    self.publish()
                    // Publish/withdraw the actual capability after reconciliation.
                    if changed { self.heartbeat() }
                    return
                }
                inbox.pull(agentId: agents[index]) { result in self.queue.async {
                    guard self.generation == epoch, !self.stopped else { return }
                    do { _ = try result.get(); try self.check(expected) }
                    catch {
                        // A refusal about one agent's own inbox leaves the other agents, and this phone, working;
                        // only a cloud or credential outage says delivery itself is down.
                        let failure = Self.safe(error)
                        NSLog("Gugu iOS inbox reconciliation failed (%@)", failure.code)
                        if first == nil, ["cloud_transport_uncertain", "auth_unavailable"].contains(failure.code) || failure.code == "cloud_http_error" && !failure.noEffect { first = error }
                    }
                    next(index + 1)
                } }
            }
            next(0)
        } catch { inboxRunning = false; inboxHealthy = false; inboxError = error; publish() }
    }
}
