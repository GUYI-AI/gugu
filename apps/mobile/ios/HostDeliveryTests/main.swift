import Foundation
import CryptoKit

private func require(_ value: @autoclosure () throws -> Bool, _ text: String) throws {
    if try !value() { throw GuguHostFailure(code: "delivery_test_failed", message: text) }
}
private func read(_ runtime: GuguJavaScriptRuntime, _ input: [String: Any]) throws -> [String: Any] {
    let semaphore = DispatchSemaphore(value: 0); var outcome: [String: Any]?
    try runtime.readDelivery(input) { outcome = $0; semaphore.signal() }
    try require(semaphore.wait(timeout: .now() + 20) == .success, "Native delivery callback timed out"); return outcome!
}
@main struct HostDeliveryTests {
    static func main() throws {
        let asset = try Data(contentsOf: URL(fileURLWithPath: CommandLine.arguments[2]))
        let runtime = try GuguJavaScriptRuntime(asset: asset, expectedSHA256: SHA256.hash(data: asset).map { String(format: "%02x", $0) }.joined(), request: { _, reply in reply(["ok": false, "code": "fixture", "message": "Projection never executes a tool"]) }, cancel: { _ in }, event: { _ in })
        let agent = UUID().uuidString.lowercased(), owner = UUID().uuidString.lowercased(), sender = UUID().uuidString.lowercased(), chat = UUID().uuidString.lowercased(), message = UUID().uuidString.lowercased(), replied = UUID().uuidString.lowercased(), thread = UUID().uuidString.lowercased()
        let rules = "Preserve privacy and original rules.\nDo not expose another chat."
        let row: [String: Any] = ["id": message, "chat_id": chat, "chat_kind": "group", "chat_public_id": 1234, "chat_name": "Synthetic group", "seq": 7, "content": "@Reader original ]]> <content> text", "content_type": "text", "sender_user_id": sender, "sender_type": "human", "sender_display_name": "Sender", "sender_gugu_number": 9876, "to_user_ids": [agent], "is_whisper": true, "listen_mode": "passive", "reply_to_message_id": replied, "reply_to_sender_user_id": sender, "reply_to_content": "Synthetic quoted source", "thread_root_id": thread, "is_thread_root": false, "created_at": "2026-11-08T00:00:00Z", "file_item_id": NSNull(), "file_blob_id": NSNull(), "client_message_id": NSNull(), "named_identities": [agent: ["display_name": "Reader", "type": "agent", "gugu_number": NSNull()]]]
        // A legacy row still carrying a thread root is delivered as any message of the chat: no thread fact, no thread history.
        let input: [String: Any] = ["agentUserId": agent, "ownerId": owner, "row": row]
        let projected = try read(runtime, input), data = projected["data"] as? [String: Any], envelope = data?["envelope"] as? String ?? ""
        try require(projected["ok"] as? Bool == true && envelope.contains("<gugu_delivery") && envelope.contains("whisper_to=") && envelope.contains("<reply_to") && envelope.contains("<arrival>") && envelope.contains("message_send"), "Shared envelope lost routing/privacy/reply/return-tool facts")
        try require(envelope.contains("user:\(agent)") && !envelope.contains("<group_rules"), "Shared mention identity was not retained")
        try require(!envelope.contains("thread") && (data?["route"] as? [String: Any])?["threadRootId"] == nil, "A legacy thread root reached the delivery")
        try require(data?["sourceMessageId"] as? String == message, "Projection replaced source message identity")
        var cases = ["shared_sole_envelope_producer_preserves_privacy_reply_and_mentions"]
        // A server notice (a reaction, say) is a sender-less whisper to this agent: projected as an ordinary input, only for it.
        var notice = row; notice["sender_user_id"] = NSNull(); notice["sender_type"] = NSNull(); notice["content_type"] = "system"; notice["content"] = rules
        notice["reply_to_message_id"] = NSNull(); notice["reply_to_sender_user_id"] = NSNull(); notice["thread_root_id"] = NSNull()
        let projectedNotice = try read(runtime, ["agentUserId": agent, "ownerId": owner, "row": notice])
        try require(projectedNotice["ok"] as? Bool == true && !(((projectedNotice["data"] as? [String: Any])?["envelope"] as? String) ?? "").contains("<group_rules"), "A server notice was not projected as an ordinary input")
        _ = try GuguIOSInboxDelivery(row: notice, projection: projectedNotice)
        var elsewhere = notice; elsewhere["to_user_ids"] = [UUID().uuidString.lowercased()]
        try require(try read(runtime, ["agentUserId": agent, "ownerId": owner, "row": elsewhere])["code"] as? String == "cloud_protocol_error", "A sender-less whisper to someone else was projected")
        cases.append("server_notice_is_projected_only_for_this_agent")
        var dm = row; dm["chat_kind"] = "dm"; dm["sender_user_id"] = owner; dm["is_whisper"] = false
        let privateReply = try read(runtime, ["agentUserId": agent, "ownerId": owner, "row": dm])
        let privateEnvelope = (privateReply["data"] as? [String: Any])?["envelope"] as? String ?? ""
        try require(privateReply["ok"] as? Bool == true && privateEnvelope.contains("private chat with you"), "Owner DM route lost direct-answer facts")
        cases.append("owner_DM_uses_existing_direct_answer_arrival_semantics")
        for key in ["client_message_id", "named_identities", "file_item_id", "file_blob_id"] {
            var missing = row; missing.removeValue(forKey: key)
            var invalid = input; invalid["row"] = missing
            let rejected = try read(runtime, invalid)
            try require(rejected["ok"] as? Bool == false && rejected["code"] as? String == "cloud_protocol_error", "Older/incomplete inbox row fabricated source facts")
        }
        cases.append("missing_client_message_id_identity_or_private_file_columns_are_not_silently_fabricated")
        // An attachment is delivered as what was sent (name, type, caption) and the link phone_file_read takes: never as bytes,
        // and never refused, since a refused row stays unread and holds every later row of this agent's inbox.
        var file = row; file["content_type"] = "attachment"; file["file_item_id"] = UUID().uuidString.lowercased()
        let item = file["file_item_id"] as! String
        file["content"] = "[附件] jacket.png"
        let projectedFile = try read(runtime, ["agentUserId": agent, "ownerId": owner, "row": file])
        let fileEnvelope = (projectedFile["data"] as? [String: Any])?["envelope"] as? String ?? ""
        try require(projectedFile["ok"] as? Bool == true && fileEnvelope.contains("jacket.png") && fileEnvelope.contains("gugu-file://\(item)"), "An attachment row was not delivered with what this phone can say about it")
        _ = try GuguIOSInboxDelivery(row: file, projection: projectedFile)
        cases.append("attachment_rows_are_delivered_by_name_without_bytes")
        // A webhook post has no sender: its webhook speaks for it, as the shared reader delivers it.
        var hook = row; hook["sender_user_id"] = NSNull(); hook["sender_type"] = NSNull(); hook["is_whisper"] = false; hook["to_user_ids"] = NSNull()
        hook["reply_to_message_id"] = NSNull(); hook["reply_to_sender_user_id"] = NSNull(); hook["via_webhook"] = UUID().uuidString.lowercased(); hook["via_webhook_name"] = "Build bot"
        let projectedHook = try read(runtime, ["agentUserId": agent, "ownerId": owner, "row": hook])
        try require(projectedHook["ok"] as? Bool == true && (((projectedHook["data"] as? [String: Any])?["envelope"] as? String) ?? "").contains("Build bot"), "A webhook post was not delivered")
        _ = try GuguIOSInboxDelivery(row: hook, projection: projectedHook)
        cases.append("webhook_posts_are_delivered")
        var invalidRow = row; invalidRow["id"] = "new-random-placeholder"; var changed = input; changed["row"] = invalidRow
        let rejectedID = try read(runtime, changed)
        try require(rejectedID["code"] as? String == "cloud_protocol_error", "Projection invented a replacement message identity")
        cases.append("invalid_source_ID_fails_closed")
        for suffix in ["\n", "\r\n", "\u{2028}", "\u{2029}"] {
            var ending = row; ending["id"] = message + suffix; var checked = input; checked["row"] = ending
            try require(try read(runtime, checked)["code"] as? String == "cloud_protocol_error", "Line-terminated source identity was accepted")
        }
        var missingPair = row; missingPair["to_user_ids"] = NSNull(); var pairInput = input; pairInput["row"] = missingPair
        try require(try read(runtime, pairInput)["code"] as? String == "cloud_protocol_error", "Private message without exact recipient was projected as public")
        cases.append("line_terminated_machine_fields_and_missing_whisper_pair_fail_closed")
        // A failed chat turn's notice is the shared row (`disclosureRow`): a system row under the turn's stable id, saying the
        // error as the provider wrote it, its marker naming the classified reason, addressed to no one.
        let failed = UUID().uuidString.lowercased(), said = "429 Too Many Requests: rate limit exceeded"
        let noticeId = try GuguIOSStableID.strings("turn-failure", "phone", failed)
        let semaphore = DispatchSemaphore(value: 0); var failure: [String: Any]?
        try runtime.readFailureNotice(["messageId": noticeId, "agentUserId": agent, "chatId": chat, "error": said]) { failure = $0; semaphore.signal() }
        try require(semaphore.wait(timeout: .now() + 20) == .success, "Failure notice callback timed out")
        let posted = failure?["data"] as? [String: Any] ?? [:]
        try require(failure?["ok"] as? Bool == true && posted["id"] as? String == noticeId && posted["chat_id"] as? String == chat && posted["sender_user_id"] as? String == agent
            && posted["content_type"] as? String == "system" && posted["content"] as? String == said && posted["client_message_id"] as? String == "turn-failure:\(noticeId):rateLimited"
            && posted["to_user_ids"] == nil && posted["reply_to_message_id"] == nil, "A failed turn's notice is not the shared failure row: \(posted)")
        cases.append("failed_turn_notice_is_the_shared_failure_row")
        var credential = input; credential["accessToken"] = "synthetic-forbidden"
        do { _ = try read(runtime, credential); throw GuguHostFailure(code: "delivery_test_failed", message: "Native credential entered JSC projection") }
        catch let error as GuguHostFailure { try require(error.code == "invalid_args", "Credential was not rejected before projection") }
        let diagnostic = try runtime.diagnostics()
        try require(diagnostic["node"] as? Bool == false && diagnostic["engine"] as? String == "JavaScriptCore", "Projection used a Node substitute")
        cases.append("native_projection_rejects_credentials_and_runs_actual_JSC_without_Node")
        print(String(decoding: try JSONSerialization.data(withJSONObject: ["result": "pass", "kind": "actual_JSC_shared_inbox_envelope_projection_with_synthetic_rows", "cases": cases, "realCloudHTTPCalls": 0, "realModelCalls": 0, "realMessagesSent": 0, "iosAppRuns": 0], options: [.prettyPrinted, .sortedKeys]), as: UTF8.self))
    }
}
