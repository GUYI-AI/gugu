import Foundation

/// Native-only result of the shared JSC envelope projection. It binds the
/// projection back to the picked authoritative inbox row before admission.
struct GuguIOSInboxDelivery {
    let sourceMessageId: String
    let chatId: String
    let prompt: String
    let route: [String: Any]
    /// GUYI-AI/gugu-dev#1992 Set on the server's group-rules notice: kept under this key for the agent's next turn,
    /// never a turn of its own.
    let deferKey: String?

    init(row: [String: Any], projection: [String: Any]) throws {
        func fail() -> GuguHostFailure { .init(code: "cloud_protocol_error", message: "Projected inbox identity differs from its authoritative source") }
        guard projection["ok"] as? Bool == true, let value = projection["data"] as? [String: Any],
              let id = row["id"] as? String, UUID(uuidString: id) != nil,
              let chat = row["chat_id"] as? String, UUID(uuidString: chat) != nil,
              value["sourceMessageId"] as? String == id, value["chatId"] as? String == chat,
              let seq = row["seq"] as? Int, seq > 0, value["seq"] as? Int == seq,
              let prompt = value["envelope"] as? String, !prompt.isEmpty,
              let route = value["route"] as? [String: Any], route["kind"] as? String == "chat",
              route["sourceMessageId"] as? String == id, route["chatId"] as? String == chat,
              ["text", "system"].contains(row["content_type"] as? String ?? ""),
              row["file_item_id"] is NSNull, row["file_blob_id"] is NSNull else { throw fail() }
        let sender = row["sender_user_id"] as? String
        let thread = row["thread_root_id"] as? String ?? (row["is_thread_root"] as? Bool == true ? id : nil)
        guard route["senderUserId"] as? String == sender, route["threadRootId"] as? String == thread,
              route["whisper"] as? Bool == (row["is_whisper"] as? Bool == true) else { throw fail() }
        var deferKey: String?
        if let key = value["deferKey"] as? String {
            guard key == "host:group-rules:\(chat)", row["content_type"] as? String == "system", sender == nil else { throw fail() }
            deferKey = key
        }
        self.sourceMessageId = id; self.chatId = chat; self.prompt = prompt; self.route = route; self.deferKey = deferKey
    }
}
