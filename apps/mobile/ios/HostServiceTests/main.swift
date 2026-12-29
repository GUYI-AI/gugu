import Foundation
import CryptoKit

private func require(_ condition: @autoclosure () throws -> Bool, _ text: String) throws {
    if try !condition() { throw GuguHostFailure(code: "service_test_failed", message: text) }
}
private func wait<T>(_ work: (@escaping (T) -> Void) -> Void) throws -> T {
    let semaphore = DispatchSemaphore(value: 0); var result: T?
    work { result = $0; semaphore.signal() }
    try require(semaphore.wait(timeout: .now() + 10) == .success, "Native service callback timed out"); return result!
}
private func eventually(_ message: String, _ condition: () -> Bool) throws {
    let deadline = Date().addingTimeInterval(10)
    while !condition() { try require(Date() < deadline, message); Thread.sleep(forTimeInterval: 0.01) }
}
private final class Socket: GuguIOSRealtimeSocket {
    private let acknowledge: Bool
    private let lock = NSLock()
    private var queued: [String] = []
    private var receiver: ((Result<String, Error>) -> Void)?
    init(acknowledge: Bool) { self.acknowledge = acknowledge }
    func resume() {}
    func send(_ text: String, completion: @escaping (Error?) -> Void) {
        completion(nil)
        guard acknowledge else { return }
        let frame = try! JSONSerialization.jsonObject(with: Data(text.utf8)) as! [String: Any]
        let reply: [String: Any] = ["topic": frame["topic"]!, "event": "phx_reply", "ref": frame["ref"]!, "join_ref": frame["join_ref"] ?? NSNull(), "payload": ["status": "ok", "response": [:]]]
        let text = String(decoding: try! JSONSerialization.data(withJSONObject: reply), as: UTF8.self)
        lock.lock(); if let receiver { self.receiver = nil; lock.unlock(); receiver(.success(text)) } else { queued.append(text); lock.unlock() }
    }
    func receive(completion: @escaping (Result<String, Error>) -> Void) {
        lock.lock(); if queued.isEmpty { receiver = completion; lock.unlock() } else { let value = queued.removeFirst(); lock.unlock(); completion(.success(value)) }
    }
    func close() { lock.lock(); receiver = nil; lock.unlock() }
}
private final class Executor: GuguNativeToolExecutor {
    func validateAccess(_ control: GuguNativeToolControl) throws { try control.checkActive() }
    func execute(_ request: GuguNativeToolRequest, control: GuguNativeToolControl, completion: @escaping ([String: Any]) -> Void) { completion(["ok": false, "code": "fixture", "message": "No calendar execution in this test"]) }
}
private final class HeldModel: GuguModelCompleting {
    let started = DispatchSemaphore(value: 0)
    func complete(id: String, context: GuguHostContext, body: [String: Any], completion: @escaping ([String: Any]) -> Void) {
        started.signal()
    }
    func cancel(id: String) {}
}

private final class StopTransport {
    enum Mode: String, CaseIterable {
        case ackBeforeStop, ackDuringStop, lostBeforeStop, lostDuringStop, rejectedDuringStop, stopBeforeSend
        case lostIdle, lostWithdrawal, pendingBatch
        case removedWhileIdle, movedWhileIdle, otherDenial, removedDuringTurn
    }
    enum Held: Hashable { case command, presence, terminal }
    let mode: Mode
    let binding: GuguIOSHostBinding
    let agent = UUID().uuidString.lowercased(), survivor = UUID().uuidString.lowercased()
    private let initial = UUID().uuidString.lowercased(), next = UUID().uuidString.lowercased()
    private let lock = NSRecursiveLock()
    private var replies: [Held: () -> Void] = [:]
    private var writes: [String] = []
    private var denied = 0
    var refusals: Int { lock.lock(); defer { lock.unlock() }; return denied }
    private var didFail = false, armed = false
    let claimed = DispatchSemaphore(value: 0)
    init(_ mode: Mode, _ binding: GuguIOSHostBinding) { self.mode = mode; self.binding = binding }
    var committed: [String] { lock.lock(); defer { lock.unlock() }; return writes }
    func arm() { lock.lock(); armed = true; lock.unlock() }
    func held(_ kind: Held) -> Bool { lock.lock(); defer { lock.unlock() }; return replies[kind] != nil }
    func release(_ kind: Held) {
        lock.lock(); let reply = replies.removeValue(forKey: kind); lock.unlock()
        reply?()
    }
    func send(_ request: URLRequest, _ done: @escaping (Data?, URLResponse?, Error?) -> Void) {
        lock.lock(); defer { lock.unlock() }
        let url = request.url!
        let body = request.httpBody.flatMap { try? JSONSerialization.jsonObject(with: $0) as? [String: Any] } ?? [:]
        func respond(_ value: Any, _ status: Int = 200) {
            done(try! JSONSerialization.data(withJSONObject: value, options: [.fragmentsAllowed]),
                 HTTPURLResponse(url: url, statusCode: status, httpVersion: nil, headerFields: nil), nil)
        }
        switch url.lastPathComponent {
        case "runtime_instance_heartbeat": respond(NSNull())
        case "recover_orphaned_device_commands": respond(0)
        case "pull_agent_inbox_v2": respond([Any]())
        case "active_users": respond([["id": agent, "type": "agent", "owner_user_id": binding.ownerId, "device_id": binding.deviceId]])
        case "capabilities": respond(["release": "fixture", "capabilities": ["platform_models"]])
        case "model-access":
            if body["action"] as? String == "issue" {
                respond(["session_id": UUID().uuidString.lowercased(), "protocol": "openai-chat-completions",
                         "relay_url": "https://model.invalid", "token": "synthetic", "model": "fixture",
                         "expires_at": ISO8601DateFormatter().string(from: Date().addingTimeInterval(3600))])
            } else { respond(["ok": true]) }
        case "fetch_fair_pending_device_commands":
            guard mode == .pendingBatch, armed else { respond([Any]()); return }
            armed = false
            respond([["id": initial, "type": "agent.deliver"], ["id": next, "type": "agent.create"]])
        case "gugu_device_commands":
            if request.httpMethod == "PATCH" { claimed.signal(); respond([Any]()); return }
            if url.query?.contains(initial) == true {
                let row: [String: Any] = ["id": initial, "type": "agent.deliver", "device_id": binding.deviceId, "status": "done",
                    "payload": ["agent_user_id": agent], "result": ["agent_user_id": agent, "delivered": true]]
                replies[.command] = { respond([row]) }
            } else {
                respond([["id": next, "type": "agent.create", "device_id": binding.deviceId, "status": "pending"]])
            }
        case "set_agent_runtime_state":
            if body["p_agent_user_id"] as? String == survivor { respond(NSNull()); return }
            guard body["p_agent_user_id"] as? String == agent, let status = body["p_agent_status"] as? String,
                  ["working": "running", "idle": "idle"][status] == body["p_activity_status"] as? String else {
                done(nil, nil, URLError(.badServerResponse)); return
            }
            if !writes.isEmpty, [.removedWhileIdle, .movedWhileIdle, .otherDenial, .removedDuringTurn].contains(mode) {
                denied += 1
                let message: String
                switch mode {
                case .movedWhileIdle: message = "set_agent_runtime_state requires an owned agent"
                case .otherDenial: message = "permission denied for function set_agent_runtime_state"
                default: message = "agent is not writable by current user"
                }
                let reject = { respond(["code": "42501", "message": message, "details": NSNull(), "hint": NSNull()], 403) }
                if status == "working" { replies[.presence] = reject } else { reject() }
                return
            }
            // Commit independently of releasing the HTTP receipt.
            if status == "working" {
                if mode != .rejectedDuringStop { writes.append(status) }
                replies[.presence] = { [mode] in
                    if mode == .lostBeforeStop || mode == .lostDuringStop { done(nil, nil, URLError(.timedOut)) }
                    else { respond(NSNull(), mode == .rejectedDuringStop ? 503 : 200) }
                }
            } else if writes.isEmpty {
                writes.append(status)
                if mode == .stopBeforeSend { replies[.presence] = { respond(NSNull()) } }
                else { respond(NSNull()) }
            } else if mode == .lostIdle, !didFail {
                didFail = true; done(nil, nil, URLError(.timedOut))
            } else {
                writes.append(status)
                if mode == .pendingBatch { replies[.terminal] = { respond(NSNull()) } }
                else { respond(NSNull()) }
            }
        case "gugu_devices":
            if request.httpMethod == "PATCH", mode == .lostWithdrawal, !didFail {
                didFail = true; done(nil, nil, URLError(.networkConnectionLost)); return
            }
            respond([["device_id": binding.deviceId, "user_id": binding.ownerId, "capabilities": ["host_kind": "phone"]]])
        default: done(nil, nil, URLError(.unsupportedURL))
        }
    }
}

private func testStop(_ mode: StopTransport.Mode, root: URL, runtime: GuguPackagedRuntime, binding: GuguIOSHostBinding) throws {
    let cloud = StopTransport(mode, binding), model = HeldModel(), dir = root.appendingPathComponent(mode.rawValue)
    let access = GuguIOSOwnerAccess(root: dir.appendingPathComponent("owner"), verifiedIdentity: { binding },
        requireOwnerUI: {}, calendarHasFullAccess: { false }, revokeCalendarAccess: { _ in })
    func makeService(reconnect: Bool) throws -> GuguIOSHostService {
        try GuguIOSHostService(root: dir.appendingPathComponent("service"), runtime: runtime,
            lifecycle: .init(root: dir.appendingPathComponent("journal"), verifiedIdentity: { binding }), ownerAccess: access,
            configuration: .init(version: 1, supabaseUrl: "https://fixture.invalid", anonKey: "public"),
            credentials: { expected in
                try require(expected == binding, "Stop changed owner")
                return .init(binding: expected, accessToken: "synthetic", expiresAt: Date().addingTimeInterval(3600))
            }, executor: { _ in Executor() },
            deviceMetadata: { ["label": "Phone", "hostname": "fixture", "osName": "iOS", "tier": "mobile"] },
            brokerSend: cloud.send, socketFactory: { _ in Socket(acknowledge: reconnect) }, modelTransport: { _ in model })
    }
    let service = try makeService(reconnect: false)
    let input = ["expectedBinding": ["ownerId": binding.ownerId, "deviceId": binding.deviceId, "installationId": binding.installationId]]
    let backend = service.backend
    let _: [String: Any] = try wait { service.configure(input, completion: $0) }
    try eventually("Initial reconciliation stalled") { backend.queue.sync {
        backend.inboxHealthy && !backend.heartbeatRunning && !backend.commandRunning && !backend.inboxRunning
    } }
    let (scheduler, agent) = try backend.queue.sync { () throws -> (GuguIOSTaskScheduler, [String: Any]) in
        backend.heartbeatTimer?.cancel()
        _ = try backend.store!.admit("agents", id: cloud.agent, fingerprint: "test") {
            ["agentUserId": cloud.agent, "ownerId": binding.ownerId, "deviceId": binding.deviceId,
             "sessionId": UUID().uuidString.lowercased(), "contextEpoch": UUID().uuidString.lowercased(),
             "modelId": "catalog-id", "displayName": "Fixture", "chatId": UUID().uuidString, "status": "idle"]
        }
        return (backend.scheduler!, try backend.store!.record("agents", id: cloud.agent)!)
    }
    if mode == .stopBeforeSend {
        // Keep Working queued behind the first idle until admission closes.
        scheduler.establish(agent) { _ in }
        try eventually("Initial idle was never sent") { cloud.held(.presence) }
    } else {
        let established: Result<Void, Error> = try wait { scheduler.establish(agent, completion: $0) }
        try established.get()
    }
    try require(cloud.committed == ["idle"], "Missing initial idle")
    func stop() throws -> [String: Any] { try wait { service.stopHost(input, completion: $0) } }
    func checkArchived(jobId: String? = nil) throws {
        let saved = try backend.store!.record("agents", id: cloud.agent)
        try require(saved?["status"] as? String == "archived" && saved?["sessionId"] as? String == agent["sessionId"] as? String,
                    "Removed agent was not archived with its history")
        let disk = try GuguIOSBackendStore(root: dir.appendingPathComponent("service/backend"), binding: binding)
        let session = UUID().uuidString.lowercased()
        _ = try disk.admit("agents", id: cloud.survivor, fingerprint: "survivor") {
            ["agentUserId": cloud.survivor, "ownerId": binding.ownerId, "deviceId": binding.deviceId,
             "sessionId": session, "contextEpoch": UUID().uuidString.lowercased(), "modelId": "catalog-id",
             "displayName": "Active", "chatId": UUID().uuidString, "status": "idle"]
        }
        try disk.enterAttention(agentId: cloud.survivor, status: "error")
        let restarted = try makeService(reconnect: true)
        let reopened: [String: Any] = try wait { restarted.configure(input, completion: $0) }
        try require(reopened["ownerId"] as? String == binding.ownerId, "Unable to reopen without removed identity")
        try eventually("Restarted host did not become ready") { (try? restarted.backend.state(binding: binding)["ready"] as? Bool) == true }
        let state: [String: Any] = try wait { restarted.hostState(input, completion: $0) }
        let listed: [String: Any] = try wait { done in
            restarted.hostCall(["expectedBinding": input["expectedBinding"]!, "id": UUID().uuidString.lowercased(),
                              "channel": "sessionTimeline.sessionsList", "args": []], completion: done)
        }
        let snapshot = state["sessions"] as? [[String: Any]]
        let timeline = (listed["result"] as? [String: Any])?["sessions"] as? [[String: Any]]
        if let jobId {
            let job = try restarted.backend.lifecycle.journal(binding: binding).job(jobId)
            try require((job["context"] as? [String: Any])?["sessionId"] as? String == agent["sessionId"] as? String &&
                        (job["events"] as? [[String: Any]])?.isEmpty == false, "Restart lost archived task history")
        }
        let stopped: [String: Any] = try wait { restarted.stopHost(input, completion: $0) }
        try require(stopped.isEmpty && cloud.refusals == 1, "Archived agent was written again")
        let retained = try disk.record("agents", id: cloud.agent)
        try require(retained?["status"] as? String == "archived" && retained?["sessionId"] as? String == agent["sessionId"] as? String,
                    "Restart discarded archived session history")
        try require(snapshot?.count == 1 && snapshot?.first?["sessionId"] as? String == session &&
                    timeline?.count == 1 && timeline?.first?["conversationId"] as? String == session,
                    "Restart should list only the active session (hostState=\(snapshot?.count ?? -1), sessionsList=\(timeline?.count ?? -1))")
        try require(timeline?.first?["lastInteractedAt"] is String, "A failed session was listed without the time it failed")
    }
    if [.removedWhileIdle, .movedWhileIdle, .otherDenial].contains(mode) {
        let first = try stop()
        if mode == .otherDenial {
            let code = (first["error"] as? [String: Any])?["code"] as? String
            try require(code == "cloud_http_error", "Unrelated 403 was swallowed")
            try require(try backend.store!.record("agents", id: cloud.agent)?["status"] as? String == "idle", "Unrelated 403 archived the agent")
        } else {
            if !first.isEmpty {
                let retry = try stop()
                let codes = [first, retry].map { ($0["error"] as? [String: Any])?["code"] as? String ?? "ok" }
                throw GuguHostFailure(code: "service_test_failed", message: "Removed identity blocked stop: \(codes)")
            }
            try checkArchived()
        }
        return
    }
    let jobId = UUID().uuidString.lowercased()
    let admitted: Result<Void, Error> = try wait {
        scheduler.admit(agent: agent, text: "Run until stopped", id: jobId, completion: $0)
    }
    try admitted.get()
    try require(model.started.wait(timeout: .now() + 5) == .success, "Pi did not start")
    try eventually("No in-flight presence") { cloud.held(.presence) }
    if mode == .removedDuringTurn {
        cloud.release(.presence)
        try eventually("Running removed identity was not archived") {
            (try? backend.store!.record("agents", id: cloud.agent)?["status"] as? String) == "archived"
        }
        try require(try stop().isEmpty, "Removed running agent prevented stop")
        try checkArchived(jobId: jobId)
        return
    }
    let during = [.ackDuringStop, .lostDuringStop, .rejectedDuringStop, .stopBeforeSend].contains(mode)
    if !during {
        cloud.release(.presence)
        _ = try scheduler.projection.diagnostics() // the JSC queue has handled the receipt
    }
    if mode == .pendingBatch {
        backend.queue.sync { cloud.arm(); backend.commandTick() }
        try eventually("First command was never read") { cloud.held(.command) }
    }
    let finished = DispatchSemaphore(value: 0)
    var reply: [String: Any]?
    service.stopHost(input) { reply = $0; finished.signal() }
    if during {
        try eventually("Stop did not close admission") { backend.queue.sync { backend.stopped } }
        // Cross the scheduler and JSC queues in order. Terminal idle is now
        // queued behind the earlier write, whose HTTP response is still held.
        _ = scheduler.healthFailure()
        _ = try scheduler.projection.diagnostics()
        try require(finished.wait(timeout: .now()) == .timedOut, "Stop skipped the outstanding write")
        cloud.release(.presence)
    }
    if mode == .pendingBatch {
        try eventually("Terminal idle was never sent") { cloud.held(.terminal) }
        cloud.release(.command)
        let claimed = cloud.claimed.wait(timeout: .now() + 1) == .success
        try require(finished.wait(timeout: .now()) == .timedOut, "Stop returned without the idle receipt")
        cloud.release(.terminal)
        try require(!claimed, "Claimed a second command while waiting for the terminal idle receipt")
    }
    try require(finished.wait(timeout: .now() + 5) == .success, "Stop never completed")
    let failed = reply?["error"] != nil
    let expectedFailure = mode == .lostIdle || mode == .lostWithdrawal
    if failed {
        let retried = try stop()
        try require(retried.isEmpty, "Second stop failed: \((retried["error"] as? [String: Any])?["code"] ?? "unknown")")
    }
    let trace = cloud.committed
    try require(trace.last == "idle", "Cloud still busy after Stop (first failure=\(failed)): \(trace)")
    try require(failed == expectedFailure, "Wrong stop result for \(mode): \(trace)")
    if mode == .stopBeforeSend || mode == .rejectedDuringStop {
        try require(trace == ["idle", "idle"], "Stop must commit final idle without admitting queued Working: \(trace)")
    } else {
        try require(trace == ["idle", "working", "idle"], "Unexpected committed states: \(trace)")
    }
    if expectedFailure {
        let reopened: [String: Any] = try wait { service.configure(input, completion: $0) }
        try require(reopened["ownerId"] as? String == binding.ownerId, "Stop retry did not allow restart")
        try require(try stop().isEmpty, "Reopened host could not stop")
    }
}

/// One message this phone cannot read and two commands it was never built for, as one stuck phone had them: each is
/// answered for itself and the host stays ready.
private func testPoison(root: URL, runtime: GuguPackagedRuntime, binding: GuguIOSHostBinding) throws {
    let agent = UUID().uuidString.lowercased(), chat = UUID().uuidString.lowercased(), source = UUID().uuidString.lowercased(), sender = UUID().uuidString.lowercased()
    let stop = UUID().uuidString.lowercased(), mystery = UUID().uuidString.lowercased(), dir = root.appendingPathComponent("poison")
    let lock = NSRecursiveLock(); var offered = false, read = false, settled: [String: String] = [:], notices: [[String: Any]] = [], runtimes: [String]?
    let access = GuguIOSOwnerAccess(root: dir.appendingPathComponent("owner"), verifiedIdentity: { binding },
        requireOwnerUI: {}, calendarHasFullAccess: { false }, revokeCalendarAccess: { _ in })
    let service = try GuguIOSHostService(root: dir.appendingPathComponent("service"), runtime: runtime,
        lifecycle: .init(root: dir.appendingPathComponent("journal"), verifiedIdentity: { binding }), ownerAccess: access,
        configuration: .init(version: 1, supabaseUrl: "https://fixture.invalid", anonKey: "public"),
        credentials: { expected in .init(binding: expected, accessToken: "synthetic", expiresAt: Date().addingTimeInterval(3600)) },
        executor: { _ in Executor() }, deviceMetadata: { ["label": "Phone", "hostname": "fixture", "osName": "iOS", "tier": "mobile"] },
        brokerSend: { request, done in
            lock.lock(); defer { lock.unlock() }
            let url = request.url!, body = request.httpBody.flatMap { try? JSONSerialization.jsonObject(with: $0) as? [String: Any] } ?? [:]
            var reply: Any = NSNull()
            switch url.lastPathComponent {
            case "recover_orphaned_device_commands": reply = 0
            case "fetch_fair_pending_device_commands":
                let stopRow: [String: Any] = ["id": stop, "type": "agent.stop", "payload": ["agent_user_id": UUID().uuidString.lowercased()], "created_at": "2026-12-24T09:08:39.612893+00:00"]
                let mysteryRow: [String: Any] = ["id": mystery, "type": "agent.mystery", "payload": ["agent_user_id": agent]]
                let rows: [[String: Any]] = offered ? [] : [stopRow, mysteryRow]
                reply = rows; offered = true
            case "gugu_device_commands":
                let id = url.query?.contains(stop) == true ? stop : mystery
                if let status = body["status"] as? String, status != "running" { settled[id] = status }
                reply = [["id": id]]
            case "pull_agent_inbox_v2":
                var row: [String: Any] = ["id": source, "chat_id": chat, "chat_kind": "channel", "seq": 1, "content": "unreadable", "content_type": "text"]
                row["sender_user_id"] = sender; row["sender_type"] = "human"; row["to_user_ids"] = [agent]; row["created_at"] = "2026-11-08T00:00:00Z"
                row["client_message_id"] = NSNull(); row["named_identities"] = [String: Any](); row["file_item_id"] = NSNull(); row["file_blob_id"] = NSNull()
                let rows: [[String: Any]] = read ? [] : [row]
                reply = rows
            case "active_users": reply = [["id": agent, "type": "agent", "owner_user_id": binding.ownerId, "device_id": binding.deviceId]]
            case "list_member_ids": reply = [["user_id": agent], ["user_id": sender]]
            case "messages": notices.append(body)
            case "mark_read_on_deliver": read = body["p_message_id"] as? String == source
            case "gugu_devices":
                if let capabilities = body["capabilities"] as? [String: Any] { runtimes = capabilities["runtimes"] as? [String] }
                reply = [["device_id": binding.deviceId, "user_id": binding.ownerId, "capabilities": ["host_kind": "phone"]]]
            default: break
            }
            done(try! JSONSerialization.data(withJSONObject: reply, options: [.fragmentsAllowed]), HTTPURLResponse(url: url, statusCode: 200, httpVersion: nil, headerFields: nil), nil)
        }, socketFactory: { _ in Socket(acknowledge: true) })
    let input = ["expectedBinding": ["ownerId": binding.ownerId, "deviceId": binding.deviceId, "installationId": binding.installationId]]
    let backend = service.backend
    let _: [String: Any] = try wait { service.configure(input, completion: $0) }
    try eventually("Host did not become ready") { (try? backend.state(binding: binding)["ready"] as? Bool) == true }
    try backend.queue.sync {
        _ = try backend.store!.admit("agents", id: agent, fingerprint: "poison") {
            ["agentUserId": agent, "ownerId": binding.ownerId, "deviceId": binding.deviceId, "sessionId": UUID().uuidString.lowercased(),
             "contextEpoch": UUID().uuidString.lowercased(), "modelId": "catalog-id", "displayName": "Fixture", "chatId": chat, "status": "idle"]
        }
        backend.commandTick(); backend.inboxTick()
    }
    try eventually("Commands or the unreadable row were not settled") { lock.lock(); defer { lock.unlock() }; return settled.count == 2 && read }
    try eventually("Reconciliation did not finish") { backend.queue.sync { !backend.inboxRunning && !backend.commandRunning && !backend.heartbeatRunning } }
    let state = try backend.state(binding: binding)
    lock.lock(); let seen = settled, posted = notices, published = runtimes; lock.unlock()
    try require(state["ready"] as? Bool == true && published == ["pi"], "A command or row took the host down: \(state) \(published ?? [])")
    try require(seen[stop] == "error" && seen[mystery] == "error", "Unrunnable commands were not failed: \(seen)")
    try require(posted.count == 1 && posted[0]["chat_id"] as? String == chat && posted[0]["reply_to_message_id"] as? String == source
        && (posted[0]["client_message_id"] as? String)?.hasSuffix(":deliveryRejected") == true, "The unreadable message was not said on its chat: \(posted)")
    let stopped: [String: Any] = try wait { service.stopHost(input, completion: $0) }
    try require(stopped.isEmpty, "Poisoned host did not stop cleanly")
}

@main struct HostServiceTests {
    static func main() throws {
        let root = URL(fileURLWithPath: CommandLine.arguments[1]), asset = try Data(contentsOf: URL(fileURLWithPath: CommandLine.arguments[2]))
        let owner = UUID().uuidString.lowercased(), install = UUID().uuidString.lowercased()
        let binding = GuguIOSHostBinding(ownerId: owner, deviceId: "phone-\(install)-\(owner)", installationId: install)
        var current = binding, localUI = true, publicationAvailable = true
        let access = GuguIOSOwnerAccess(root: root.appendingPathComponent("owner"), verifiedIdentity: {
            guard publicationAvailable else { throw GuguHostFailure(code: "stale_context", message: "Synthetic publication sealed") }
            return current
        }, requireOwnerUI: {
            guard localUI else { throw GuguHostFailure(code: "not_granted", message: "Synthetic foreground UI unavailable") }
        }, calendarHasFullAccess: { false }, revokeCalendarAccess: { _ in })
        let lifecycle = GuguIOSHostLifecycle(root: root.appendingPathComponent("journal"), verifiedIdentity: { current })
        let runtime = GuguPackagedRuntime(asset: asset, sha256: SHA256.hash(data: asset).map { String(format: "%02x", $0) }.joined(), piVersion: "1.4.0", remoteProtocol: 21, minimumClientProtocol: 18)
        let lock = NSLock(); var network = 0, sealedOrdinaryAttempts = 0, advertisements: [[String: Any]] = [], acknowledgeJoins = false
        let retirementId = UUID().uuidString.lowercased(), retirementDeadline = Date().addingTimeInterval(120)
        let service = try GuguIOSHostService(root: root.appendingPathComponent("service"), runtime: runtime, lifecycle: lifecycle, ownerAccess: access,
            configuration: .init(version: 1, supabaseUrl: "https://fixture.invalid", anonKey: "public"), credentials: { expected in
                guard publicationAvailable else {
                    lock.lock(); sealedOrdinaryAttempts += 1; lock.unlock()
                    throw GuguHostFailure(code: "stale_context", message: "Synthetic ordinary credentials sealed")
                }
                guard expected == current else { throw GuguHostFailure(code: "stale_context", message: "Synthetic publication changed") }
                return .init(binding: expected, accessToken: "synthetic-native-human", expiresAt: Date().addingTimeInterval(3600))
            }, executor: { _ in Executor() }, deviceMetadata: { ["label": "Synthetic iPhone", "hostname": "synthetic", "osName": "iOS fixture", "tier": "mobile"] }, brokerSend: { request, done in
                lock.lock(); network += 1; lock.unlock()
                let name = request.url!.lastPathComponent; var reply: Any = NSNull()
                if name == "recover_orphaned_device_commands" { reply = 0 }
                else if name == "fetch_fair_pending_device_commands" || request.httpMethod == "GET" { reply = [Any]() }
                else if name == "gugu_devices", let body = request.httpBody {
                    let value = try! JSONSerialization.jsonObject(with: body) as! [String: Any]
                    lock.lock(); advertisements.append(value); lock.unlock(); reply = [value]
                }
                done(try! JSONSerialization.data(withJSONObject: reply, options: [.fragmentsAllowed]), HTTPURLResponse(url: request.url!, statusCode: 200, httpVersion: nil, headerFields: nil), nil)
            }, socketFactory: { _ in
                lock.lock(); let acknowledge = acknowledgeJoins; lock.unlock()
                return Socket(acknowledge: acknowledge)
            }, retirementAuthorization: { expected, id, operation in
                try require(expected == binding && id == retirementId, "Retirement permit escaped its original scope")
                return try .init(binding: expected, retirementId: id, operation: operation, accessToken: "synthetic-native-retirement", expiresAt: retirementDeadline)
            })
        let raw: [String: Any] = ["ownerId": owner, "deviceId": binding.deviceId, "installationId": install]
        var cases: [String] = []
        try require(network == 0, "Construction performed a cloud call")
        for field in ["accessToken", "refreshToken", "supabaseUrl", "grants"] {
            let rejected: [String: Any] = try wait { service.configure(["expectedBinding": raw, field: "synthetic-forbidden"], completion: $0) }
            try require((rejected["error"] as? [String: Any])?["code"] as? String == "invalid_args", "Legacy credential, URL or grant field was accepted")
        }
        try require(network == 0, "Rejected configuration sent a cloud request")
        cases.append("constructor_and_rejected_token_URL_grant_inputs_perform_zero_HTTP")
        for method in ["state", "call", "stop"] {
            let rejected: [String: Any] = try wait { done in
                if method == "state" { service.hostState(["ownerId": owner], completion: done) }
                else if method == "stop" { service.stopHost(["ownerId": owner], completion: done) }
                else { service.hostCall(["ownerId": owner, "id": UUID().uuidString.lowercased(), "channel": "appSettings.get", "args": ["notifications"]], completion: done) }
            }
            try require((rejected["error"] as? [String: Any])?["code"] as? String == "invalid_args", "Owner-only native wire remained a successful bypass")
        }
        let incomplete: [String: Any] = try wait { service.hostState(["expectedBinding": ["ownerId": owner]], completion: $0) }
        try require((incomplete["error"] as? [String: Any])?["code"] as? String == "invalid_args" && network == 0, "Incomplete native wire binding reached backend")
        cases.append("owner_only_and_incomplete_binding_wire_reject_before_HTTP")

        let configured: [String: Any] = try wait { service.configure(["expectedBinding": raw], completion: $0) }
        try require(configured["ownerId"] as? String == owner && configured["ready"] as? Bool == false && configured["errorCode"] as? String == "delivery_reconciling", "Unreconciled delivery claimed ready")
        let read: (String, [Any]) throws -> [String: Any] = { channel, args in try wait { service.hostCall(["expectedBinding": raw, "id": UUID().uuidString.lowercased(), "channel": channel, "args": args], completion: $0) } }
        let absent = try read("appSettings.get", ["notifications"])
        try require((absent["error"] as? [String: Any])?["code"] as? String == "settings_unavailable", "Absent preference was inferred enabled")
        _ = try read("appSettings.update", ["notifications", ["enabled": false, "sound": true]])
        let value = try read("appSettings.get", ["notifications"])["result"] as? [String: Any]
        try require(value?["enabled"] as? Bool == false && value?["sound"] as? Bool == true, "Local notification readback differs")
        let disk = try GuguIOSBackendStore(root: root.appendingPathComponent("service/backend"), binding: binding)
        try require(try GuguIOSLocalAppSettings(store: disk).get()["enabled"] as? Bool == false, "Independent disk handle lost local preference")
        cases.append("named_local_notification_get_update_persist_without_ready_or_remote_defaults")
        localUI = false
        let denied = try read("appSettings.update", ["notifications", ["enabled": true, "sound": false]])
        try require((denied["error"] as? [String: Any])?["code"] as? String == "not_granted", "Non-foreground UI changed preference")
        localUI = true
        let invalid = try read("appSettings.update", ["notifications", ["enabled": 1, "sound": true]])
        try require((invalid["error"] as? [String: Any])?["code"] as? String == "invalid_args", "Numeric pseudo-boolean was persisted")
        let remote: [String: Any] = try wait { service.adapter.hostCall(ownerId: owner, id: UUID().uuidString.lowercased(), channel: "appSettings.get", args: ["notifications"], origin: .remoteAgent, expectedBinding: binding, completion: $0) }
        try require((remote["error"] as? [String: Any])?["code"] as? String == "not_granted", "Remote caller read local notification setting")
        cases.append("remote_settings_and_non_UI_or_invalid_writes_are_rejected")
        let anotherInstall = UUID().uuidString.lowercased(), old = current
        current = .init(ownerId: owner, deviceId: "phone-\(anotherInstall)-\(owner)", installationId: anotherInstall)
        let stale: [String: Any] = try wait { service.adapter.hostCall(ownerId: owner, id: UUID().uuidString.lowercased(), channel: "appSettings.get", args: ["notifications"], origin: .remoteAgent, expectedBinding: old, completion: $0) }
        try require((stale["error"] as? [String: Any])?["code"] as? String == "stale_context", "Old installation selected current owner")
        let staleState: [String: Any] = try wait { service.hostState(["expectedBinding": raw], completion: $0) }
        let staleCall: [String: Any] = try wait { service.hostCall(["expectedBinding": raw, "id": UUID().uuidString.lowercased(), "channel": "appSettings.get", "args": ["notifications"]], completion: $0) }
        let staleStop: [String: Any] = try wait { service.stopHost(["expectedBinding": raw], completion: $0) }
        try require([staleState, staleCall, staleStop].allSatisfy { ($0["error"] as? [String: Any])?["code"] as? String == "stale_context" } && !service.backend.stopped, "Old-install wire selected or stopped the replacement binding")
        cases.append("all_three_wire_entries_reject_original_binding_after_installation_change")
        let newStore = try GuguIOSBackendStore(root: root.appendingPathComponent("other-install"), binding: current)
        do { _ = try GuguIOSLocalAppSettings(store: newStore).get(); throw GuguHostFailure(code: "service_test_failed", message: "Preference crossed installations") }
        catch let error as GuguHostFailure { try require(error.code == "settings_unavailable", "New installation did not remain unknown") }
        for malformed in ["invalid" as Any, ["notifications": "invalid"] as Any] {
            try newStore.transaction { $0["appSettings"] = malformed }
            do {
                _ = try GuguIOSLocalAppSettings(store: newStore).getWithMeta()
                throw GuguHostFailure(code: "service_test_failed", message: "Malformed preference was accepted")
            } catch let error as GuguHostFailure {
                try require(error.code == "invalid_args", "Malformed preference was treated as absent")
            }
        }
        current = old
        cases.append("captured_binding_and_local_settings_do_not_cross_installations")
        publicationAvailable = false
        let retirement: Result<Void, Error> = try wait { service.retireOwner(expectedBinding: binding, retirementId: retirementId, completion: $0) }
        try retirement.get()
        lock.lock(); let ordinaryAfterRetirement = sealedOrdinaryAttempts; lock.unlock()
        try require(ordinaryAfterRetirement == 0 && service.backend.stopped, "Sealed retirement borrowed ordinary credentials or left local backend running")
        publicationAvailable = true
        let afterRetirement: [String: Any] = try wait { service.hostState(["expectedBinding": raw], completion: $0) }
        try require((afterRetirement["error"] as? [String: Any])?["code"] as? String == "host_not_ready", "Retired same-binding hostState returned a configured stopped host")
        let reopened: [String: Any] = try wait { service.configure(["expectedBinding": raw], completion: $0) }
        try require(reopened["ownerId"] as? String == owner && reopened["ready"] as? Bool == false && reopened["errorCode"] as? String == "delivery_reconciling", "Explicit same-binding configuration did not reopen the native host")
        cases.append("sealed_service_retirement_requires_same_binding_reconfigure_without_ordinary_credentials")
        let stopped: [String: Any] = try wait { service.stopHost(["expectedBinding": raw], completion: $0) }
        try require(stopped.isEmpty, "Known clean local stop failed")
        lock.lock(); let ads = advertisements; lock.unlock()
        try require(!ads.isEmpty && ads.allSatisfy {
            let caps = $0["capabilities"] as? [String: Any]
            return caps?["host_runtime_capability"] as? Int == 1 && (caps?["runtimes"] as? [String])?.isEmpty == true
        }, "Partial delivery advertised a runtime or misreported the verified version")
        cases.append("unready_connection_withholds_runtimes_without_claiming_an_outdated_host")

        // A successful private join must not conceal an absent inbox adapter.
        lock.lock(); acknowledgeJoins = true; lock.unlock()
        let joined: [String: Any] = try wait { service.configure(["expectedBinding": raw], completion: $0) }
        try require(joined["ownerId"] as? String == owner, "Private-subscription scenario did not configure")
        try eventually("Private subscriptions were not acknowledged") { service.backend.queue.sync { service.backend.remoteConnected } }
        service.backend.queue.sync { service.backend.inbox = nil; service.backend.inboxHealthy = false }
        try eventually("Earlier heartbeat did not finish") { service.backend.queue.sync { !service.backend.heartbeatRunning } }
        lock.lock(); let beforeMissingInbox = advertisements.count; lock.unlock()
        service.backend.queue.sync { service.backend.heartbeat() }
        try eventually("Missing-inbox heartbeat was not published") {
            lock.lock(); defer { lock.unlock() }; return advertisements.count > beforeMissingInbox
        }
        let missingInbox = try service.backend.state(binding: binding)
        try require(missingInbox["ready"] as? Bool == false && missingInbox["errorCode"] as? String == "delivery_not_connected", "Private subscriptions bypassed absent inbox configuration")
        lock.lock(); let missingCaps = advertisements.last?["capabilities"] as? [String: Any]; lock.unlock()
        try require(missingCaps?["host_runtime_capability"] as? Int == 1 && (missingCaps?["runtimes"] as? [String])?.isEmpty == true, "Missing inbox advertised a runtime or an outdated version")
        let missingStopped: [String: Any] = try wait { service.stopHost(["expectedBinding": raw], completion: $0) }
        try require(missingStopped.isEmpty, "Missing-inbox scenario did not stop cleanly")
        cases.append("acknowledged_private_subscriptions_without_inbox_withhold_runtimes_and_readiness")

        // Sign-out, then a sign-in: the sign-in that configured the host is gone before anything can stop it.
        let signOutThenIn: (GuguIOSHostBinding) throws -> Void = { following in
            let before: [String: Any] = try wait { service.configure(["expectedBinding": raw], completion: $0) }
            try require(before["ownerId"] as? String == owner, "Host did not configure before sign-out")
            publicationAvailable = false
            try lifecycle.stopAll()
            service.abandonForLocalExit()
            try require(service.backend.stopped, "Signed-out host kept running")
            current = following; publicationAvailable = true
            let next: [String: Any] = try wait { service.configure(["expectedBinding": ["ownerId": following.ownerId, "deviceId": following.deviceId, "installationId": following.installationId]], completion: $0) }
            try require(next["ownerId"] as? String == following.ownerId && !service.backend.stopped, "Host did not start after sign-in: \((next["error"] as? [String: Any])?["code"] as? String ?? next["errorCode"] as? String ?? "no code")")
            // A stopped lifecycle refuses before it ever builds a host.
            struct Admitted: Error {}
            do { _ = try lifecycle.host(binding: following, nativeKey: UUID().uuidString, create: { _ in throw Admitted() }) }
            catch is Admitted {}
            let ended: [String: Any] = try wait { service.stopHost(["expectedBinding": ["ownerId": following.ownerId, "deviceId": following.deviceId, "installationId": following.installationId]], completion: $0) }
            try require(ended.isEmpty, "Host after sign-in could not stop")
            current = binding
        }
        try signOutThenIn(binding)
        cases.append("same_account_signs_in_again_after_local_sign_out")
        let otherOwner = UUID().uuidString.lowercased()
        try signOutThenIn(.init(ownerId: otherOwner, deviceId: "phone-\(install)-\(otherOwner)", installationId: install))
        cases.append("another_account_configures_after_local_sign_out")
        // A host already stopped (withdrawn while its sign-in still held) is dropped the same way.
        _ = try wait { service.configure(["expectedBinding": raw], completion: $0) } as [String: Any]
        _ = try wait { service.stopHost(["expectedBinding": raw], completion: $0) } as [String: Any]
        let thirdOwner = UUID().uuidString.lowercased()
        try signOutThenIn(.init(ownerId: thirdOwner, deviceId: "phone-\(install)-\(thirdOwner)", installationId: install))
        cases.append("stopped_host_is_dropped_at_local_sign_out")
        try testPoison(root: root, runtime: runtime, binding: binding)
        cases.append("unreadable_message_and_unrunnable_commands_are_answered_without_taking_the_host_down")
        var failures: [String] = []
        for mode in StopTransport.Mode.allCases {
            do {
                try testStop(mode, root: root, runtime: runtime, binding: binding)
                cases.append("stop_\(mode.rawValue)")
            } catch { failures.append("\(mode.rawValue): \(error)") }
        }
        try require(failures.isEmpty, failures.joined(separator: " | "))
        print(String(decoding: try JSONSerialization.data(withJSONObject: ["result": "pass", "kind": "actual_Pi_JSC_native_service_APFS_with_synthetic_HTTP_and_sockets", "cases": cases, "realCloudHTTPCalls": 0, "realModelCalls": 0, "iosAppRuns": 0], options: [.sortedKeys, .prettyPrinted]), as: UTF8.self))
    }
}
