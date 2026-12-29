import Foundation
import CryptoKit
import Darwin

/// All handles for one journal share a recursive transaction lock. The stable
/// sidecar file also excludes writers in another process across atomic renames.
final class GuguJournalFileLock {
    private final class Entry {
        let mutex = NSRecursiveLock()
        var depth = 0
        var descriptor: Int32 = -1
    }
    private static let registryLock = NSLock()
    private static var registry: [String: Entry] = [:]
    private let entry: Entry
    private let path: String

    init(url: URL) {
        path = url.resolvingSymlinksInPath().standardizedFileURL.path + ".lock"
        Self.registryLock.lock()
        defer { Self.registryLock.unlock() }
        if let existing = Self.registry[path] { entry = existing }
        else { let created = Entry(); Self.registry[path] = created; entry = created }
    }

    func lock() throws {
        entry.mutex.lock()
        if entry.depth == 0 {
            let descriptor = open(path, O_CREAT | O_RDWR | O_CLOEXEC | O_NOFOLLOW, 0o600)
            guard descriptor >= 0 else { entry.mutex.unlock(); throw Self.ioError() }
            while flock(descriptor, LOCK_EX) != 0 {
                let code = errno
                if code == EINTR { continue }
                close(descriptor)
                entry.mutex.unlock()
                throw POSIXError(POSIXErrorCode(rawValue: code) ?? .EIO)
            }
            entry.descriptor = descriptor
        }
        entry.depth += 1
    }

    func unlock() {
        entry.depth -= 1
        if entry.depth == 0 {
            flock(entry.descriptor, LOCK_UN)
            close(entry.descriptor)
            entry.descriptor = -1
        }
        entry.mutex.unlock()
    }

    private static func ioError() -> POSIXError { POSIXError(POSIXErrorCode(rawValue: errno) ?? .EIO) }
}

/// The native owner-scoped journal is authoritative for task and write admission.
/// Each transaction is persisted before it replaces the in-memory state.
final class GuguHostJournal {
    private let lock: GuguJournalFileLock
    private let url: URL
    private let ownerId: String
    private let installationId: String
    private var state: [String: Any]
    private var parsed: Stamp?

    /// @@@parsed-journal - `state` is what the file said at `parsed`. The file is only ever replaced whole, so a file
    /// with the same identity holds the same words, whoever wrote it: it is read and parsed again only when it changed.
    private struct Stamp: Equatable {
        let inode: UInt64, size: Int64, seconds: Int, nanoseconds: Int
        init?(_ url: URL) {
            var info = stat()
            guard stat(url.path, &info) == 0 else { return nil }
            inode = UInt64(info.st_ino); size = Int64(info.st_size)
            seconds = Int(info.st_mtimespec.tv_sec); nanoseconds = Int(info.st_mtimespec.tv_nsec)
        }
    }

    init(root: URL, ownerId: String, installationId: String) throws {
        guard UUID(uuidString: ownerId) != nil, UUID(uuidString: installationId) != nil else {
            throw GuguHostFailure(code: "invalid_args", message: "Invalid native owner or installation")
        }
        self.ownerId = ownerId
        self.installationId = installationId
        let directory = root.appendingPathComponent(ownerId, isDirectory: true)
        try FileManager.default.createDirectory(at: directory, withIntermediateDirectories: true, attributes: [.posixPermissions: 0o700])
        var values = URLResourceValues()
        values.isExcludedFromBackup = true
        var protectedDirectory = directory
        try protectedDirectory.setResourceValues(values)
        url = directory.appendingPathComponent("host.json")
        lock = GuguJournalFileLock(url: url)
        state = ["version": 1, "ownerId": ownerId, "installationId": installationId,
                 "jobs": [String: Any](), "calls": [String: Any]()]
        try lock.lock(); defer { lock.unlock() }
        if FileManager.default.fileExists(atPath: url.path) {
            state = try readLatest()
        } else {
            try persist(state)
        }
        try update { next in
            var jobs = next["jobs"] as? [String: [String: Any]] ?? [:]
            for (id, var job) in jobs where ["running", "needs_user", "queued"].contains(job["status"] as? String ?? "") {
                job["status"] = "interrupted"
                job["error"] = "Process stopped; explicitly continue the task after checking uncertain writes"
                jobs[id] = job
            }
            var calls = next["calls"] as? [String: [String: Any]] ?? [:]
            for (id, var call) in calls {
                switch call["status"] as? String {
                case "executing" where call["mutationClaimed"] as? Bool == true:
                    call["status"] = "execution_unknown"
                case "admitted", "executing", "needs_confirmation", "approved":
                    call["status"] = "interrupted"
                default: continue
                }
                calls[id] = call
            }
            next["jobs"] = jobs
            next["calls"] = calls
        }
    }

    func admit(_ context: GuguHostContext, prompt: String, modelId: String, systemPrompt: String = "", tools: [[String: Any]] = [], messages: [[String: Any]] = [], calendarProtected: Bool = false, clientMessageId: String? = nil) throws -> Bool {
        try lock.lock(); defer { lock.unlock() }
        try validate(context)
        return try update { next in
            var jobs = next["jobs"] as? [String: [String: Any]] ?? [:]
            let binding = try Self.object(context)
            var fingerprint: [String: Any] = ["context": binding, "prompt": prompt, "modelId": modelId, "systemPrompt": systemPrompt, "tools": tools, "messages": messages]
            if calendarProtected { fingerprint["calendarProtected"] = true }
            if let clientMessageId {
                guard UUID(uuidString: clientMessageId) != nil else { throw Self.failure("invalid_args", "Client message identity must be a UUID") }
                fingerprint["clientMessageId"] = clientMessageId
            }
            let digest = try Self.digest(fingerprint)
            if let saved = jobs[context.jobId] {
                guard saved["inputSHA256"] as? String == digest else { throw Self.failure("duplicate_conflict", "Job ID has different input or binding") }
                return false
            }
            if jobs.values.contains(where: { job in
                guard ["running", "needs_user"].contains(job["status"] as? String ?? ""),
                      let prior = job["context"] as? [String: Any] else { return false }
                return prior["sessionId"] as? String == context.sessionId
            }) { throw Self.failure("session_busy", "This session already has an active native turn") }
            if jobs.values.contains(where: { job in
                guard job["contextInvalidated"] as? Bool == true, let prior = job["context"] as? [String: Any] else { return false }
                return prior["sessionId"] as? String == context.sessionId && prior["contextEpoch"] as? String == context.contextEpoch
            }) { throw Self.failure("not_granted", "Revoked task context must not be reused") }
            let sequence = (next["nextJobSequence"] as? Int ?? 0) + 1
            next["nextJobSequence"] = sequence
            jobs[context.jobId] = ["context": binding, "prompt": prompt, "modelId": modelId,
                                   "admissionSequence": sequence, "admittedAtMs": Int64(Date().timeIntervalSince1970 * 1000),
                                   "inputSHA256": digest, "status": "running", "events": [[String: Any]](), "messages": [[String: Any]]()]
            // A native continuation carries the source data category before its
            // first journal event or model request, even without another tool call.
            if calendarProtected { jobs[context.jobId]?["usedCalendar"] = true }
            if let clientMessageId { jobs[context.jobId]?["clientMessageId"] = clientMessageId }
            next["jobs"] = jobs
            return true
        }
    }

    func checkActive(_ context: GuguHostContext) throws {
        try validate(context)
        try lock.lock(); defer { lock.unlock() }
        state = try readLatest()
        guard let job = (state["jobs"] as? [String: [String: Any]])?[context.jobId],
              let binding = job["context"] as? [String: Any], try Self.context(binding) == context else {
            throw Self.failure("stale_context", "Task binding is no longer current")
        }
        guard ["running", "needs_user"].contains(job["status"] as? String ?? "") else {
            throw Self.failure("cancelled", "Task is no longer running")
        }
    }

    func record(_ context: GuguHostContext, event: [String: Any], messages: [[String: Any]]?) throws {
        try lock.lock(); defer { lock.unlock() }
        try checkActive(context)
        let drawn = event["type"] as? String == "message_end"
        let answered = try event["type"] as? String == "tool_execution_end" && job(context.jobId)["status"] as? String == "needs_user"
        // Nothing else is read back.
        guard drawn || answered || messages != nil else { return }
        try update { next in
            var jobs = next["jobs"] as? [String: [String: Any]] ?? [:]
            guard var job = jobs[context.jobId] else { throw Self.failure("invalid_args", "Unknown task") }
            if drawn { job["events"] = (job["events"] as? [[String: Any]] ?? []) + [event] }
            if answered { job["status"] = "running" }
            jobs[context.jobId] = job
            if let messages { Self.hold(messages, on: context.jobId, in: &jobs) }
            next["jobs"] = jobs
        }
    }

    /// @@@one-transcript - A turn's transcript begins with the one it continued from, so the newest holds the earlier
    /// ones: a copy it begins with is dropped in the same write. One it does not begin with is nowhere else, and stays.
    private static func hold(_ messages: [[String: Any]], on id: String, in jobs: inout [String: [String: Any]]) {
        jobs[id]?["messages"] = messages
        guard let binding = jobs[id]?["context"] as? [String: Any], let order = jobs[id]?["admissionSequence"] as? Int else { return }
        for (earlier, job) in jobs where earlier != id && (job["admissionSequence"] as? Int ?? .max) < order {
            guard let other = job["context"] as? [String: Any], other["sessionId"] as? String == binding["sessionId"] as? String,
                  other["contextEpoch"] as? String == binding["contextEpoch"] as? String,
                  let copy = job["messages"] as? [[String: Any]], copy.count <= messages.count,
                  (copy as NSArray).isEqual(to: Array(messages.prefix(copy.count))) else { continue }
            jobs[earlier]?["messages"] = nil
        }
    }

    func finish(_ context: GuguHostContext, result: [String: Any]) throws {
        try validate(context)
        try update { next in
            var jobs = next["jobs"] as? [String: [String: Any]] ?? [:]
            guard var job = jobs[context.jobId] else { throw Self.failure("invalid_args", "Unknown task") }
            guard let binding = job["context"] as? [String: Any], try Self.context(binding) == context else {
                throw Self.failure("stale_context", "Cannot finish a different task turn")
            }
            guard job["status"] as? String != "cancelled" else { return }
            job["status"] = result["status"]
            job["text"] = result["text"] ?? ""
            job["error"] = result["error"]
            jobs[context.jobId] = job
            if let messages = result["messages"] as? [[String: Any]] { Self.hold(messages, on: context.jobId, in: &jobs) }
            next["jobs"] = jobs
        }
    }

    /// Nothing the runtime reports after this is saved, so the stop writes its own time: how long the reply ran is read from it.
    private static func cancel(_ job: inout [String: Any]) {
        job["status"] = "cancelled"; job["cancelledAtMs"] = Int64(Date().timeIntervalSince1970 * 1000)
    }

    func cancel(_ context: GuguHostContext) throws {
        try lock.lock(); defer { lock.unlock() }
        try checkActive(context)
        try update { next in
            var jobs = next["jobs"] as? [String: [String: Any]] ?? [:]
            var job = jobs[context.jobId]!
            Self.cancel(&job)
            jobs[context.jobId] = job
            next["jobs"] = jobs
            var calls = next["calls"] as? [String: [String: Any]] ?? [:]
            for (id, var call) in calls where call["jobId"] as? String == context.jobId {
                if call["status"] as? String == "executing", call["mutationClaimed"] as? Bool == true {
                    call["status"] = "execution_unknown"
                } else if ["admitted", "approved", "needs_confirmation", "executing"].contains(call["status"] as? String ?? "") {
                    call["status"] = "cancelled"
                }
                calls[id] = call
            }
            next["calls"] = calls
        }
    }

    func admitTool(_ context: GuguHostContext, toolCallId: String, action: String,
                   arguments: [String: Any], confirmation: [String: String]? = nil, deadlineAtMs: Int64) throws -> (GuguNativeToolRequest, [String: Any]?) {
        try lock.lock(); defer { lock.unlock() }
        try checkActive(context)
        guard ["calendar.events.list", "calendar.events.create", "calendar.events.update", "calendar.events.delete"].contains(action), !toolCallId.isEmpty else {
            throw Self.failure("invalid_args", "Unsupported native tool or missing tool-call ID")
        }
        try updateJob(context.jobId) { $0["usedCalendar"] = true }
        let binding = try Self.object(context)
        let requestId = try Self.digest(["context": binding, "toolCallId": toolCallId])
        let argumentsJSON = try GuguJavaScriptRuntime.json(arguments)
        let digest = SHA256.hash(data: Data(argumentsJSON.utf8)).map { String(format: "%02x", $0) }.joined()
        let request = GuguNativeToolRequest(context: context, requestId: requestId, toolCallId: toolCallId,
            actionName: action, argumentsJSON: argumentsJSON, argumentsSHA256: digest, deadlineAtMs: deadlineAtMs)
        let saved = try update { next -> [String: Any]? in
            var calls = next["calls"] as? [String: [String: Any]] ?? [:]
            if let existing = calls[requestId] {
                guard existing["argumentsSHA256"] as? String == digest, existing["actionName"] as? String == action else { throw Self.failure("duplicate_conflict", "Tool-call ID has different action or arguments") }
                return existing
            }
            calls[requestId] = ["context": binding, "jobId": context.jobId, "requestId": requestId,
                "toolCallId": toolCallId, "actionName": action, "argumentsJSON": argumentsJSON,
                "argumentsSHA256": digest, "deadlineAtMs": deadlineAtMs,
                "status": action == "calendar.events.list" ? "admitted" : "needs_confirmation", "mutationClaimed": false]
            // What the card shows. Only the arguments above are approved and run.
            calls[requestId]!["confirmation"] = confirmation
            next["calls"] = calls
            return nil
        }
        if action != "calendar.events.list", saved == nil { try updateJob(context.jobId) { $0["status"] = "needs_user" } }
        return (request, saved)
    }

    func approve(_ request: GuguNativeToolRequest) throws {
        try lock.lock(); defer { lock.unlock() }
        try checkActive(request.context)
        try checkDeadline(request)
        try updateCall(request.requestId) { call in
            guard call["status"] as? String == "needs_confirmation" else { throw Self.failure("duplicate_conflict", "Approval is no longer pending") }
            guard call["argumentsSHA256"] as? String == request.argumentsSHA256,
                  call["actionName"] as? String == request.actionName else { throw Self.failure("duplicate_conflict", "Approved parameters changed") }
            call["status"] = "approved"
            call["approvedBy"] = request.context.ownerId
            call["approvedAtMs"] = Int64(Date().timeIntervalSince1970 * 1000)
            call["approvedArgumentsSHA256"] = request.argumentsSHA256
        }
        try updateJob(request.context.jobId) { $0["status"] = "running" }
    }

    func reject(_ request: GuguNativeToolRequest) throws -> [String: Any] {
        try lock.lock(); defer { lock.unlock() }
        try checkActive(request.context); try checkDeadline(request)
        let receipt = Self.failure("cancelled", "Owner declined this exact native operation").envelope
        try updateCall(request.requestId) { call in
            guard call["status"] as? String == "needs_confirmation", call["argumentsSHA256"] as? String == request.argumentsSHA256,
                  call["actionName"] as? String == request.actionName else { throw Self.failure("duplicate_conflict", "Permission decision is no longer pending") }
            call["status"] = "completed"; call["receipt"] = receipt
            call["rejectedBy"] = request.context.ownerId; call["rejectedAtMs"] = Int64(Date().timeIntervalSince1970 * 1000)
        }
        try updateJob(request.context.jobId) { $0["status"] = "running" }
        return receipt
    }

    func beginMutation(_ request: GuguNativeToolRequest) throws {
        try lock.lock(); defer { lock.unlock() }
        try checkActive(request.context)
        try checkDeadline(request)
        try updateCall(request.requestId) { call in
            guard call["status"] as? String == "approved", call["mutationClaimed"] as? Bool == false,
                  call["argumentsSHA256"] as? String == request.argumentsSHA256,
                  call["actionName"] as? String == request.actionName else {
                throw Self.failure("not_granted", "Exact one-use native approval is missing or consumed")
            }
            call["status"] = "executing"
            call["mutationClaimed"] = true
        }
    }

    func finishMutation(_ request: GuguNativeToolRequest, result: [String: Any]) throws {
        // Deliberately does not check active permissions: preserve an already-known
        // OS outcome even if its sensitive payload can no longer be delivered.
        try updateCall(request.requestId) { call in
            guard call["mutationClaimed"] as? Bool == true,
                  ["executing", "execution_unknown"].contains(call["status"] as? String ?? ""),
                  call["argumentsSHA256"] as? String == request.argumentsSHA256,
                  call["actionName"] as? String == request.actionName else {
                throw Self.failure("duplicate_conflict", "Mutation receipt has no matching claim")
            }
            call["status"] = "completed"
            call["receipt"] = ["ok": true, "data": result]
        }
    }

    func completeTool(_ request: GuguNativeToolRequest, result: [String: Any]) throws -> [String: Any] {
        try updateCall(request.requestId) { call in
            if call["mutationClaimed"] as? Bool == true {
                if call["status"] as? String != "completed" {
                    call["status"] = "execution_unknown"
                    return Self.failure("execution_unknown", "OS write was claimed but has no durable receipt").envelope
                }
                return result
            }
            call["status"] = "completed"
            call["receipt"] = result
            return result
        }
    }

    func job(_ id: String) throws -> [String: Any] {
        try lock.lock(); defer { lock.unlock() }
        state = try readLatest()
        guard let job = (state["jobs"] as? [String: [String: Any]])?[id] else { throw Self.failure("invalid_args", "Unknown task") }
        return job
    }

    /// A timeline may not infer admission order from dictionary iteration, UUIDs
    /// or summaries. Pre-ordering prototype journals fail explicitly if ambiguous.
    /// `everyEpoch`: the whole session for its owner to read, contexts that ended included. A model only ever gets one epoch.
    func jobs(in context: GuguHostContext, everyEpoch: Bool = false) throws -> [[String: Any]] {
        try validate(context)
        try lock.lock(); defer { lock.unlock() }
        state = try readLatest()
        let jobs = state["jobs"] as? [String: [String: Any]] ?? [:]
        let matching = try jobs.values.filter { job in
            guard let raw = job["context"] as? [String: Any] else { throw Self.failure("invalid_journal", "Task binding is missing") }
            let saved = try Self.context(raw)
            return saved.ownerId == context.ownerId && saved.installationId == context.installationId &&
                saved.agentUserId == context.agentUserId && saved.sessionId == context.sessionId && (everyEpoch || saved.contextEpoch == context.contextEpoch)
        }
        if matching.count <= 1 { return Array(matching) }
        let sequence = matching.compactMap { $0["admissionSequence"] as? Int }
        guard sequence.count == matching.count, Set(sequence).count == sequence.count else {
            throw Self.failure("record_unreadable", "Task admission order is missing or ambiguous")
        }
        return matching.sorted { ($0["admissionSequence"] as! Int) < ($1["admissionSequence"] as! Int) }
    }

    /// What a session's timeline is drawn from, every context of it, and the confirmations it still asks. Never the
    /// transcript a turn continues from: the timeline draws the finished messages among a turn's events, and the other
    /// events only hold their places.
    func timelineRecord(in context: GuguHostContext) throws -> (jobs: [[String: Any]], confirmations: [[String: Any]]) {
        try lock.lock(); defer { lock.unlock() }
        let jobs = try jobs(in: context, everyEpoch: true)
        let calls = (state["calls"] as? [String: [String: Any]] ?? [:]).values.filter { $0["status"] as? String == "needs_confirmation" }
        var confirmations: [[String: Any]] = []
        let views = jobs.map { job -> [String: Any] in
            let id = (job["context"] as? [String: Any])?["jobId"] as? String
            confirmations += calls.filter { $0["jobId"] as? String == id }
            var view = job
            view["messages"] = nil
            view["events"] = (job["events"] as? [[String: Any]])?.map { $0["type"] as? String == "message_end" ? $0 : [:] }
            return view
        }
        return (views, confirmations)
    }

    func invalidateCalendarContexts() throws -> [GuguHostContext] {
        try update { next in
            var jobs = next["jobs"] as? [String: [String: Any]] ?? [:]
            var affected: [GuguHostContext] = []
            for (id, var job) in jobs where job["usedCalendar"] as? Bool == true {
                job["contextInvalidated"] = true
                if ["running", "needs_user"].contains(job["status"] as? String ?? "") {
                    Self.cancel(&job)
                    if let raw = job["context"] as? [String: Any] { affected.append(try Self.context(raw)) }
                }
                jobs[id] = job
            }
            var calls = next["calls"] as? [String: [String: Any]] ?? [:]
            for (id, var call) in calls where jobs[call["jobId"] as? String ?? ""]?["contextInvalidated"] as? Bool == true {
                if call["status"] as? String == "executing", call["mutationClaimed"] as? Bool == true { call["status"] = "execution_unknown" }
                else if ["admitted", "executing", "needs_confirmation", "approved"].contains(call["status"] as? String ?? "") { call["status"] = "cancelled" }
                calls[id] = call
            }
            next["jobs"] = jobs
            next["calls"] = calls
            return affected
        }
    }

    /// Reconstruct only missing results from actual native receipts. An absent
    /// receipt is explicitly unknown/interrupted, never a claim that a write failed.
    /// These are native recovery records, not fabricated Pi stream events.
    func continuationTranscript(jobId: String) throws -> [[String: Any]] {
        try lock.lock(); defer { lock.unlock() }
        let job = try self.job(jobId)
        let messages = job["messages"] as? [[String: Any]] ?? []
        let calls = (state["calls"] as? [String: [String: Any]] ?? [:]).values.filter { $0["jobId"] as? String == jobId }
        // Tools run one after another, so a result that is missing belongs to a later call than every saved one: recovered
        // results go after them, and what was saved stays the beginning of what continues.
        var result: [[String: Any]] = [], recoveries: [[String: Any]] = []
        for (index, message) in messages.enumerated() {
            if message["role"] as? String != "toolResult" { result += recoveries; recoveries = [] }
            result.append(message)
            guard message["role"] as? String == "assistant" else { continue }
            let toolCalls = (message["content"] as? [[String: Any]] ?? []).filter { $0["type"] as? String == "toolCall" }
            for tool in toolCalls {
                guard let callId = tool["id"] as? String, let name = tool["name"] as? String else { throw Self.failure("invalid_journal", "Saved tool call is malformed") }
                let following = messages.dropFirst(index + 1).prefix(while: { $0["role"] as? String == "toolResult" })
                if following.contains(where: { $0["toolCallId"] as? String == callId }) { continue }
                let call = calls.first(where: { $0["toolCallId"] as? String == callId })
                let receipt = call?["receipt"] as? [String: Any]
                let recovered = receipt ?? Self.failure(call?["mutationClaimed"] as? Bool == true ? "execution_unknown" : "interrupted",
                    "Previous process stopped before a confirmed result. Do not automatically repeat a device write.").envelope
                recoveries.append(["role": "toolResult", "toolCallId": callId, "toolName": name,
                    "content": [["type": "text", "text": try GuguJavaScriptRuntime.json(recovered)]],
                    "isError": recovered["ok"] as? Bool != true, "timestamp": Int64(Date().timeIntervalSince1970 * 1000),
                    "details": ["source": "native_journal_recovery", "requestId": call?["requestId"] ?? NSNull()]])
            }
        }
        result += recoveries
        // Nothing is saved after a stop, so the reply it cut off is missing here. The runtime tells the model what this record means.
        if job["status"] as? String == "cancelled", let last = result.last, last["role"] as? String != "assistant" {
            result.append(["role": "assistant", "content": [[String: Any]](), "stopReason": "aborted", "timestamp": Int64(Date().timeIntervalSince1970 * 1000)])
        }
        return result
    }

    func calls(jobId: String) throws -> [[String: Any]] {
        try lock.lock(); defer { lock.unlock() }
        state = try readLatest()
        return (state["calls"] as? [String: [String: Any]] ?? [:]).values.filter { $0["jobId"] as? String == jobId }
    }

    func activeContexts(runtimeInstanceId: String) throws -> [GuguHostContext] {
        try lock.lock(); defer { lock.unlock() }
        state = try readLatest()
        let jobs = state["jobs"] as? [String: [String: Any]] ?? [:]
        return try jobs.values.compactMap { job in
            guard ["running", "needs_user"].contains(job["status"] as? String ?? ""), let raw = job["context"] as? [String: Any] else { return nil }
            let context = try Self.context(raw)
            return context.runtimeInstanceId == runtimeInstanceId ? context : nil
        }
    }

    /// Owner retirement also covers admitted disk tasks without a live runtime.
    /// Claimed mutations remain unknown until their real late receipt is recorded.
    func cancelAllTasks() throws {
        try update { next in
            var jobs = next["jobs"] as? [String: [String: Any]] ?? [:]
            for (id, var job) in jobs where ["running", "needs_user", "queued"].contains(job["status"] as? String ?? "") {
                Self.cancel(&job); jobs[id] = job
            }
            var calls = next["calls"] as? [String: [String: Any]] ?? [:]
            for (id, var call) in calls {
                if call["status"] as? String == "executing", call["mutationClaimed"] as? Bool == true {
                    call["status"] = "execution_unknown"
                } else if ["admitted", "approved", "needs_confirmation", "executing"].contains(call["status"] as? String ?? "") {
                    call["status"] = "cancelled"
                }
                calls[id] = call
            }
            next["jobs"] = jobs; next["calls"] = calls
        }
    }

    func checkDeadline(_ request: GuguNativeToolRequest) throws {
        if Int64(Date().timeIntervalSince1970 * 1000) >= request.deadlineAtMs { throw Self.failure("expired", "Native operation has expired") }
    }

    private func validate(_ context: GuguHostContext) throws {
        let ids = [context.ownerId, context.installationId, context.agentUserId, context.sessionId, context.jobId, context.contextEpoch, context.runtimeInstanceId]
        guard ids.allSatisfy({ UUID(uuidString: $0) != nil }), context.ownerId == ownerId, context.installationId == installationId else {
            throw Self.failure("stale_context", "Native owner or installation binding mismatch")
        }
    }

    private func updateJob<T>(_ id: String, _ body: (inout [String: Any]) throws -> T) throws -> T {
        try update { next in
            var jobs = next["jobs"] as? [String: [String: Any]] ?? [:]
            guard var job = jobs[id] else { throw Self.failure("invalid_args", "Unknown task") }
            let result = try body(&job)
            jobs[id] = job
            next["jobs"] = jobs
            return result
        }
    }

    private func updateCall<T>(_ id: String, _ body: (inout [String: Any]) throws -> T) throws -> T {
        try update { next in
            var calls = next["calls"] as? [String: [String: Any]] ?? [:]
            guard var call = calls[id] else { throw Self.failure("invalid_args", "Unknown native call") }
            let result = try body(&call)
            calls[id] = call
            next["calls"] = calls
            return result
        }
    }

    private func update<T>(_ body: (inout [String: Any]) throws -> T) throws -> T {
        try lock.lock(); defer { lock.unlock() }
        state = try readLatest()
        var next = state
        let result = try body(&next)
        try persist(next)
        state = next
        return result
    }

    /// Called only with the shared transaction lock held. Missing/corrupt files
    /// fail closed; an existing handle must never recreate an empty journal.
    private func readLatest() throws -> [String: Any] {
        // Taken before the read: a file replaced in between is read again next time.
        let found = Stamp(url)
        if let found, found == parsed { return state }
        let data = try Data(contentsOf: url)
        guard let saved = try JSONSerialization.jsonObject(with: data) as? [String: Any],
              saved["version"] as? Int == 1, saved["ownerId"] as? String == ownerId,
              saved["installationId"] as? String == installationId else {
            throw Self.failure("stale_context", "Journal owner, installation or version mismatch")
        }
        state = saved; parsed = found
        return saved
    }

    private func persist(_ next: [String: Any]) throws {
        let bytes = try JSONSerialization.data(withJSONObject: next, options: [.sortedKeys])
        #if os(iOS)
        try bytes.write(to: url, options: [.atomic, .completeFileProtection])
        #else
        try bytes.write(to: url, options: .atomic)
        #endif
        try FileManager.default.setAttributes([.posixPermissions: 0o600], ofItemAtPath: url.path)
        let file = try FileHandle(forWritingTo: url)
        try file.synchronize()
        try file.close()
        state = next; parsed = Stamp(url)
    }

    static func object(_ context: GuguHostContext) throws -> [String: Any] {
        try JSONSerialization.jsonObject(with: JSONEncoder().encode(context)) as! [String: Any]
    }
    static func context(_ object: [String: Any]) throws -> GuguHostContext {
        try JSONDecoder().decode(GuguHostContext.self, from: JSONSerialization.data(withJSONObject: object))
    }
    static func digest(_ value: [String: Any]) throws -> String {
        let bytes = try JSONSerialization.data(withJSONObject: value, options: [.sortedKeys])
        return SHA256.hash(data: bytes).map { String(format: "%02x", $0) }.joined()
    }
    private static func failure(_ code: String, _ message: String) -> GuguHostFailure { GuguHostFailure(code: code, message: message) }
}
