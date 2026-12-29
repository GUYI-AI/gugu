import Foundation
import CryptoKit

private func require(_ value: @autoclosure () throws -> Bool, _ text: String) throws {
    if try !value() { throw GuguHostFailure(code: "scheduler_test_failed", message: text) }
}
private func awaitResult<T>(_ work: (@escaping (T) -> Void) -> Void) throws -> T {
    let wait = DispatchSemaphore(value: 0); var value: T?
    work { value = $0; wait.signal() }; try require(wait.wait(timeout: .now() + 10) == .success, "Native scheduler callback timed out"); return value!
}
private final class CalendarFixture: GuguNativeToolExecutor {
    var writes = 0, granted = true
    func validateAccess(_ control: GuguNativeToolControl) throws {
        try control.checkActive()
        guard granted else { throw GuguHostFailure(code: "not_granted", message: "Fixture calendar is not connected") }
    }
    func execute(_ request: GuguNativeToolRequest, control: GuguNativeToolControl, completion: @escaping ([String: Any]) -> Void) {
        do {
            try control.checkActive()
            if request.actionName != "calendar.events.list" { try control.beginMutation(); writes += 1; try control.finishMutation(["event_id": "synthetic-event"]) }
            completion(["ok": true, "data": ["events": [], "fixture": true]])
        } catch { completion((error as? GuguHostFailure ?? .init(code: "fixture", message: "Calendar fixture failed")).envelope) }
    }
}
private final class ModelFixture: GuguModelCompleting {
    var calls = 0, held = false, write = false, asked: [String] = []
    let started = DispatchSemaphore(value: 0)
    var heldReply: (([String: Any]) -> Void)?
    func complete(id: String, context: GuguHostContext, body: [String: Any], completion: @escaping ([String: Any]) -> Void) {
        calls += 1; asked.append((try? GuguJavaScriptRuntime.json(body)) ?? "unreadable")
        if held { heldReply = completion; started.signal(); return }
        let messages = body["messages"] as! [[String: Any]], hasTool = messages.contains { $0["role"] as? String == "tool" }
        let message: [String: Any] = write && !hasTool ? ["role": "assistant", "content": NSNull(), "tool_calls": [["id": "fixture-exact-call", "type": "function", "function": ["name": "calendar_create", "arguments": "{\"title\":\"Fixture only\",\"start\":\"2026-11-08T12:00:00+08:00\"}"]]]] : ["role": "assistant", "content": "Fixture Pi completed"]
        completion(["ok": true, "data": ["choices": [["finish_reason": write && !hasTool ? "tool_calls" : "stop", "message": message]]]])
    }
    func cancel(id: String) { heldReply = nil }
}
private final class Fixture {
    let binding: GuguIOSHostBinding, store: GuguIOSBackendStore, lifecycle: GuguIOSHostLifecycle, runtime: GuguPackagedRuntime
    let agentId = UUID().uuidString.lowercased(), sessionId = UUID().uuidString.lowercased(), calendar = CalendarFixture(), model = ModelFixture(), changed = DispatchSemaphore(value: 0)
    let working = DispatchSemaphore(value: 0), idleAfterWork = DispatchSemaphore(value: 0)
    let waiting = DispatchSemaphore(value: 0)
    private var sawWorking = false
    var actions: [String] = [], allowed = true, inboxSender: String?, inboxRules = ""
    init(_ root: URL, asset: Data) throws {
        let owner = UUID().uuidString.lowercased(), install = UUID().uuidString.lowercased()
        binding = .init(ownerId: owner, deviceId: "phone-\(install)-\(owner)", installationId: install)
        store = try .init(root: root.appendingPathComponent("backend"), binding: binding)
        runtime = .init(asset: asset, sha256: SHA256.hash(data: asset).map { String(format: "%02x", $0) }.joined(), piVersion: "1.4.0", remoteProtocol: 21, minimumClientProtocol: 18)
        let captured = binding
        lifecycle = .init(root: root.appendingPathComponent("host"), verifiedIdentity: { captured })
        _ = try store.admit("agents", id: agentId, fingerprint: "synthetic-cloud-command") {
            ["ownerId": binding.ownerId, "deviceId": binding.deviceId, "agentUserId": agentId, "sessionId": sessionId, "contextEpoch": UUID().uuidString.lowercased(), "modelId": "catalog-id", "displayName": "fixture", "status": "idle", "chatId": UUID().uuidString]
        }
    }
    var agent: [String: Any] { get throws { try store.record("agents", id: agentId)! } }
    lazy var broker = try! GuguIOSCloudBroker(configuration: .init(version: 1, supabaseUrl: "https://fixture.invalid", anonKey: "public"), credentials: { expected in
        guard self.allowed else { throw GuguHostFailure(code: "stale_context", message: "Synthetic owner retired") }
        return .init(binding: expected, accessToken: "synthetic-human", expiresAt: Date().addingTimeInterval(3600))
    }, send: { request, done in
        let body = request.httpBody.flatMap { try? JSONSerialization.jsonObject(with: $0) as? [String: Any] } ?? [:]
        var reply: Any
        switch request.url!.lastPathComponent {
        case "set_agent_runtime_state":
            guard let id = body["p_agent_user_id"] as? String, (try? self.store.record("agents", id: id)) != nil else {
                done(nil, nil, GuguHostFailure(code: "fixture", message: "Unexpected agent in runtime state")); return
            }
            let activity = body["p_activity_status"] as? String, status = body["p_agent_status"] as? String
            if activity == "running", status == "working" { self.sawWorking = true; self.working.signal() }
            if status == "needs_user",
               (body["p_recent_actions"] as? [String])?.first == "calendar_create" { self.waiting.signal() }
            if activity == "idle", status == "idle", self.sawWorking { self.idleAfterWork.signal() }
            reply = [:]
        case "active_users": reply = [["id": self.agentId, "type": "agent", "owner_user_id": self.binding.ownerId, "device_id": self.binding.deviceId]]
        case "list_member_ids": reply = ([self.agentId] + (self.inboxSender.map { [$0] } ?? [])).map { ["user_id": $0] }
        case "chat_facts": reply = [["kind": "group", "group_prompt": self.inboxRules]]
        case "send_message_idempotent": reply = [["id": body["p_message_id"]!]]
        case "capabilities": reply = ["release": "fixture", "capabilities": ["platform_models"]]
        case "model-access":
            let action = body["action"] as! String; self.actions.append(action)
            reply = action == "issue" ? ["session_id": UUID().uuidString.lowercased(), "protocol": "openai-chat-completions", "relay_url": "https://model.invalid", "token": "synthetic-short-token", "model": "wire-model", "expires_at": ISO8601DateFormatter().string(from: Date().addingTimeInterval(3600))] : ["ok": true]
        default: done(nil, nil, GuguHostFailure(code: "fixture", message: "Unexpected scheduler cloud operation")); return
        }
        done(try! JSONSerialization.data(withJSONObject: reply), HTTPURLResponse(url: request.url!, statusCode: 200, httpVersion: nil, headerFields: nil), nil)
    })
    func scheduler() throws -> GuguIOSTaskScheduler {
        try .open(store: store, lifecycle: lifecycle, runtime: runtime, broker: broker, check: {
            guard self.allowed else { throw GuguHostFailure(code: "stale_context", message: "Native fixture owner retired") }
        }, executor: { self.calendar }, changed: { self.changed.signal() }, modelTransport: { _ in self.model })
    }
    func waitStatus(_ id: String, _ expected: String) throws {
        let deadline = Date().addingTimeInterval(10)
        while Date() < deadline {
            if try store.record("inputs", id: id)?["status"] as? String == expected { return }
            _ = changed.wait(timeout: .now() + 0.1)
        }
        throw GuguHostFailure(code: "scheduler_test_failed", message: "Input did not reach \(expected): \(try store.record("inputs", id: id) ?? [:])")
    }
}
@main struct HostSchedulerTests {
    static func main() throws {
        let root = URL(fileURLWithPath: CommandLine.arguments[1]), asset = try Data(contentsOf: URL(fileURLWithPath: CommandLine.arguments[2]))
        let f = try Fixture(root.appendingPathComponent("normal"), asset: asset), scheduler = try f.scheduler()
        let established: Result<Void, Error> = try awaitResult { scheduler.establish(try! f.agent, completion: $0) }; _ = try established.get()
        try require(f.model.calls == 0 && f.actions.isEmpty, "Constructing a session started inference")
        var cases = ["real_Pi_JSC_session_construction_performs_zero_inference"]
        let id = UUID().uuidString.lowercased(), client = UUID().uuidString.lowercased()
        f.model.held = true
        let admitted: Result<Void, Error> = try awaitResult { scheduler.admit(agent: try! f.agent, text: "fixture input", id: id, clientMessageId: client, completion: $0) }; _ = try admitted.get()
        try require(f.model.started.wait(timeout: .now() + 10) == .success, "Pi did not start")
        try require(f.working.wait(timeout: .now() + 5) == .success, "Running Pi turn never reported working to the cloud")
        try require(f.idleAfterWork.wait(timeout: .now()) == .timedOut, "Cloud returned to idle while Pi was still running")
        f.model.held = false
        f.model.heldReply?(["ok": true, "data": ["choices": [["finish_reason": "stop", "message": ["role": "assistant", "content": "Fixture Pi completed"]]]]])
        try f.waitStatus(id, "done")
        try require(f.idleAfterWork.wait(timeout: .now() + 5) == .success, "Completed Pi turn never reported idle to the cloud")
        cases.append("running_turn_publishes_working_then_idle_to_cloud")
        let journal = try f.lifecycle.journal(binding: f.binding), job = try journal.job(id)
        try require(job["clientMessageId"] as? String == client && (job["events"] as? [[String: Any]])?.isEmpty == false, "Original client ID or actual Pi events missing")
        let timeline: [String: Any] = try awaitResult { scheduler.timeline(agent: try! f.agent, method: "snapshot", input: ["trim": false], completion: $0) }
        let timelineJSON = String(decoding: try JSONSerialization.data(withJSONObject: timeline), as: UTF8.self)
        try require(timeline["ok"] as? Bool == true && timelineJSON.contains(client) && timelineJSON.contains("Fixture Pi completed"), "Real native timeline lacks original client ID or Pi answer")
        cases.append("durable_input_runs_real_Pi_and_shared_timeline_preserves_client_ID")
        let replay: Result<Void, Error> = try awaitResult { scheduler.admit(agent: try! f.agent, text: "fixture input", id: id, clientMessageId: client, completion: $0) }; _ = try replay.get()
        try require(f.model.calls == 1, "Duplicate accepted input executed again")
        let changed: Result<Void, Error> = try awaitResult { scheduler.admit(agent: try! f.agent, text: "changed", id: id, clientMessageId: client, completion: $0) }
        guard case .failure(let error as GuguHostFailure) = changed, error.code == "duplicate_conflict" else { throw GuguHostFailure(code: "scheduler_test_failed", message: "Changed duplicate input was accepted") }
        cases.append("same_input_ID_replays_custody_and_changed_body_rejects")
        let second = UUID().uuidString.lowercased()
        let next: Result<Void, Error> = try awaitResult { scheduler.admit(agent: try! f.agent, text: "explicit next input", id: second, completion: $0) }; _ = try next.get(); try f.waitStatus(second, "done")
        try require(f.model.calls == 2 && (try journal.job(second)["messages"] as? [[String: Any]])?.count ?? 0 >= 4, "Explicit next turn did not continue actual saved Pi transcript")
        cases.append("next_explicit_input_continues_durable_Pi_transcript")
        let source = UUID().uuidString.lowercased(), chat = UUID().uuidString.lowercased(), sender = UUID().uuidString.lowercased()
        let rulesText = "Original inbox privacy rule"
        f.inboxSender = sender; f.inboxRules = rulesText
        var sourceRow: [String: Any] = ["id": source, "chat_id": chat, "chat_kind": "group", "chat_name": "Original group", "seq": 42, "content": "Synthetic inbox input", "content_type": "text", "sender_user_id": sender, "sender_type": "human", "sender_display_name": "Original sender", "to_user_ids": [f.agentId], "created_at": "2026-11-08T00:00:00Z", "client_message_id": NSNull(), "named_identities": [:], "file_item_id": NSNull(), "file_blob_id": NSNull()]
        let projectionRuntime = try GuguJavaScriptRuntime(asset: asset, expectedSHA256: f.runtime.sha256, request: { _, done in done(["ok": false, "code": "unexpected", "message": "Projection has no tools"]) }, cancel: { _ in }, event: { _ in })
        func project(_ row: [String: Any]) throws -> GuguIOSInboxDelivery {
            let result: [String: Any] = try awaitResult { done in
                try! projectionRuntime.readDelivery(["agentUserId": f.agentId, "ownerId": f.binding.ownerId, "row": row], completion: done)
            }
            return try GuguIOSInboxDelivery(row: row, projection: result)
        }
        let delivery = try project(sourceRow)
        let inboxJob = try f.store.inboxJobID(agentId: f.agentId, sourceMessageId: source)
        var allPartsBeforeReceipt = false
        let inbox: Result<Void, Error> = try awaitResult { done in scheduler.admit(agent: try! f.agent, text: delivery.prompt, id: inboxJob, delivery: delivery) { result in
            let disk = try! GuguIOSBackendStore(root: root.appendingPathComponent("normal/backend"), binding: f.binding)
            let input = try! disk.record("inputs", id: inboxJob)!, savedAgent = try! disk.record("agents", id: f.agentId)!
            allPartsBeforeReceipt = input["status"] as? String == "queued" && (input["route"] as? [String: Any])?["sourceMessageId"] as? String == source
                && (input["usedChatIds"] as? [String]) == [chat] && (savedAgent["usedChatIds"] as? [String]) == [chat]
                && f.model.calls == 2
            done(result)
        } }; _ = try inbox.get(); try f.waitStatus(inboxJob, "done")
        try require(allPartsBeforeReceipt && f.model.calls == 3, "Inbox receipt preceded durable input/route/source or ran another source identity")
        cases.append("shared_inbox_projection_atomically_admits_recipient_execution_with_original_source_and_route_before_receipt")
        sourceRow["sender_display_name"] = "Renamed sender"; sourceRow["chat_name"] = "Renamed group"
        let renamed = try project(sourceRow)
        try require(renamed.prompt != delivery.prompt, "Duplicate-projection negative control did not change rendered facts")
        let duplicateInbox: Result<Void, Error> = try awaitResult { scheduler.admit(agent: try! f.agent, text: renamed.prompt, id: inboxJob, delivery: renamed, completion: $0) }; _ = try duplicateInbox.get()
        try require(f.model.calls == 3 && (try f.store.record("inputs", id: inboxJob))?["prompt"] as? String == delivery.prompt, "Same original inbox ID replayed Pi or rewrote its original projection")
        cases.append("same_source_ID_after_rename_retains_original_input_without_execution")
        var stale = try f.agent; stale["sessionId"] = UUID().uuidString.lowercased()
        let staleInbox: Result<Void, Error> = try awaitResult { scheduler.admit(agent: stale, text: renamed.prompt, id: inboxJob, delivery: renamed, completion: $0) }
        guard case .failure(let staleError as GuguHostFailure) = staleInbox, staleError.code == "stale_context" else { throw GuguHostFailure(code: "scheduler_test_failed", message: "Stale inbox target reused native source custody") }
        try require(f.model.calls == 3, "Stale inbox admission dispatched a model")
        cases.append("changed_native_session_rejects_inbox_custody_without_model_dispatch")
        try f.store.update("inputs", id: id) { $0["status"] = "interrupted" }
        let completedRetry: Result<String, Error> = try awaitResult { scheduler.retry(agent: try! f.agent, jobId: id, completion: $0) }
        guard case .failure(let completedError as GuguHostFailure) = completedRetry, completedError.code == "invalid_args" else {
            throw GuguHostFailure(code: "scheduler_test_failed", message: "Completed native execution was replayed from interrupted backend settlement")
        }
        try require(f.model.calls == 3, "Completed native journal was executed again")
        cases.append("completed_native_execution_cannot_retry_from_interrupted_backend_settlement")
        // A backlog (a phone that was away, or whose inbox was stuck) is one turn per chat, not one per message.
        func admitRow(_ seq: Int, in room: String, whisper: Bool = false, serverNotice: Bool = false) throws -> (job: String, source: String) {
            var row = sourceRow; let source = UUID().uuidString.lowercased()
            row["id"] = source; row["chat_id"] = room; row["seq"] = seq; row["content"] = "backlog message \(seq)"; row["is_whisper"] = whisper
            if serverNotice { row["is_whisper"] = true; row["sender_user_id"] = NSNull(); row["sender_type"] = NSNull(); row["content_type"] = "system" }
            let delivery = try project(row), job = try f.store.inboxJobID(agentId: f.agentId, sourceMessageId: source)
            let admitted: Result<Void, Error> = try awaitResult { scheduler.admit(agent: try! f.agent, text: delivery.prompt, id: job, delivery: delivery, completion: $0) }; _ = try admitted.get()
            return (job, source)
        }
        let otherChat = UUID().uuidString.lowercased()
        scheduler.holdTurns()
        let first = try admitRow(50, in: chat), secondRow = try admitRow(51, in: chat), private_ = try admitRow(52, in: chat, whisper: true)
        let elsewhere = try admitRow(53, in: otherChat), notice = try admitRow(54, in: chat, serverNotice: true), newest = try admitRow(55, in: chat)
        _ = scheduler.healthFailure()
        try require(f.model.calls == 3, "A turn started before the scan released its admissions")
        scheduler.releaseTurns()
        try f.waitStatus(newest.job, "done"); try f.waitStatus(private_.job, "done"); try f.waitStatus(elsewhere.job, "done"); try f.waitStatus(notice.job, "done")
        let head = try f.store.record("inputs", id: newest.job)!, merged = head["prompt"] as? String ?? ""
        try require(f.model.calls == 7 && !merged.contains(notice.source) && merged.hasPrefix("<gugu_deliveries count=\"3\"") && [first, secondRow, newest].allSatisfy { merged.contains($0.source) }
            && !merged.contains(private_.source) && !merged.contains(elsewhere.source) && (head["route"] as? [String: Any])?["sourceMessageId"] as? String == newest.source,
            "Waiting deliveries of one chat were not one turn answering the newest, apart from whispers and other chats: \(f.model.calls) \(merged.prefix(200))")
        try require(try [first, secondRow].allSatisfy { try f.store.record("inputs", id: $0.job)?["status"] as? String == "merged" }, "Merged deliveries stayed queued")
        cases.append("waiting_deliveries_of_one_chat_run_as_one_turn_apart_from_whispers_and_other_chats")
        // A stop asked before this work was taken on does not stop it.
        f.model.held = true
        let later = UUID().uuidString.lowercased()
        let laterAdmitted: Result<Void, Error> = try awaitResult { scheduler.admit(agent: try! f.agent, text: "work asked after the stop", id: later, completion: $0) }; _ = try laterAdmitted.get()
        try require(f.model.started.wait(timeout: .now() + 10) == .success, "Pi did not start")
        let early: Result<Bool, Error> = try awaitResult { scheduler.cancel(sessionId: f.sessionId, requestId: UUID().uuidString.lowercased(), admittedBefore: GuguServerClock.shared.now().timeIntervalSince1970 - 600, completion: $0) }
        try require(try !early.get() && (try f.store.record("inputs", id: later))?["status"] as? String == "running", "A stale stop cancelled newer work")
        let current: Result<Bool, Error> = try awaitResult { scheduler.cancel(sessionId: f.sessionId, requestId: UUID().uuidString.lowercased(), admittedBefore: GuguServerClock.shared.now().timeIntervalSince1970 + 1, completion: $0) }
        try require(try current.get(), "A current stop was ignored")
        try f.waitStatus(later, "cancelled")
        f.model.held = false
        cases.append("a_stop_command_stops_only_work_taken_on_before_it_was_asked")
        let stop: Result<Void, Error> = try awaitResult { scheduler.stop(completion: $0) }; _ = try stop.get()

        let interrupted = try Fixture(root.appendingPathComponent("interrupted"), asset: asset)
        let original = UUID().uuidString.lowercased(), originalClient = UUID().uuidString.lowercased()
        let originalRoute: [String: Any] = ["kind": "chat", "chatId": UUID().uuidString.lowercased(), "sourceMessageId": UUID().uuidString.lowercased(), "whisper": true]
        let epoch = try interrupted.agent["contextEpoch"]!
        _ = try interrupted.store.admit("inputs", id: original, fingerprint: "previous-process-admission") {
            ["id": original, "agentId": interrupted.agentId, "sessionId": interrupted.sessionId, "contextEpoch": epoch,
             "prompt": "Check the existing result before retry", "clientMessageId": originalClient, "status": "starting", "sequence": 1,
             "route": originalRoute, "usedChatIds": [originalRoute["chatId"]!]]
        }
        try interrupted.store.update("agents", id: interrupted.agentId) { $0["status"] = "working" }
        interrupted.model.held = true
        let recoveredScheduler = try interrupted.scheduler()
        try require(try interrupted.agent["status"] as? String == "idle", "Cold launch retained the interrupted agent's busy state")
        let recovered: [String: Any] = try awaitResult { recoveredScheduler.timeline(agent: try! interrupted.agent, method: "snapshot", input: ["trim": false], completion: $0) }
        let recoveredJSON = String(decoding: try JSONSerialization.data(withJSONObject: recovered), as: UTF8.self)
        try require(recovered["ok"] as? Bool == true && recoveredJSON.contains("phoneInterruption") && recoveredJSON.contains(originalClient) && interrupted.model.calls == 0,
                    "Reading recovered custody lost interruption or automatically dispatched work")
        let retried: Result<String, Error> = try awaitResult { recoveredScheduler.retry(agent: try! interrupted.agent, jobId: original, completion: $0) }
        let child = try retried.get()
        try require(interrupted.model.started.wait(timeout: .now() + 10) == .success, "Explicit retry did not start actual Pi")
        let duplicateRetry: Result<String, Error> = try awaitResult { recoveredScheduler.retry(agent: try! interrupted.agent, jobId: original, completion: $0) }
        try require(try duplicateRetry.get() == child && interrupted.model.calls == 1, "Duplicate retry started a second attempt")
        let originalRecord = try interrupted.store.record("inputs", id: original)!, childRecord = try interrupted.store.record("inputs", id: child)!
        try require(originalRecord["status"] as? String == "interrupted" && childRecord["retryOf"] as? String == original && childRecord["clientMessageId"] as? String == child,
                    "Retry overwrote the original interrupted attempt")
        guard let childRoute = childRecord["route"] as? [String: Any] else { throw GuguHostFailure(code: "scheduler_test_failed", message: "Retry route is missing") }
        try require(try GuguHostJournal.digest(childRoute) == GuguHostJournal.digest(originalRoute), "Retry lost original destination or privacy")
        let afterRetry: [String: Any] = try awaitResult { recoveredScheduler.timeline(agent: try! interrupted.agent, method: "snapshot", input: ["trim": false], completion: $0) }
        try require(String(decoding: try JSONSerialization.data(withJSONObject: afterRetry), as: UTF8.self).contains("\"retryable\":false"), "Accepted retry did not retire the original action")
        interrupted.allowed = false
        let revokedRetry: Result<String, Error> = try awaitResult { recoveredScheduler.retry(agent: try! interrupted.agent, jobId: original, completion: $0) }
        guard case .failure = revokedRetry else { throw GuguHostFailure(code: "scheduler_test_failed", message: "Retired owner retried a task") }
        interrupted.allowed = true
        let recoveredStop: Result<Void, Error> = try awaitResult { recoveredScheduler.stop(completion: $0) }; _ = try recoveredStop.get()
        cases.append("recovered_admission_has_zero_inference_until_explicit_idempotent_retry_preserving_destination_and_original_ledger")

        let nativeInterrupted = try Fixture(root.appendingPathComponent("native-interrupted"), asset: asset)
        let interruptedId = UUID().uuidString.lowercased(), interruptedClient = UUID().uuidString.lowercased()
        let historical = GuguHostContext(ownerId: nativeInterrupted.binding.ownerId, installationId: nativeInterrupted.binding.installationId,
            agentUserId: nativeInterrupted.agentId, sessionId: nativeInterrupted.sessionId, jobId: interruptedId,
            contextEpoch: try nativeInterrupted.agent["contextEpoch"] as! String, runtimeInstanceId: UUID().uuidString.lowercased())
        let nativeJournal = try nativeInterrupted.lifecycle.journal(binding: nativeInterrupted.binding)
        let firstUser: [String: Any] = ["role": "user", "content": [["type": "text", "text": "Original interrupted input"]], "timestamp": 1]
        _ = try nativeJournal.admit(historical, prompt: "Original interrupted input", modelId: "catalog-id", clientMessageId: interruptedClient)
        try nativeJournal.record(historical, event: ["type": "message_end", "message": firstUser], messages: [firstUser])
        try nativeJournal.finish(historical, result: ["status": "interrupted", "messages": [firstUser]])
        _ = try nativeInterrupted.store.admit("inputs", id: interruptedId, fingerprint: "previous-native-process") {
            ["id": interruptedId, "agentId": nativeInterrupted.agentId, "sessionId": nativeInterrupted.sessionId,
             "contextEpoch": historical.contextEpoch, "prompt": "Original interrupted input", "clientMessageId": interruptedClient, "status": "running", "sequence": 1]
        }
        let nativeRecovered = try nativeInterrupted.scheduler()
        let nativeBefore: [String: Any] = try awaitResult { nativeRecovered.timeline(agent: try! nativeInterrupted.agent, method: "snapshot", input: ["trim": false], completion: $0) }
        try require(nativeInterrupted.model.calls == 0 && String(decoding: try JSONSerialization.data(withJSONObject: nativeBefore), as: UTF8.self).contains("phoneInterruption"), "Reading the interrupted native journal dispatched inference or lost its state")
        let nativeRetry: Result<String, Error> = try awaitResult { nativeRecovered.retry(agent: try! nativeInterrupted.agent, jobId: interruptedId, completion: $0) }
        let nativeChild = try nativeRetry.get(); try nativeInterrupted.waitStatus(nativeChild, "done")
        let afterNative = try nativeJournal.job(interruptedId), nextNative = try nativeJournal.job(nativeChild)
        try require(afterNative["status"] as? String == "interrupted" && (afterNative["events"] as? [[String: Any]])?.count == 1,
                    "Retry rewrote the original native ledger")
        try require(nativeInterrupted.model.calls == 1 && (nextNative["messages"] as? [[String: Any]])?.count ?? 0 >= 3,
                    "Explicit native retry lost transcript history or executed more than once")
        let replayNative: Result<String, Error> = try awaitResult { nativeRecovered.retry(agent: try! nativeInterrupted.agent, jobId: interruptedId, completion: $0) }
        try require(try replayNative.get() == nativeChild && nativeInterrupted.model.calls == 1, "Replayed receipt reran completed retry")
        let nativeRecoveredStop: Result<Void, Error> = try awaitResult { nativeRecovered.stop(completion: $0) }; _ = try nativeRecoveredStop.get()
        cases.append("actual_interrupted_native_journal_retries_once_with_saved_Pi_history_and_preserves_original_record")

        let write = try Fixture(root.appendingPathComponent("write"), asset: asset); write.model.write = true
        let writeScheduler = try write.scheduler(), writeId = UUID().uuidString.lowercased()
        let writeAccepted: Result<Void, Error> = try awaitResult { writeScheduler.admit(agent: try! write.agent, text: "write fixture", id: writeId, completion: $0) }; _ = try writeAccepted.get(); try write.waitStatus(writeId, "needs_user")
        let pending: [String: Any] = try awaitResult { writeScheduler.timeline(agent: try! write.agent, method: "snapshot", input: ["trim": false], completion: $0) }
        let pendingJSON = String(decoding: try JSONSerialization.data(withJSONObject: pending), as: UTF8.self)
        let calls = try write.lifecycle.journal(binding: write.binding).calls(jobId: writeId), request = calls.first!["requestId"] as! String
        try require(request.count == 64 && pendingJSON.contains(request) && write.calendar.writes == 0, "Exact native approval was absent or write ran before approval")
        try require(pendingJSON.contains("Fixture only") && pendingJSON.contains("2026-11-08T12:00:00+08:00") && !pendingJSON.contains("start_ms"), "The card did not ask about the event as the agent wrote it")
        let declined: Result<[String: Any], Error> = try awaitResult { writeScheduler.respond(agent: try! write.agent, requestId: request, option: "cancel", completion: $0) }; _ = try declined.get(); try write.waitStatus(writeId, "done")
        try require(write.calendar.writes == 0, "Declining exact native approval wrote a calendar event")
        cases.append("real_Pi_pending_approval_uses_original_digest_and_decline_writes_zero")
        let settled: [String: Any] = try awaitResult { writeScheduler.timeline(agent: try! write.agent, method: "snapshot", input: ["trim": false], completion: $0) }
        let settledJSON = String(decoding: try JSONSerialization.data(withJSONObject: settled), as: UTF8.self)
        try require(settled["ok"] as? Bool == true && settledJSON.contains("resolved") && settledJSON.contains(request) && settledJSON.contains("reject_once"), "Persisted permission resolution disappeared from shared timeline")
        let repeated: Result<[String: Any], Error> = try awaitResult { writeScheduler.respond(agent: try! write.agent, requestId: request, option: "approve", completion: $0) }
        try require(try repeated.get()["accepted"] as? Bool == false && write.calendar.writes == 0, "Resolved rejection was converted into approval")
        cases.append("shared_timeline_retains_resolved_rejection_and_repeated_response_cannot_write")
        let stoppedWrite: Result<Void, Error> = try awaitResult { writeScheduler.stop(completion: $0) }; _ = try stoppedWrite.get()

        // The App was updated while a call waited, saved without a question: opening again ends it, and the session still reads.
        let updated = try Fixture(root.appendingPathComponent("updated"), asset: asset), waitingId = UUID().uuidString.lowercased()
        let before = GuguHostContext(ownerId: updated.binding.ownerId, installationId: updated.binding.installationId,
            agentUserId: updated.agentId, sessionId: updated.sessionId, jobId: waitingId,
            contextEpoch: try updated.agent["contextEpoch"] as! String, runtimeInstanceId: UUID().uuidString.lowercased())
        let earlier = try GuguHostJournal(root: root.appendingPathComponent("updated/host"), ownerId: updated.binding.ownerId, installationId: updated.binding.installationId)
        let asking: [String: Any] = ["role": "user", "content": [["type": "text", "text": "Asked before the update"]], "timestamp": 1]
        _ = try earlier.admit(before, prompt: "Asked before the update", modelId: "catalog-id", clientMessageId: UUID().uuidString.lowercased())
        try earlier.record(before, event: ["type": "message_end", "message": asking], messages: [asking])
        _ = try earlier.admitTool(before, toolCallId: "waiting", action: "calendar.events.create", arguments: ["title": "fixture"], deadlineAtMs: Int64(Date().timeIntervalSince1970 * 1000) + 60000)
        try require(try earlier.calls(jobId: waitingId).first?["status"] as? String == "needs_confirmation", "The saved call was not waiting")
        _ = try updated.store.admit("inputs", id: waitingId, fingerprint: "before-the-update") {
            ["id": waitingId, "agentId": updated.agentId, "sessionId": updated.sessionId, "contextEpoch": before.contextEpoch,
             "prompt": "Asked before the update", "status": "running", "sequence": 1]
        }
        let updatedScheduler = try updated.scheduler()
        let reread: [String: Any] = try awaitResult { updatedScheduler.timeline(agent: try! updated.agent, method: "snapshot", input: ["trim": false], completion: $0) }
        let rereadJSON = String(decoding: try JSONSerialization.data(withJSONObject: reread), as: UTF8.self)
        try require(reread["ok"] as? Bool == true && rereadJSON.contains("Asked before the update"), "A call saved without a question made the session unreadable: \(rereadJSON)")
        try require(try updated.lifecycle.journal(binding: updated.binding).calls(jobId: waitingId).first?["status"] as? String == "interrupted", "The saved call still waits for an answer")
        let stoppedUpdated: Result<Void, Error> = try awaitResult { updatedScheduler.stop(completion: $0) }; _ = try stoppedUpdated.get()
        cases.append("call_saved_without_a_question_ends_on_reopen_and_the_session_reads")

        let approved = try Fixture(root.appendingPathComponent("approved"), asset: asset); approved.model.write = true
        let approvedScheduler = try approved.scheduler(), approvedId = UUID().uuidString.lowercased()
        let approvedInput: Result<Void, Error> = try awaitResult { approvedScheduler.admit(agent: try! approved.agent, text: "approve one exact fixture", id: approvedId, completion: $0) }; _ = try approvedInput.get(); try approved.waitStatus(approvedId, "needs_user")
        try require(approved.working.wait(timeout: .now() + 5) == .success, "Missing working edge before tool")
        try require(approved.waiting.wait(timeout: .now() + 5) == .success, "Approval did not report the pending tool")
        let approvedRequest = try approved.lifecycle.journal(binding: approved.binding).calls(jobId: approvedId).first!["requestId"] as! String
        let approvedResponse: Result<[String: Any], Error> = try awaitResult { approvedScheduler.respond(agent: try! approved.agent, requestId: approvedRequest, option: "approve", completion: $0) }; _ = try approvedResponse.get(); try approved.waitStatus(approvedId, "done")
        try require(approved.working.wait(timeout: .now() + 5) == .success, "Approval did not restore working")
        try require(approved.idleAfterWork.wait(timeout: .now() + 5) == .success, "Approved turn stayed busy")
        cases.append("approval_reports_tool_needs_user_resumed_working_then_idle")
        let duplicateApproval: Result<[String: Any], Error> = try awaitResult { approvedScheduler.respond(agent: try! approved.agent, requestId: approvedRequest, option: "approve", completion: $0) }
        try require(try duplicateApproval.get()["accepted"] as? Bool == false && approved.calendar.writes == 1, "Exact approval did not write once")
        let approvedStop: Result<Void, Error> = try awaitResult { approvedScheduler.stop(completion: $0) }; _ = try approvedStop.get()
        cases.append("exact_native_approval_runs_one_calendar_fixture_write_and_cannot_replay")

        let stopping = try Fixture(root.appendingPathComponent("stopping"), asset: asset)
        stopping.model.held = true
        let hostToStop = try stopping.scheduler(), stopJob = UUID().uuidString.lowercased()
        let stopInput: Result<Void, Error> = try awaitResult { hostToStop.admit(agent: try! stopping.agent, text: "stop host", id: stopJob, completion: $0) }
        try stopInput.get()
        try require(stopping.model.started.wait(timeout: .now() + 5) == .success, "Stop fixture did not enter inference")
        try require(stopping.working.wait(timeout: .now() + 5) == .success, "Stop fixture never reported working")
        let stopRunning: Result<Void, Error> = try awaitResult { hostToStop.stop(completion: $0) }
        try stopRunning.get()
        try require(stopping.idleAfterWork.wait(timeout: .now()) == .success, "Host stop returned before publishing idle")
        try require(try stopping.agent["status"] as? String == "idle", "Host stop left the durable agent busy")
        try require(try stopping.store.record("inputs", id: stopJob)?["status"] as? String == "cancelled", "Host stop left the input active")
        cases.append("stop_host_cancels_then_publishes_idle_before_returning")

        let held = try Fixture(root.appendingPathComponent("held"), asset: asset); held.model.held = true
        let heldScheduler = try held.scheduler(), heldId = UUID().uuidString.lowercased()
        let heldAccepted: Result<Void, Error> = try awaitResult { heldScheduler.admit(agent: try! held.agent, text: "held fixture", id: heldId, completion: $0) }; _ = try heldAccepted.get()
        try require(held.model.started.wait(timeout: .now() + 10) == .success, "Real Pi did not reach held fixture transport")
        try require(try held.scheduler() === heldScheduler, "Second same-root facade replaced a live scheduler")
        try require(try held.store.record("inputs", id: heldId)?["status"] as? String == "running", "Second facade recovered a live input as interrupted")
        func queueOwn(_ text: String) throws -> String {
            let id = UUID().uuidString.lowercased()
            let result: Result<Void, Error> = try awaitResult { heldScheduler.admit(agent: try! held.agent, text: text, id: id, completion: $0) }
            try result.get(); return id
        }
        let waiting = try queueOwn("wait for explicit release")
        let routed = try held.store.inboxJobID(agentId: held.agentId, sourceMessageId: delivery.sourceMessageId)
        let inbound: Result<Void, Error> = try awaitResult { heldScheduler.admit(agent: try! held.agent, text: delivery.prompt, id: routed, delivery: delivery, completion: $0) }; try inbound.get()
        // What the person sends to a busy phone waits above the composer; what an idle phone takes at once never does.
        let composerItems = (try heldScheduler.lifeView(agent: try held.agent)["pending"] as? [String: Any])?["items"] as? [[String: Any]] ?? []
        try require(composerItems.first { $0["messageId"] as? String == waiting }?["waits"] as? Bool == true, "Input sent to a busy phone does not wait above the composer")
        try require(composerItems.first { $0["messageId"] as? String == routed }?["waits"] as? Bool != true, "A routed delivery joined the composer queue")
        try require(try held.store.record("inputs", id: heldId)?["waits"] as? Bool != true, "Input an idle phone took was queued")
        cases.append("input_sent_to_a_busy_phone_waits_above_composer")
        let cancelId = UUID().uuidString.lowercased()
        let cancel: Result<Bool, Error> = try awaitResult { heldScheduler.cancel(sessionId: held.sessionId, requestId: cancelId, completion: $0) }; _ = try cancel.get(); try held.waitStatus(heldId, "cancelled")
        try require(held.idleAfterWork.wait(timeout: .now() + 5) == .success, "Stopped turn stayed busy")
        let stoppedRow = try held.store.record("inputs", id: waiting)
        try require(stoppedRow?["held"] as? Bool == true && stoppedRow?["status"] as? String == "queued", "Stop did not retain the owner's waiting input")
        try require(try held.store.record("inputs", id: routed)?["status"] as? String == "cancelled", "Stop offered a routed delivery as the owner's held input")
        let newHeldId = UUID().uuidString.lowercased()
        let newHeldInput: Result<Void, Error> = try awaitResult { heldScheduler.admit(agent: try! held.agent, text: "new held turn", id: newHeldId, completion: $0) }; _ = try newHeldInput.get()
        try require(held.model.started.wait(timeout: .now() + 10) == .success, "New held turn did not start")
        let repeatedCancel: Result<Bool, Error> = try awaitResult { heldScheduler.cancel(sessionId: held.sessionId, requestId: cancelId, completion: $0) }; _ = try repeatedCancel.get()
        try require(try held.store.record("inputs", id: newHeldId)?["status"] as? String == "running", "Original cancellation replay cancelled a newer turn")
        cases.append("original_cancel_receipt_does_not_cancel_a_newer_turn_in_same_session")
        // An insert interrupts the active turn without reapplying the person's Stop to the other queued row.
        let sibling = try queueOwn("still drains after the insert")
        held.model.held = false
        let sendNow: Result<Void, Error> = try awaitResult { heldScheduler.changeQueue(agent: try! held.agent, action: ["kind": "send-now", "id": waiting], requestId: UUID().uuidString.lowercased(), completion: $0) }; try sendNow.get()
        try held.waitStatus(newHeldId, "cancelled"); try held.waitStatus(waiting, "done"); try held.waitStatus(sibling, "done")
        cases.append("person_stop_holds_own_input_but_send_now_interrupt_drains_sibling")
        let heldStop: Result<Void, Error> = try awaitResult { heldScheduler.stop(completion: $0) }; _ = try heldStop.get()
        try require(try held.lifecycle.journal(binding: held.binding).job(heldId)["status"] as? String == "cancelled", "Stop did not persist native cancellation")
        cases.append("same_root_facade_reuses_live_custody_and_stop_cancels_real_Pi")

        // The queue above the composer is changed by the identity the person's message has there, not the input's own id.
        let edited = try Fixture(root.appendingPathComponent("edited"), asset: asset); edited.model.held = true
        let editScheduler = try edited.scheduler()
        func queued(_ text: String) throws -> (input: String, message: String) {
            let input = UUID().uuidString.lowercased(), message = UUID().uuidString.lowercased()
            let accepted: Result<Void, Error> = try awaitResult { editScheduler.admit(agent: try! edited.agent, text: text, id: input, clientMessageId: message, completion: $0) }
            try accepted.get(); return (input, message)
        }
        func change(_ action: [String: Any]) throws {
            let changed: Result<Void, Error> = try awaitResult { editScheduler.changeQueue(agent: try! edited.agent, action: action, requestId: UUID().uuidString.lowercased(), completion: $0) }
            try changed.get()
        }
        func endHeldTurn() {
            edited.model.held = false
            edited.model.heldReply?(["ok": true, "data": ["choices": [["finish_reason": "stop", "message": ["role": "assistant", "content": "Fixture Pi completed"]]]]])
        }
        func firstAsked(_ words: String) -> Int? { edited.model.asked.firstIndex { $0.contains(words) } }
        let running = try queued("running turn")
        try require(edited.model.started.wait(timeout: .now() + 10) == .success, "Edit fixture turn did not start")
        let beingEdited = try queued("unsaved-original-words"), other = try queued("goes-meanwhile")
        try change(["kind": "edit", "id": beingEdited.message, "text": "unsaved-original-words", "queueEdit": ["draftText": "half typed", "originalDraftText": ""]])
        endHeldTurn()
        try edited.waitStatus(running.input, "done"); try edited.waitStatus(other.input, "done")
        try require(try edited.store.record("inputs", id: beingEdited.input)?["status"] as? String == "queued" && firstAsked("unsaved-original-words") == nil, "A message being edited was sent with its old words")
        try change(["kind": "edit", "id": beingEdited.message, "text": "saved-new-words"])
        try edited.waitStatus(beingEdited.input, "done")
        try require(firstAsked("saved-new-words") != nil && firstAsked("unsaved-original-words") == nil, "The saved words were not what went")
        cases.append("message_being_edited_waits_and_goes_with_its_saved_words")
        edited.model.held = true
        let holding = try queued("second running turn")
        try require(edited.model.started.wait(timeout: .now() + 10) == .success, "Reorder fixture turn did not start")
        let deleted = try queued("deleted-before-it-went"), ahead = try queued("queued-first"), behind = try queued("queued-second")
        try change(["kind": "delete", "id": deleted.message])
        try change(["kind": "reorder", "ids": [behind.message, ahead.message]])
        endHeldTurn()
        try edited.waitStatus(holding.input, "done"); try edited.waitStatus(ahead.input, "done"); try edited.waitStatus(behind.input, "done")
        try require(try edited.store.record("inputs", id: deleted.input)?["status"] as? String == "cancelled" && firstAsked("deleted-before-it-went") == nil, "A deleted message was sent")
        guard let sentSecond = firstAsked("queued-second"), let sentFirst = firstAsked("queued-first"), sentSecond < sentFirst else { throw GuguHostFailure(code: "scheduler_test_failed", message: "Reordered messages did not go in their new order") }
        let editStop: Result<Void, Error> = try awaitResult { editScheduler.stop(completion: $0) }; try editStop.get()
        cases.append("queue_delete_and_reorder_by_message_id")

        // Disconnecting the calendar (or reconnecting it, or iOS taking it away) ends what the agent may still read, not the session.
        for observed in [true, false] {
            let lost = try Fixture(root.appendingPathComponent("calendar-lost-\(observed)"), asset: asset); lost.model.write = true
            var scheduler = try lost.scheduler()
            func say(_ text: String, as agent: [String: Any]? = nil) throws -> String {
                let id = UUID().uuidString.lowercased()
                let accepted: Result<Void, Error> = try awaitResult { scheduler.admit(agent: try! agent ?? lost.agent, text: text, id: id, clientMessageId: id, completion: $0) }
                try accepted.get(); return id
            }
            func shown() throws -> String {
                let timeline: [String: Any] = try awaitResult { scheduler.timeline(agent: try! lost.agent, method: "snapshot", input: ["trim": false], completion: $0) }
                try require(timeline["ok"] as? Bool == true, "The owner could not read their own session: \(timeline)")
                return try GuguJavaScriptRuntime.json(timeline)
            }
            let booked = try say("book the private dinner"); try lost.waitStatus(booked, "needs_user")
            let request = try lost.lifecycle.journal(binding: lost.binding).calls(jobId: booked).first!["requestId"] as! String
            let approve: Result<[String: Any], Error> = try awaitResult { scheduler.respond(agent: try! lost.agent, requestId: request, option: "approve", completion: $0) }; _ = try approve.get()
            try lost.waitStatus(booked, "done")
            let before = try lost.agent, asked = lost.model.asked.count
            lost.model.write = false
            if observed { try lost.lifecycle.revokeCalendarAccess(binding: lost.binding) } else { lost.calendar.granted = false }
            let afterLoss = try shown()
            try require(afterLoss.contains("book the private dinner") && afterLoss.contains("calendarAccessChanged"), "The owner lost their own record, or was not told")
            try scheduler.available(agent: before)
            lost.calendar.granted = true
            // Two sends that both started before the context was renewed.
            scheduler.holdTurns()
            let first = try say("first word after", as: before), second = try say("second word after", as: before)
            scheduler.releaseTurns()
            try lost.waitStatus(first, "done"); try lost.waitStatus(second, "done")
            let late = try say("third word after", as: before); try lost.waitStatus(late, "done")
            let sent = Array(lost.model.asked.dropFirst(asked))
            try require(sent.count == 3 && sent.allSatisfy { body in !["private dinner", "synthetic-event", "Fixture only", "fixture-exact-call"].contains { body.contains($0) } }, "What was said before the calendar was lost reached the model")
            try require(sent[2].contains("first word after") && sent[2].contains("second word after"), "The new context does not continue itself")
            let again: Result<Void, Error> = try awaitResult { scheduler.admit(agent: before, text: "first word after", id: first, clientMessageId: first, completion: $0) }; try again.get()
            try require(lost.model.asked.count == asked + 3, "A repeated send ran again")
            let whole = try shown()
            try require(["book the private dinner", "calendarAccessChanged", "first word after", "third word after"].allSatisfy(whole.contains), "The session lost a part of itself")
            let stopped: Result<Void, Error> = try awaitResult { scheduler.stop(completion: $0) }; try stopped.get()
            try lost.lifecycle.activate(binding: lost.binding); scheduler = try lost.scheduler()
            let restarted = try say("after a restart"); try lost.waitStatus(restarted, "done")
            try require(lost.model.asked.last!.contains("third word after") && !lost.model.asked.last!.contains("private dinner"), "A restart renewed the context again or revived the ended one")
            let closed: Result<Void, Error> = try awaitResult { scheduler.stop(completion: $0) }; try closed.get()
        }
        cases.append("losing_the_calendar_starts_one_new_context_with_nothing_earlier_while_the_owner_keeps_the_whole_session")
        // One agent's unreadable record fails its own message; the phone's other agents go on.
        let broken = try Fixture(root.appendingPathComponent("broken-record"), asset: asset), brokenScheduler = try broken.scheduler()
        let otherAgent = UUID().uuidString.lowercased()
        _ = try broken.store.admit("agents", id: otherAgent, fingerprint: "second-synthetic-cloud-command") {
            var row = try broken.agent
            row["agentUserId"] = otherAgent; row["sessionId"] = UUID().uuidString.lowercased(); row["contextEpoch"] = UUID().uuidString.lowercased()
            return row
        }
        func tell(_ agentId: String, _ text: String) throws -> String {
            let id = UUID().uuidString.lowercased(), agent = try broken.store.record("agents", id: agentId)!
            let accepted: Result<Void, Error> = try awaitResult { brokenScheduler.admit(agent: agent, text: text, id: id, completion: $0) }
            try accepted.get(); return id
        }
        for text in ["one", "two"] { let id = try tell(broken.agentId, text); try broken.waitStatus(id, "done") }
        let file = root.appendingPathComponent("broken-record/host/\(broken.binding.ownerId)/host.json")
        var record = try JSONSerialization.jsonObject(with: Data(contentsOf: file)) as! [String: Any]
        record["jobs"] = (record["jobs"] as! [String: [String: Any]]).mapValues { job in var job = job; job.removeValue(forKey: "admissionSequence"); return job }
        try JSONSerialization.data(withJSONObject: record, options: [.sortedKeys]).write(to: file, options: .atomic)
        let unreadable = try tell(broken.agentId, "three"); try broken.waitStatus(unreadable, "failed")
        let unaffected = try tell(otherAgent, "still here"); try broken.waitStatus(unaffected, "done")
        let brokenStop: Result<Void, Error> = try awaitResult { brokenScheduler.stop(completion: $0) }; try brokenStop.get()
        cases.append("one_agents_unreadable_record_fails_only_its_own_message")
        print(String(decoding: try JSONSerialization.data(withJSONObject: ["kind": "actual_macOS_Pi_JSC_scheduler_APFS_synthetic_cloud_model_calendar", "result": "pass", "cases": cases, "realModelCalls": 0, "realCloudHTTPCalls": 0, "realEventKitCalls": 0, "iosAppRuns": 0], options: [.prettyPrinted, .sortedKeys]), as: UTF8.self))
    }
}
