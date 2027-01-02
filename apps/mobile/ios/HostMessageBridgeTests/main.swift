import Foundation
import CryptoKit

private func require(_ value: @autoclosure () throws -> Bool, _ text: String) throws {
    if try !value() { throw GuguHostFailure(code: "message_bridge_test_failed", message: text) }
}
private func wait(_ work: (@escaping ([String: Any]) -> Void) -> Void) throws -> [String: Any] {
    let semaphore = DispatchSemaphore(value: 0); var outcome: [String: Any]?
    work { outcome = $0; semaphore.signal() }
    try require(semaphore.wait(timeout: .now() + 10) == .success, "Native message callback timed out"); return outcome!
}
/// The built phone bundle the host runs, for the rules it shares with the other hosts.
private let phoneRules: GuguJavaScriptRuntime = {
    let asset = try! Data(contentsOf: URL(fileURLWithPath: CommandLine.arguments[2]))
    return try! GuguJavaScriptRuntime(asset: asset, expectedSHA256: SHA256.hash(data: asset).map { String(format: "%02x", $0) }.joined(), request: { _, reply in reply(["ok": false]) }, cancel: { _ in }, event: { _ in })
}()
private final class Fixture {
    let binding: GuguIOSHostBinding, context: GuguHostContext, store: GuguIOSBackendStore
    let chat = UUID().uuidString.lowercased(), source = UUID().uuidString.lowercased(), recipient = UUID().uuidString.lowercased(), thread = UUID().uuidString.lowercased()
    let attached = UUID().uuidString.lowercased(), fileChat = UUID().uuidString.lowercased()
    /// What file-download answers for the attached file; without `text` it is stored as a file, its bytes behind `url`.
    var file: [String: Any] = [:]
    var storedBytes = Data(), linkCredentials: String?
    var allowed = true, sourceMember = true, moved = false, rules = "Preserve privacy", loseACK = true, writes = 0, sendIDs: [String] = [], requestBodies: [[String: Any]] = [], messages: Set<String> = []
    var calendarAllowed = true, revokeAfterSend = false, revokeAfterHistory = false
    /// The messages messages_by_id_as can see, with their seq.
    var visible: [[String: Any]] = []
    init(_ root: URL) throws {
        let owner = UUID().uuidString.lowercased(), install = UUID().uuidString.lowercased()
        binding = .init(ownerId: owner, deviceId: "phone-\(install)-\(owner)", installationId: install)
        context = .init(ownerId: owner, installationId: install, agentUserId: UUID().uuidString.lowercased(), sessionId: UUID().uuidString.lowercased(), jobId: UUID().uuidString.lowercased(), contextEpoch: UUID().uuidString.lowercased(), runtimeInstanceId: UUID().uuidString.lowercased())
        store = try .init(root: root, binding: binding)
        _ = try store.admit("agents", id: context.agentUserId, fingerprint: "fixture-agent") { ["ownerId": owner, "deviceId": binding.deviceId, "agentUserId": context.agentUserId, "sessionId": context.sessionId, "contextEpoch": context.contextEpoch] }
        _ = try store.admit("inputs", id: context.jobId, fingerprint: "fixture") { ["agentId": context.agentUserId, "sessionId": context.sessionId, "contextEpoch": context.contextEpoch, "status": "running", "prompt": "Which fall?\n\n[sales.csv](gugu-file://\(attached))", "route": ["chatId": chat, "threadRootId": thread], "usedChatIds": [source]] }
    }
    lazy var broker = try! GuguIOSCloudBroker(configuration: .init(version: 1, supabaseUrl: "https://fixture.invalid", anonKey: "public"), credentials: { expected in
        guard self.allowed, expected == self.binding else { throw GuguHostFailure(code: "stale_context", message: "Native synthetic publication retired") }
        return .init(binding: expected, accessToken: "synthetic-native-only", expiresAt: Date().addingTimeInterval(3600))
    }, send: { request, done in
        let body = request.httpBody.flatMap { try? JSONSerialization.jsonObject(with: $0) as? [String: Any] } ?? [:], name = request.url!.lastPathComponent
        self.requestBodies.append(body); var value: Any = NSNull()
        switch name {
        case "active_users": value = [["id": self.context.agentUserId, "type": "agent", "owner_user_id": self.binding.ownerId, "device_id": self.moved ? "another-device" : self.binding.deviceId]]
        case "list_member_ids": value = body["p_chat_id"] as? String == self.source && !self.sourceMember ? [] : [["user_id": self.context.agentUserId], ["user_id": self.recipient]]
        case "chat_facts": value = [["id": self.chat, "kind": "group", "group_prompt": self.rules]]
        case "messages_by_id_as":
            let ref = body["p_id"] as! String
            value = self.visible.filter { ref.hasPrefix("#") ? "#\($0["seq"] as! Int)" == ref : ($0["id"] as! String).hasPrefix(ref) }
        case "message_history_as":
            value = [["id": UUID().uuidString.lowercased(), "sender_user_id": self.recipient, "content": "Synthetic private agent-visible history"]]
            if self.revokeAfterHistory { self.sourceMember = false }
        case "file-download": value = self.file
        case "signed":
            self.linkCredentials = request.value(forHTTPHeaderField: "Authorization") ?? request.value(forHTTPHeaderField: "apikey")
            done(self.storedBytes, HTTPURLResponse(url: request.url!, statusCode: 200, httpVersion: nil, headerFields: nil), nil); return
        case "send_message_idempotent":
            let id = body["p_message_id"] as! String; self.sendIDs.append(id)
            if self.messages.insert(id).inserted { self.writes += 1 }
            if self.revokeAfterSend { self.calendarAllowed = false }
            value = [["id": id]]
            if self.loseACK { self.loseACK = false; done(nil, nil, URLError(.networkConnectionLost)); return }
        default: break
        }
        done(try! JSONSerialization.data(withJSONObject: value, options: [.fragmentsAllowed]), HTTPURLResponse(url: request.url!, statusCode: 200, httpVersion: nil, headerFields: nil), nil)
    })
    func bridge() -> GuguIOSMessageBridge { .init(store: store, broker: broker, rules: phoneRules, check: { guard self.allowed else { throw GuguHostFailure(code: "stale_context", message: "Synthetic native context retired") } }) }
    func invoke(_ bridge: GuguIOSMessageBridge, _ name: String, _ args: [String: Any]) throws -> [String: Any] {
        try wait { bridge.invoke(context: context, name: name, args: args, authorize: { guard self.allowed, self.calendarAllowed else { throw GuguHostFailure(code: "not_granted", message: "Synthetic calendar source revoked") } }, completion: $0) }
    }
}
@main struct HostMessageBridgeTests {
    static func main() throws {
        let root = URL(fileURLWithPath: CommandLine.arguments[1]), f = try Fixture(root.appendingPathComponent("outbox")), bridge = f.bridge()
        // The reply source is a message in the turn's thread: the reply still lands on the chat's timeline.
        let replySource = UUID().uuidString.lowercased(); f.visible = [["id": replySource, "seq": 7, "thread_root_id": f.thread]]
        let args: [String: Any] = ["chat_id": f.chat, "text": "Synthetic original reply", "to_user_ids": ["user:\(f.recipient)"], "reply_to_message_id": "msg:\(replySource)"]
        // GUYI-AI/gugu-dev#1992 group rules reach the agent as an inbox notice; sending is not gated on reading them.
        var cases: [String] = []
        let golden = try GuguIOSStableID.values(["phone-message", "11111111-1111-4111-8111-111111111111", "22222222-2222-4222-8222-222222222222", "33333333-3333-4333-8333-333333333333", "中文 / quote \" and newline\n🙂", ["44444444-4444-4444-8444-444444444444"], "msg:55555555-5555-4555-8555-555555555555", false])
        try require(golden == "de434964-9179-5448-a44d-f9ad8f8d8198", "Native message identity differs from Android JSON.stringify/SHA256 vector")
        cases.append("Unicode_recipient_reply_and_boolean_stable_ID_matches_Android_golden_vector")
        let rules = try f.invoke(bridge, "message_rules", ["chat_id": f.chat]); try require(rules["ok"] as? Bool == true && f.writes == 0, "Rules read failed or wrote")
        let unknown = try f.invoke(bridge, "message_send", args)
        try require(unknown["code"] as? String == "cloud_transport_uncertain" && f.writes == 1, "Lost send ACK did not retain uncertain single effect")
        let firstID = f.sendIDs.first!, record = try f.store.record("outbox", id: firstID)
        try require(record?["status"] as? String == "pending" && (record?["body"] as? [String: Any])?["p_thread_root_id"] is NSNull, "Unknown send lost original stable ID or went into the source thread")
        // A new facade never sends automatically. Explicitly repeat the same tool.
        let reopened = f.bridge(); try require(f.sendIDs.count == 1, "Reopening outbox replayed unknown write")
        let known = try f.invoke(reopened, "message_send", args)
        try require(known["ok"] as? Bool == true && f.sendIDs == [firstID, firstID] && f.writes == 1, "Explicit retry generated another message effect")
        let cached = try f.invoke(reopened, "message_send", args)
        try require(cached["ok"] as? Bool == true && f.sendIDs.count == 2, "Completed outbox replay wrote again")
        cases.append("lost_ACK_preserves_Android_stable_ID_without_automatic_replay")
        let unsupportedStickers: [[String: Any]] = [["sticker_id": "twemoji14-1:like", "sticker_format": "image"], ["sticker_name": "Saved cat"],
                                                   ["reuse_sticker_from": "msg:\(f.source)"]]
        for fields in unsupportedStickers {
            var requested = args
            for (key, value) in fields { requested[key] = value }
            let unsupported = try f.invoke(reopened, "message_send", requested)
            try require(unsupported["code"] as? String == "unsupported_sticker" && f.sendIDs.count == 2,
                        "An unsupported sticker must not send its caption as text")
        }
        cases.append("unsupported_sticker_caption_is_not_published")
        f.sourceMember = false
        let revoked = try f.invoke(reopened, "message_send", args)
        try require(revoked["code"] as? String == "not_granted" && f.sendIDs.count == 2, "Revoked source membership leaked saved result")
        cases.append("revoked_source_membership_blocks_cached_reply_delivery")
        f.sourceMember = true
        let history = try f.invoke(reopened, "message_history", ["chat_id": f.chat])
        let data = history["data"] as? [[String: Any]]
        try require(history["ok"] as? Bool == true && data?.first?["sender_user_id"] as? String == "user:\(f.recipient)" && (data?.first?["id"] as? String)?.hasPrefix("msg:") == true, "Agent-as history lacked typed addresses")
        try require(f.requestBodies.filter { $0["p_as_user_id"] != nil }.allSatisfy { $0["p_as_user_id"] as? String == f.context.agentUserId }, "Owner JWT broadened agent-as reads")
        cases.append("history_uses_native_Agent_identity_and_returns_typed_addresses")
        f.revokeAfterHistory = true
        let lateRead = try f.invoke(reopened, "message_history", ["chat_id": f.chat])
        try require(lateRead["code"] as? String == "not_granted" && lateRead["data"] == nil, "Revocation during a history read released private data")
        f.revokeAfterHistory = false; f.sourceMember = true
        cases.append("source_revocation_during_history_read_withholds_data_after_HTTP_completion")
        f.file = ["status": "ready", "chat_id": f.fileChat, "file_name": "sales.csv", "sha256": "sum", "text": "月份,销售额", "url": "https://storage.invalid/signed"]
        let read = try f.invoke(reopened, "phone_file_read", ["file_path": "gugu-file://\(f.attached)"]), readData = read["data"] as? [String: Any]
        let readBody = f.requestBodies.last { $0["ref"] != nil }
        try require(read["ok"] as? Bool == true && readData?["text"] as? String == "月份,销售额" && Set(readData!.keys) == ["text", "sha256"], "An attached text file was not read, or its signed link reached the agent")
        try require((readBody?["ref"] as? [String: Any])?["item_id"] as? String == f.attached && readBody?["as"] as? String == f.context.agentUserId, "The file was not read as the agent")
        try require((try f.store.record("inputs", id: f.context.jobId)?["usedChatIds"] as? [String])?.contains(f.fileChat) == true, "The file's chat is missing from the task's sources")
        // A later message asks about a file it does not name: the server is asked, as the agent, and its refusal stands.
        let earlier = UUID().uuidString.lowercased()
        let later = try f.invoke(reopened, "phone_file_read", ["file_path": "gugu-file://\(earlier)"]), laterBody = f.requestBodies.last { $0["ref"] != nil }
        try require((later["data"] as? [String: Any])?["text"] as? String == "月份,销售额" && (laterBody?["ref"] as? [String: Any])?["item_id"] as? String == earlier && laterBody?["as"] as? String == f.context.agentUserId, "A file of an earlier message was not read as the agent")
        let visible = f.file; f.file = ["status": "gone"]
        let hidden = try f.invoke(reopened, "phone_file_read", ["file_path": "gugu-file://\(earlier)"])
        try require(hidden["code"] as? String == "not_granted" && hidden["data"] == nil, "A file the server refuses the agent was read")
        f.file = visible
        try require(try f.invoke(reopened, "phone_file_read", ["file_path": "/etc/hosts"])["code"] as? String == "invalid_args", "A path that is no file link was accepted")
        // "表,￥\n" as Excel writes a CSV on a Chinese computer: not UTF-8, so the server keeps it as a stored file.
        f.storedBytes = Data([0xb1, 0xed, 0x2c, 0xa3, 0xa4, 0x0a]); f.file["text"] = nil; f.file["size_bytes"] = f.storedBytes.count
        let stored = try f.invoke(reopened, "phone_file_read", ["file_path": "gugu-file://\(f.attached)"]), storedData = stored["data"] as? [String: Any]
        try require(storedData?["bytes"] as? String == f.storedBytes.base64EncodedString() && storedData?["firstBytes"] as? [Int] == [0xb1, 0xed] && Set(storedData!.keys) == ["bytes", "firstBytes", "sha256"], "A stored text file's bytes were not read, or its signed link reached the agent")
        try require(f.linkCredentials == nil, "The owner's credentials were sent to the storage link")
        try require(GuguJavaScriptRuntime.decode(f.storedBytes.base64EncodedString(), "utf-8") == nil && GuguJavaScriptRuntime.decode(f.storedBytes.base64EncodedString(), "gb18030") == "表,￥\n", "The native decoder read the wrong encoding")
        try require(GuguJavaScriptRuntime.decode(Data([0x31, 0xff, 0xff]).base64EncodedString(), "gb18030") == nil, "Bytes that are no text were decoded")
        try require(["utf-16le": [0xff, 0xfe, 0x68, 0x88], "utf-16be": [0xfe, 0xff, 0x88, 0x68]].allSatisfy { GuguJavaScriptRuntime.decode(Data($0.value as [UInt8]).base64EncodedString(), $0.key)?.hasSuffix("表") == true }, "UTF-16 was not decoded")
        f.file["size_bytes"] = (1 << 20) + 1
        let large = try f.invoke(reopened, "phone_file_read", ["file_path": "gugu-file://\(f.attached)"])
        try require(large["code"] as? String == "unsupported" && large["data"] == nil, "A file over the limit was downloaded")
        cases.append("chat_text_is_read_as_the_agent_and_no_file_the_server_refuses_it")
        f.moved = true
        let moved = try f.invoke(reopened, "message_send", args)
        try require(moved["code"] as? String == "not_granted" && f.sendIDs.count == 2, "Moved Agent identity reused old native outbox")
        f.moved = false
        cases.append("moved_cloud_Agent_cannot_reuse_old_native_message_custody")
        f.allowed = false
        let sealed = try f.invoke(reopened, "message_send", args)
        try require(sealed["ok"] as? Bool != true && f.sendIDs.count == 2, "Retired native context sent protected text")
        let contents = String(decoding: try Data(contentsOf: root.appendingPathComponent("outbox/\(f.binding.ownerId)/backend.json")), as: UTF8.self)
        try require(!contents.contains("synthetic-native-only"), "Native human credential entered outbox")
        cases.append("retired_context_is_rejected_and_credentials_are_absent_from_outbox")
        let late = try Fixture(root.appendingPathComponent("late-source-revoke")); late.loseACK = false
        let lateBridge = late.bridge(); _ = try late.invoke(lateBridge, "message_rules", ["chat_id": late.chat]); late.revokeAfterSend = true
        let withheld = try late.invoke(lateBridge, "message_send", ["chat_id": late.chat, "text": "Synthetic late revoke", "to_user_ids": ["user:\(late.recipient)"]])
        try require(withheld["code"] as? String == "not_granted" && late.writes == 1, "Late source revocation leaked result or prevented known write fixture")
        try require(try late.store.record("outbox", id: late.sendIDs.first!)?["status"] as? String == "sent", "Known message receipt was lost before post-write permission check")
        cases.append("late_source_revocation_withholds_result_but_preserves_known_write_receipt")
        // A message is named as msg:<id>, its first 8+ characters, or #<seq> (the desktop's idPrefix.ts contract).
        let refs = try Fixture(root.appendingPathComponent("message-refs")); refs.loseACK = false
        let inThread = UUID().uuidString.lowercased(), onMain = UUID().uuidString.lowercased()
        refs.visible = [["id": onMain, "seq": 19], ["id": inThread, "seq": 21, "thread_root_id": refs.thread]]
        let refsBridge = refs.bridge(); _ = try refs.invoke(refsBridge, "message_rules", ["chat_id": refs.chat])
        func sent(_ reference: String, _ text: String) throws -> [String: Any] {
            let sent = try refs.invoke(refsBridge, "message_send", ["chat_id": refs.chat, "text": text, "to_user_ids": ["user:\(refs.recipient)"], "reply_to_message_id": reference])
            try require(sent["ok"] as? Bool == true, "Reply by \(reference) was refused: \(sent)")
            return refs.requestBodies.last { $0["p_message_id"] != nil } ?? [:]
        }
        func replied(_ reference: String, _ text: String) throws -> Any? { try sent(reference, text)["p_reply_to_message_id"] }
        try require(try replied("#21", "seq of a thread reply") as? String == inThread, "#<seq> did not find a thread reply")
        try require(try replied("#19", "seq on the main timeline") as? String == onMain, "#<seq> did not find a main-timeline message")
        try require(try replied("msg:\(onMain.prefix(8))", "id prefix") as? String == onMain, "An 8-character prefix did not resolve")
        // @@@reply-thread: no screen shows a thread, so every reply goes on the chat's timeline, as on desktop: neither the
        // turn's thread nor the quoted message's thread carries over.
        try require(try sent("msg:\(onMain)", "reply to the main timeline from a thread turn")["p_thread_root_id"] is NSNull, "A reply to a main-timeline message followed the turn's thread")
        try require(try sent("msg:\(inThread)", "reply to a thread message")["p_thread_root_id"] is NSNull, "A reply to a thread message went into its thread")
        cases.append("reply_stays_on_the_chat_timeline_whatever_the_source_thread")
        let bare = try refs.invoke(refsBridge, "message_send", ["chat_id": refs.chat, "text": "bare digits", "to_user_ids": ["user:\(refs.recipient)"], "reply_to_message_id": "19"])
        try require(bare["code"] as? String == "invalid_args", "Bare digits were taken as a message reference")
        let missing = try refs.invoke(refsBridge, "message_send", ["chat_id": refs.chat, "text": "missing seq", "to_user_ids": ["user:\(refs.recipient)"], "reply_to_message_id": "#20"])
        try require(missing["code"] as? String == "invalid_args", "A seq no timeline holds was not refused")
        let historyRead = try refs.invoke(refsBridge, "message_history", ["chat_id": refs.chat])
        let historyQuery = refs.requestBodies.last { $0["p_limit"] as? Int == 20 }
        try require(historyRead["ok"] as? Bool == true && historyQuery?["p_thread_root_id"] is NSNull, "History did not read the chat's main timeline")
        cases.append("message_references_take_full_id_prefix_or_seq_on_any_timeline")
        // A reply keeps the whisper setting of the message it replies to (the desktop's resolveReplyDelivery).
        let hush = try Fixture(root.appendingPathComponent("whisper-reply")); hush.loseACK = false
        let toAgent = UUID().uuidString.lowercased(), ownWhisper = UUID().uuidString.lowercased(), betweenOthers = UUID().uuidString.lowercased()
        hush.visible = [["id": toAgent, "seq": 1, "is_whisper": true, "sender_user_id": hush.recipient, "to_user_ids": [hush.context.agentUserId]],
                        ["id": ownWhisper, "seq": 2, "is_whisper": true, "sender_user_id": hush.context.agentUserId, "to_user_ids": [hush.recipient]],
                        ["id": betweenOthers, "seq": 3, "is_whisper": true, "sender_user_id": hush.recipient, "to_user_ids": [UUID().uuidString.lowercased()]]]
        let hushBridge = hush.bridge()
        func delivered(_ text: String, _ source: String, _ extra: [String: Any]) throws -> String {
            var args: [String: Any] = ["chat_id": hush.chat, "text": text, "reply_to_message_id": "msg:\(source)"]
            args.merge(extra) { $1 }
            let sent = try hush.invoke(hushBridge, "message_send", args)
            try require(sent["ok"] as? Bool == true, "\(text) was refused: \(sent)")
            let body = hush.requestBodies.last { $0["p_message_id"] != nil } ?? [:]
            return "whisper=\(body["p_is_whisper"] as? Bool == true) to=\(body["p_to_user_ids"] as? [String] ?? [])"
        }
        let privately = "whisper=true to=\([hush.recipient])", openly = "whisper=false to=\([hush.recipient])"
        let named = try delivered("reply naming its recipient", toAgent, ["to_user_ids": ["user:\(hush.recipient)"]])
        try require(named == privately, "A reply to a whisper was sent as \(named)")
        try require(try delivered("reply naming nobody", toAgent, [:]) == privately, "A reply to a whisper naming nobody did not go back to its sender")
        try require(try delivered("reply to its own whisper", ownWhisper, [:]) == privately, "A reply to the Agent's own whisper did not go to its recipient")
        try require(try delivered("published", toAgent, ["to_user_ids": ["user:\(hush.recipient)"], "whisper": false]) == openly, "whisper: false did not publish")
        let outsider = try hush.invoke(hushBridge, "message_send", ["chat_id": hush.chat, "text": "between others", "to_user_ids": ["user:\(hush.recipient)"], "reply_to_message_id": "msg:\(betweenOthers)"])
        try require(outsider["code"] as? String == "invalid_args" && hush.writes == 4, "A reply to a whisper between others was sent: \(outsider)")
        cases.append("reply_keeps_the_whisper_setting_of_the_message_it_replies_to")
        print(String(decoding: try JSONSerialization.data(withJSONObject: ["result": "pass", "kind": "native_message_outbox_APFS_with_synthetic_agent_as_HTTP", "cases": cases, "realCloudHTTPCalls": 0, "realMessagesSent": 0, "realModelCalls": 0, "iosAppRuns": 0], options: [.prettyPrinted, .sortedKeys]), as: UTF8.self))
    }
}
