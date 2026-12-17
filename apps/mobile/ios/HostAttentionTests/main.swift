import Foundation

private func require(_ value: @autoclosure () throws -> Bool, _ text: String) throws {
    if try !value() { throw GuguHostFailure(code: "attention_test_failed", message: text) }
}

// The bell's feed from an iPhone (sessions.attentionEvents): each error once, in order, unread as it was written.
let root = FileManager.default.temporaryDirectory.appendingPathComponent(UUID().uuidString)
defer { try? FileManager.default.removeItem(at: root) }
let owner = UUID().uuidString.lowercased(), install = UUID().uuidString.lowercased()
let binding = GuguIOSHostBinding(ownerId: owner, deviceId: "phone-\(install)-\(owner)", installationId: install)
let store = try GuguIOSBackendStore(root: root, binding: binding)
let agentId = UUID().uuidString.lowercased(), sessionId = UUID().uuidString.lowercased()
_ = try store.admit("agents", id: agentId, fingerprint: "fixture") {
    ["ownerId": owner, "deviceId": binding.deviceId, "agentUserId": agentId, "sessionId": sessionId, "displayName": "Phone agent", "status": "error", "agentStatusSeen": 0]
}
try store.recordAttention(agentId: agentId)
try store.update("agents", id: agentId) { $0["agentStatusSeen"] = 1 }
try store.recordAttention(agentId: agentId)
try store.update("agents", id: agentId) { $0["status"] = "idle" }
try store.recordAttention(agentId: agentId)

let first = try store.attentionEvents(after: nil)
let events = first["events"] as! [[String: Any]]
try require(events.map { $0["seq"] as! Int } == [1, 2], "An error is one row each time, and nothing when the agent is not in one")
try require(events.map { $0["unseen"] as! Bool } == [true, false], "unseen is the agent's read bit when it happened")
try require(events.allSatisfy { $0["session_id"] as? String == sessionId && $0["status"] as? String == "error"
    && $0["title"] as? String == "Phone agent" && $0["agentUserId"] as? String == agentId }, "Rows carry the session, its name and its agent")
try require(Set(events.map { $0["event_id"] as! String }).count == 2, "Each row has its own id")
try require(first["cursor"] as? Int == 2 && first["more"] as? Bool == false, "The cursor is the last row")
try require((try store.attentionEvents(after: 1)["events"] as! [[String: Any]]).map { $0["seq"] as! Int } == [2], "After a cursor only the rows after it")
do { _ = try store.attentionEvents(after: 3); try require(false, "A cursor beyond the log must fail") }
catch let failure as GuguHostFailure { try require(failure.code == "attention_cursor_ahead", "A cursor beyond the log is attention_cursor_ahead") }

// A phone quiet past the keep window keeps counting: the old cursor still holds and the new failure comes unread.
try store.transaction { state in
    state["attention"] = (state["attention"] as! [[String: Any]]).map { var row = $0; row["at"] = (row["at"] as! Int) - 8 * 24 * 60 * 60 * 1000; return row }
}
try store.update("agents", id: agentId) { $0["status"] = "error"; $0["agentStatusSeen"] = 0 }
try store.recordAttention(agentId: agentId)
let afterQuiet = try store.attentionEvents(after: 2)
try require((afterQuiet["events"] as! [[String: Any]]).map { [$0["seq"] as! Int, ($0["unseen"] as! Bool) ? 1 : 0] } == [[3, 1]], "After pruning, seq goes on from the counter and the new failure is unread")
try require((try store.snapshot()["attention"] as! [[String: Any]]).count == 1, "Rows older than the keep window are pruned when the next is written")

// A wait (confirmation_pending) is its own row, as a failure is.
try store.update("agents", id: agentId) { $0["status"] = "needs_user"; $0["agentStatusSeen"] = 0 }
try store.recordAttention(agentId: agentId)
let wait = (try store.attentionEvents(after: 3)["events"] as! [[String: Any]]).first!
try require(wait["seq"] as? Int == 4 && wait["status"] as? String == "needs_user" && wait["detail"] as? String == "question" && wait["unseen"] as? Bool == true, "A wait is logged unread with its detail")
print("ios attention: ok")
