import Foundation
import CryptoKit

/// Shared Android namespace: SHA-256 of JSON.stringify(parts), with the same
/// UUID nibble substitutions. IDs are never regenerated when a reply is lost.
enum GuguIOSStableID {
    static func strings(_ parts: String...) throws -> String { try values(parts) }
    static func values(_ parts: [Any]) throws -> String {
        let bytes = try JSONSerialization.data(withJSONObject: parts, options: [.withoutEscapingSlashes])
        let hex = SHA256.hash(data: bytes).map { String(format: "%02x", $0) }.joined()
        let chars = Array(hex)
        func slice(_ from: Int, _ to: Int) -> String { String(chars[from..<to]) }
        return "\(slice(0, 8))-\(slice(8, 12))-5\(slice(13, 16))-a\(slice(17, 20))-\(slice(20, 32))"
    }
}

/// Native provision/input/outbox custody, separate from the Pi event journal.
/// Reads reload under the same stable sidecar lock as updates. Initialization
/// performs no execution, cloud call or automatic replay of uncertain work.
final class GuguIOSBackendStore {
    let binding: GuguIOSHostBinding
    private let path: URL
    private let lock: GuguJournalFileLock
    var custodyKey: String { path.resolvingSymlinksInPath().standardizedFileURL.path }
    init(root: URL, binding: GuguIOSHostBinding) throws {
        try binding.validate(); self.binding = binding
        var directory = root.appendingPathComponent(binding.ownerId, isDirectory: true)
        try FileManager.default.createDirectory(at: directory, withIntermediateDirectories: true, attributes: [.posixPermissions: 0o700])
        var values = URLResourceValues(); values.isExcludedFromBackup = true; try directory.setResourceValues(values)
        path = directory.appendingPathComponent("backend.json"); lock = GuguJournalFileLock(url: path)
        try lock.lock(); defer { lock.unlock() }
        if FileManager.default.fileExists(atPath: path.path) { _ = try load() }
        else { try save(["version": 1, "ownerId": binding.ownerId, "deviceId": binding.deviceId, "installationId": binding.installationId,
            "requests": [String: Any](), "agents": [String: Any](), "inputs": [String: Any](), "leases": [String: Any](), "outbox": [String: Any]()]) }
    }
    func snapshot() throws -> [String: Any] {
        try lock.lock(); defer { lock.unlock() }; return try load()
    }
    @discardableResult func transaction<T>(_ work: (inout [String: Any]) throws -> T) throws -> T {
        try lock.lock(); defer { lock.unlock() }
        var next = try load(); let value = try work(&next); try save(next); return value
    }
    func record(_ collection: String, id: String) throws -> [String: Any]? {
        try collectionAllowed(collection)
        return (try snapshot()[collection] as? [String: [String: Any]])?[id]
    }
    /// Reuse only this recipient's legacy chat input. A different recipient of
    /// the same source gets independent custody without changing the source UUID.
    func inboxJobID(agentId: String, sourceMessageId: String) throws -> String {
        try Self.inboxJobID(state: snapshot(), agentId: agentId, sourceMessageId: sourceMessageId)
    }
    static func inboxJobID(state: [String: Any], agentId: String, sourceMessageId: String) throws -> String {
        guard UUID(uuidString: agentId) != nil, UUID(uuidString: sourceMessageId) != nil else {
            throw failure("invalid_args", "Inbox recipient and source must be UUIDs")
        }
        let inputs = state["inputs"] as? [String: [String: Any]] ?? [:]
        if let legacy = inputs[sourceMessageId], legacy["agentId"] as? String == agentId,
           let route = legacy["route"] as? [String: Any], route["kind"] as? String == "chat",
           route["sourceMessageId"] as? String == sourceMessageId { return sourceMessageId }
        return try GuguIOSStableID.strings("phone-inbox", agentId, sourceMessageId)
    }
    @discardableResult func admit(_ collection: String, id: String, fingerprint: String,
                                 create: () throws -> [String: Any]) throws -> [String: Any] {
        try collectionAllowed(collection)
        return try transaction { state in
            var rows = state[collection] as? [String: [String: Any]] ?? [:]
            if let existing = rows[id] {
                guard existing["fingerprint"] as? String == fingerprint else { throw Self.failure("duplicate_conflict", "Original request has different input") }
                return existing
            }
            var value = try create(); value["fingerprint"] = fingerprint
            rows[id] = value; state[collection] = rows; return value
        }
    }
    func remove(_ collection: String, id: String) throws {
        try collectionAllowed(collection)
        try transaction { state in
            var rows = state[collection] as? [String: [String: Any]] ?? [:]
            rows[id] = nil; state[collection] = rows
        }
    }
    func update(_ collection: String, id: String, _ work: (inout [String: Any]) throws -> Void) throws {
        try collectionAllowed(collection)
        try transaction { state in
            var rows = state[collection] as? [String: [String: Any]] ?? [:]
            guard var value = rows[id] else { throw Self.failure("record_unreadable", "Durable operation does not exist") }
            try work(&value); rows[id] = value; state[collection] = rows
        }
    }
    /// The one way an agent goes into an error or a wait. It is unread until seen again (`agentStatusSeen`, as the Android
    /// and desktop hosts write it), and one row is appended to the bell's feed, as the desktop activity journal's
    /// `agent.status` error / needs_user rows (activity/journal.ts `attention`). Rows are never rewritten. `seq` is given when
    /// it happens, from a counter kept apart from the rows: pruning never sends it back. An archived agent is left as it is.
    func enterAttention(agentId: String, status: String, _ change: (inout [String: Any]) -> Void = { _ in }) throws {
        guard ["error", "needs_user"].contains(status) else { throw Self.failure("invalid_args", "Attention is an error or a wait") }
        try transaction { state in
            var agents = state["agents"] as? [String: [String: Any]] ?? [:]
            guard var agent = agents[agentId] else { throw Self.failure("record_unreadable", "Durable operation does not exist") }
            guard agent["status"] as? String != "archived" else { return }
            guard let session = agent["sessionId"] as? String else { throw Self.failure("record_unreadable", "Agent has no session") }
            agent["status"] = status; agent["agentStatusSeen"] = 0; change(&agent); agents[agentId] = agent; state["agents"] = agents
            let now = Int(Date().timeIntervalSince1970 * 1000), seq = (state["attentionSeq"] as? Int ?? 0) + 1
            let kept = (state["attention"] as? [[String: Any]] ?? []).filter { ($0["at"] as? Int ?? 0) >= now - Self.attentionKeepMs }
            state["attentionSeq"] = seq
            state["attention"] = kept + [["event_id": UUID().uuidString.lowercased(), "seq": seq, "at": now, "session_id": session,
                                          "status": status, "detail": status == "needs_user" ? "question" : NSNull(), "unseen": true]]
        }
    }
    /// When the agent went into the failure or wait it is still in, from that row of the feed: the session's time while it
    /// stays there, as a computer host reports it. The bell matches its entry by it (an error: the same time; a wait: nothing later).
    static func attentionSince(_ agent: [String: Any], in state: [String: Any]) -> String? {
        let row = (state["attention"] as? [[String: Any]])?.last { $0["session_id"] as? String == agent["sessionId"] as? String }
        guard let row, row["status"] as? String == agent["status"] as? String, let at = row["at"] as? Int else { return nil }
        let format = ISO8601DateFormatter(); format.formatOptions = [.withInternetDateTime, .withFractionalSeconds]
        // A tenth of a millisecond over, so that the binary fraction never prints the millisecond before.
        return format.string(from: Date(timeIntervalSince1970: (Double(at) + 0.1) / 1000))
    }
    /// `sessions.attentionEvents(after)`: the page after `after` (nil: the last 7 days), with each session's name and agent now.
    func attentionEvents(after: Int?) throws -> [String: Any] {
        let state = try snapshot(), high = state["attentionSeq"] as? Int ?? 0
        if let after, after > high { throw Self.failure("attention_cursor_ahead", "attention_cursor_ahead: cursor \(after) is beyond this journal (last \(high))") }
        let since = after == nil ? Int(Date().timeIntervalSince1970 * 1000) - Self.attentionKeepMs : 0
        let rows = (state["attention"] as? [[String: Any]] ?? []).filter { ($0["seq"] as? Int ?? 0) > (after ?? 0) && ($0["at"] as? Int ?? 0) >= since }
        let page = Array(rows.prefix(Self.attentionPage)), more = rows.count > Self.attentionPage
        let agents = Dictionary((state["agents"] as? [String: [String: Any]] ?? [:]).values.compactMap { agent in
            (agent["sessionId"] as? String).map { ($0, agent) } }, uniquingKeysWith: { first, _ in first })
        return ["events": page.map { event -> [String: Any] in
                    var row = event; let agent = agents[event["session_id"] as? String ?? ""]
                    row["title"] = agent?["displayName"] ?? NSNull(); row["agentUserId"] = agent?["agentUserId"] ?? NSNull(); return row },
                "cursor": more ? page.last!["seq"]! : high, "more": more]
    }
    private static let attentionKeepMs = 7 * 24 * 60 * 60 * 1000
    private static let attentionPage = 200
    private func collectionAllowed(_ name: String) throws {
        guard ["requests", "agents", "inputs", "leases", "outbox"].contains(name) else { throw Self.failure("invalid_args", "Unknown native record collection") }
    }
    private func load() throws -> [String: Any] {
        guard let object = try JSONSerialization.jsonObject(with: Data(contentsOf: path)) as? [String: Any],
              object["version"] as? Int == 1, object["ownerId"] as? String == binding.ownerId,
              object["installationId"] as? String == binding.installationId, object["deviceId"] as? String == binding.deviceId,
              ["requests", "agents", "inputs", "leases", "outbox"].allSatisfy({ object[$0] is [String: Any] }) else {
            throw Self.failure("stale_context", "Native backend record identity or version differs")
        }
        try GuguIOSCloudBroker.rejectCredentials(object)
        return object
    }
    private func save(_ object: [String: Any]) throws {
        guard object["version"] as? Int == 1, object["ownerId"] as? String == binding.ownerId,
              object["installationId"] as? String == binding.installationId, object["deviceId"] as? String == binding.deviceId,
              ["requests", "agents", "inputs", "leases", "outbox"].allSatisfy({ object[$0] is [String: Any] }) else {
            throw Self.failure("stale_context", "Native backend update changed record custody")
        }
        try GuguIOSCloudBroker.rejectCredentials(object)
        let data = try JSONSerialization.data(withJSONObject: object, options: [.sortedKeys, .withoutEscapingSlashes])
        #if os(iOS)
        try data.write(to: path, options: [.atomic, .completeFileProtection])
        #else
        try data.write(to: path, options: .atomic)
        #endif
        try FileManager.default.setAttributes([.posixPermissions: 0o600], ofItemAtPath: path.path)
        let file = try FileHandle(forWritingTo: path); try file.synchronize(); try file.close()
    }
    private static func failure(_ code: String, _ text: String) -> GuguHostFailure { GuguHostFailure(code: code, message: text) }
}
