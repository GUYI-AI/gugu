import Foundation
import CoreFoundation

/// Agent-as chat reads and the Android stable-ID outbox. Its native caller must
/// guard the exact live Pi context and calendar-derived data on every callback.
/// No background replay runs when this object is constructed or a file is read.
final class GuguIOSMessageBridge {
    typealias Authorize = () throws -> Void
    private let queue = DispatchQueue(label: "app.gugu.ios.message-bridge")
    private let store: GuguIOSBackendStore
    private let broker: GuguIOSCloudBroker
    private let check: Authorize
    private let sources: GuguIOSSourceAccess
    init(store: GuguIOSBackendStore, broker: GuguIOSCloudBroker, check: @escaping Authorize) {
        self.store = store; self.broker = broker; self.check = check
        sources = GuguIOSSourceAccess(store: store, broker: broker, check: check)
    }

    /// A plain final answer to an admitted chat source uses the same guarded
    /// outbox as an explicit communication tool. Unknown sends are never replayed
    /// or replaced by another final message when a task/process finishes again.
    func finish(context: GuguHostContext, text: String, authorize: @escaping Authorize,
                completion: @escaping ([String: Any]) -> Void) {
        queue.async {
            do {
                try self.validate(context); try authorize()
                guard let input = try self.store.record("inputs", id: context.jobId) else {
                    throw Self.failure("stale_context", "Final answer has no original durable input")
                }
                guard let route = input["route"] as? [String: Any], route["kind"] as? String == "chat" else {
                    completion(["ok": true, "data": ["chatDelivery": false]]); return
                }
                let rows = try self.store.snapshot()["outbox"] as? [String: [String: Any]] ?? [:]
                var sent = false
                for row in rows.values {
                    guard let raw = row["context"] as? [String: Any] else { throw Self.failure("invalid_journal", "Outbound message context is missing") }
                    let saved = try GuguHostJournal.context(raw)
                    guard saved.jobId == context.jobId, saved.agentUserId == context.agentUserId,
                          saved.sessionId == context.sessionId, saved.contextEpoch == context.contextEpoch else { continue }
                    guard row["status"] as? String == "sent", row["receipt"] is [String: Any] else {
                        throw Self.failure("delivery_uncertain", "An original outbound message has no confirmed delivery; it will not be replaced or automatically replayed")
                    }
                    let body = row["body"] as? [String: Any]
                    if body?["p_chat_id"] as? String == route["chatId"] as? String,
                       body?["p_reply_to_message_id"] as? String == route["sourceMessageId"] as? String,
                       body?["p_is_whisper"] as? Bool == (route["whisper"] as? Bool == true) { sent = true }
                }
                let text = text.trimmingCharacters(in: .whitespacesAndNewlines)
                if sent || text == "[NO_REPLY]" { completion(["ok": true, "data": ["chatDelivery": sent]]); return }
                guard !text.isEmpty, let chat = route["chatId"] as? String, UUID(uuidString: chat) != nil,
                      let source = route["sourceMessageId"] as? String, UUID(uuidString: source) != nil,
                      let sender = route["senderUserId"] as? String, UUID(uuidString: sender) != nil else {
                    throw Self.failure("delivery_missing", "A final chat answer requires its original source and recipient")
                }
                self.invoke(context: context, name: "message_send", args: ["chat_id": chat, "text": text,
                    "to_user_ids": ["user:\(sender)"], "reply_to_message_id": "msg:\(source)",
                    "whisper": route["whisper"] as? Bool == true], authorize: authorize) { result in self.queue.async {
                        do {
                            let outbox = try self.store.snapshot()["outbox"] as? [String: [String: Any]] ?? [:]
                            let unknown = outbox.values.contains { row in
                                (row["context"] as? [String: Any])?["jobId"] as? String == context.jobId && row["status"] as? String == "pending"
                            }
                            if result["ok"] as? Bool != true, unknown {
                                throw Self.failure("delivery_uncertain", "Original chat result has no known delivery receipt; verify it before continuing")
                            }
                            completion(result)
                        } catch { completion(Self.safe(error).envelope) }
                    } }
            } catch { completion(Self.safe(error).envelope) }
        }
    }

    /// A failed chat turn says so in its chat with the notice Android and desktop post (`deliveryDisclosureMessage`),
    /// addressed to no one: not for a whisper, nor once the turn has said something in that chat. Its id is stable per
    /// turn, so posting it again after a crash is harmless.
    func discloseFailure(context: GuguHostContext, error: String?, project: @escaping ([String: Any], @escaping ([String: Any]) -> Void) throws -> Void,
                         completion: @escaping (Result<Void, Error>) -> Void) {
        queue.async {
            do {
                try self.validate(context)
                guard let input = try self.store.record("inputs", id: context.jobId), let route = input["route"] as? [String: Any],
                      route["kind"] as? String == "chat", route["whisper"] as? Bool != true, let chat = route["chatId"] as? String else { completion(.success(())); return }
                let outbox = try self.store.snapshot()["outbox"] as? [String: [String: Any]] ?? [:]
                let said = outbox.values.contains { row in
                    (row["context"] as? [String: Any])?["jobId"] as? String == context.jobId && (row["body"] as? [String: Any])?["p_chat_id"] as? String == chat && row["status"] as? String == "sent"
                }
                if said { completion(.success(())); return }
                let id = try GuguIOSStableID.strings("turn-failure", "phone", context.jobId)
                try project(["messageId": id, "agentUserId": context.agentUserId, "chatId": chat, "error": error as Any? ?? NSNull()]) { reply in self.queue.async {
                    do {
                        guard reply["ok"] as? Bool == true, let row = reply["data"] as? [String: Any], row["id"] as? String == id else {
                            throw Self.failure(reply["code"] as? String ?? "notice_invalid", reply["message"] as? String ?? "Failure notice projection is invalid")
                        }
                        try self.validate(context)
                        self.broker.perform(.postNotice(row), binding: self.store.binding) { response in self.queue.async {
                            completion(response.map { _ in () })
                        } }
                    } catch { completion(.failure(error)) }
                } }
            } catch { completion(.failure(error)) }
        }
    }

    func invoke(context: GuguHostContext, name: String, args: [String: Any], authorize: @escaping Authorize,
                completion: @escaping ([String: Any]) -> Void) {
        queue.async {
            let done: (Result<Any, Error>) -> Void = { result in self.queue.async {
                do {
                    let data = try result.get(); try self.check(); try authorize()
                    self.verifySources(context, authorize) { verified in self.queue.async {
                        do { _ = try verified.get(); try self.check(); try authorize(); completion(["ok": true, "data": data]) }
                        catch { completion(Self.safe(error).envelope) }
                    } }
                } catch { completion(Self.safe(error).envelope) }
            } }
            do {
                try self.validate(context); try authorize(); try GuguIOSCloudBroker.rejectCredentials(args)
                self.verifySources(context, authorize) { result in self.queue.async {
                    do {
                        _ = try result.get(); try authorize()
                        if name == "profile_whoami" {
                            self.perform(.activeAgent(context.agentUserId), authorize) { response in done(response.flatMap { raw in Result {
                                let identity = try Self.row(raw)
                                guard identity["owner_user_id"] as? String == context.ownerId, identity["device_id"] as? String == self.store.binding.deviceId else { throw Self.failure("not_granted", "Agent identity moved from this phone") }
                                return ["user_id": "user:\(context.agentUserId)", "session_id": "session:\(context.sessionId)", "display_name": identity["display_name"] ?? NSNull(), "gugu_number": identity["gugu_number"] ?? NSNull(), "device_id": "device:\(self.store.binding.deviceId)", "owner_user_id": "user:\(context.ownerId)"]
                            } }) }; return
                        }
                        if name == "message_conversations" {
                            guard args.isEmpty else { throw Self.failure("unsupported", "Native chat listing currently accepts no filters") }
                            self.perform(.chatList(agentId: context.agentUserId), authorize) { response in self.queue.async {
                                do {
                                    guard let rows = try response.get() as? [[String: Any]] else { throw Self.failure("cloud_protocol_error", "Agent chat listing is not an array") }
                                    for row in rows { if let chat = row["chat_id"] as? String { try self.usedChat(context, chat) } }
                                    done(.success(rows))
                                } catch { done(.failure(error)) }
                            } }; return
                        }
                        if name == "phone_file_read" { try self.readFile(context, args["file_path"] as? String ?? "", authorize, done); return }
                        guard ["message_send", "message_rules", "message_members", "message_history"].contains(name), let address = args["chat_id"] as? String else { throw Self.failure("unknown_method", "Native communication method is unavailable") }
                        self.resolveChat(address, authorize) { response in self.queue.async {
                            do {
                                let chat = try response.get()
                                if name == "message_send" { try self.send(context, chat, args, authorize, done); return }
                                self.member(chat, context.agentUserId, authorize) { membership in self.queue.async {
                                    do {
                                        _ = try membership.get()
                                        if name == "message_rules" {
                                            self.rules(chat, context.agentUserId, authorize) { response in self.queue.async {
                                                do { let text = try response.get(); try self.usedChat(context, chat); done(.success(["chat_id": chat, "rules": text])) }
                                                catch { done(.failure(error)) }
                                            } }; return
                                        }
                                        try self.usedChat(context, chat)
                                        if name == "message_members" { self.perform(.chatMembers(chatId: chat, agentId: context.agentUserId), authorize) { done($0.map { Self.typed($0) }) }; return }
                                        let limit = args["limit"] as? Int ?? 20
                                        guard (1...100).contains(limit), args["limit"] == nil || args["limit"] is Int else { throw Self.failure("invalid_args", "History limit is invalid") }
                                        if let raw = args["before_seq"], !(raw is Int) { throw Self.failure("invalid_args", "History sequence must be an integer") }
                                        self.perform(.chatHistory(chatId: chat, agentId: context.agentUserId, before: args["before_seq"] as? Int, limit: limit), authorize) { done($0.map { Self.typed($0, messages: true) }) }
                                    } catch { done(.failure(error)) }
                                } }
                            } catch { done(.failure(error)) }
                        } }
                    } catch { done(.failure(error)) }
                } }
            } catch { done(.failure(error)) }
        }
    }
    private func send(_ context: GuguHostContext, _ chat: String, _ args: [String: Any], _ authorize: @escaping Authorize, _ done: @escaping (Result<Any, Error>) -> Void) throws {
        // This host is text-only. An explicit sticker request with a caption must not quietly post just the caption.
        if ["sticker_id", "sticker_format", "sticker_name", "reuse_sticker_from"].contains(where: { args[$0] != nil }) {
            throw Self.failure("unsupported_sticker", "Native iOS Agent sticker delivery is unavailable. Nothing was sent; if appropriate, choose a plain message explicitly.")
        }
        guard let raw = args["text"] as? String, !raw.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty else { throw Self.failure("invalid_args", "Message text is required") }
        let content = raw.trimmingCharacters(in: .whitespacesAndNewlines)
        if let raw = args["to_user_ids"], !(raw is [String]) { throw Self.failure("invalid_args", "Recipients must be typed addresses") }
        messageRow(args["reply_to_message_id"], chat: chat, agentId: context.agentUserId, authorize) { replied in self.queue.async {
        do {
        // @@@reply-thread — a reply goes on the chat's timeline, never into the thread of the message it quotes: no screen
        // shows a message with thread_root_id (the desktop's gugu-im-server.mjs rule).
        let source = try replied.get()
        let reply = source?["id"] as? String
        self.resolveRecipients(args["to_user_ids"] as? [String], authorize) { response in self.queue.async {
            do {
                let recipients = try response.get()
                if let value = args["whisper"] { guard let number = value as? NSNumber, CFGetTypeID(number) == CFBooleanGetTypeID() else { throw Self.failure("invalid_args", "Whisper must be a boolean") } }
                let whisper = args["whisper"] as? Bool == true
                guard !whisper || recipients?.count == 1 else { throw Self.failure("invalid_args", "Whisper requires exactly one recipient") }
                self.perform(.chatFacts(chatId: chat, agentId: context.agentUserId), authorize) { response in self.queue.async {
                    do {
                        let facts = try Self.row(response.get())
                        if ["group", "topic"].contains(facts["kind"] as? String ?? ""), recipients?.isEmpty != false { throw Self.failure("invalid_args", "Group message requires explicit recipients") }
                        self.member(chat, context.agentUserId, authorize, recipients: recipients ?? []) { response in self.queue.async {
                            do {
                                _ = try response.get()
                                try authorize()
                                guard try self.store.record("inputs", id: context.jobId) != nil else { throw Self.failure("stale_context", "Original task input is unavailable") }
                                let id = try GuguIOSStableID.values(["phone-message", context.agentUserId, context.jobId, chat, content, recipients as Any? ?? NSNull(), args["reply_to_message_id"] as Any? ?? NSNull(), whisper])
                                let body: [String: Any] = ["p_message_id": id, "p_chat_id": chat, "p_sender_user_id": context.agentUserId, "p_to_user_ids": recipients as Any? ?? NSNull(), "p_content": content, "p_content_type": "text", "p_reply_to_message_id": reply as Any? ?? NSNull(), "p_thread_root_id": NSNull(), "p_is_thread_root": false, "p_is_whisper": whisper]
                                let fingerprint = try GuguHostJournal.digest(body)
                                let saved = try self.store.admit("outbox", id: id, fingerprint: fingerprint) { ["status": "pending", "context": try GuguHostJournal.object(context), "body": body] }
                                if saved["status"] as? String == "revoked" { throw Self.failure("not_granted", "Original message source authorization was revoked") }
                                if let receipt = saved["receipt"] as? [String: Any] { done(.success(receipt)); return }
                                self.verifySources(context, authorize) { response in self.queue.async {
                                    do {
                                        _ = try response.get(); try authorize()
                                        // Preserve a known write receipt in its original
                                        // custody before the outer post-write data guard.
                                        self.broker.perform(.sendMessage(body), binding: self.store.binding) { response in self.queue.async {
                                            do {
                                                let row = try Self.row(response.get())
                                                guard row["id"] as? String == id else { throw Self.failure("cloud_protocol_error", "Message receipt differs from original stable ID") }
                                                let receipt: [String: Any] = ["ok": true, "message_id": "msg:\(id)", "chat_id": chat, "message": ["id": id]]
                                                try self.store.update("outbox", id: id) { $0["status"] = "sent"; $0["receipt"] = receipt }; done(.success(receipt))
                                            } catch { done(.failure(error)) }
                                        } }
                                    } catch {
                                        if ["not_granted", "os_permission"].contains(Self.safe(error).code) { try? self.store.update("outbox", id: id) { $0["status"] = "revoked" } }
                                        done(.failure(error))
                                    }
                                } }
                            } catch { done(.failure(error)) }
                        } }
                    } catch { done(.failure(error)) }
                } }
            } catch { done(.failure(error)) }
        } }
        } catch { done(.failure(error)) }
        } }
    }
    /// The message a reference names in this chat, among what this agent may read: its row (id, thread_root_id, ...).
    /// The same contract as the desktop's idPrefix.ts: `msg:<id>`, its first 8+ characters, or `#<seq>`, one
    /// messages_by_id_as read among the messages the agent can read in this chat. Bare digits are not a seq: eight of them
    /// already read as an id prefix.
    private func messageRow(_ value: Any?, chat: String, agentId: String, _ authorize: @escaping Authorize, _ done: @escaping (Result<[String: Any]?, Error>) -> Void) {
        guard let value else { done(.success(nil)); return }
        guard let raw = value as? String else { done(.failure(Self.failure("invalid_args", "A message reference is msg:<id>, its first 8+ characters, or #<seq>"))); return }
        let written = raw.trimmingCharacters(in: .whitespaces), ref = written.hasPrefix("msg:") ? String(written.dropFirst(4)) : written
        guard written.hasPrefix("msg:") || !written.contains(":") else { done(.failure(Self.failure("invalid_args", "A message reference is msg:<id>, its first 8+ characters, or #<seq>"))); return }
        perform(.messagesById(chatId: chat, agentId: agentId, ref: ref), authorize) { response in self.queue.async {
            do {
                var rows: [String: [String: Any]] = [:]
                for row in (try response.get() as? [[String: Any]]) ?? [] { if let id = row["id"] as? String { rows[id] = row } }
                if ref.hasPrefix("#") {
                    guard let found = rows.first, rows.count == 1 else { throw Self.failure("invalid_args", "No message \(ref) you can read in this chat; message_history lists messages with their seq") }
                    done(.success(found.value)); return
                }
                let exact = rows.keys.first { $0.lowercased() == ref.lowercased() }
                let matches = exact.map { [$0] } ?? rows.keys.filter { $0.lowercased().hasPrefix(ref.lowercased()) }.sorted()
                if matches.count == 1 { done(.success(rows[matches[0]])); return }
                if matches.isEmpty { throw Self.failure("invalid_args", "No message matches msg:\(ref) in this chat; message_history lists message ids") }
                throw Self.failure("invalid_args", "msg:\(ref) matches \(matches.count) messages: \(matches.prefix(10).map { "msg:\($0)" }.joined(separator: ", ")). Pass a longer prefix or the full id")
            } catch { done(.failure(error)) }
        } }
    }
    /// The text of a file the message being answered names; no other file is read, whatever link the agent gives.
    private func readFile(_ context: GuguHostContext, _ link: String, _ authorize: @escaping Authorize, _ done: @escaping (Result<Any, Error>) -> Void) throws {
        let prefix = "gugu-file://"
        guard link.hasPrefix(prefix), UUID(uuidString: String(link.dropFirst(prefix.count))) != nil,
              let prompt = try store.record("inputs", id: context.jobId)?["prompt"] as? String, prompt.contains(link) else {
            throw Self.failure("not_granted", "Only a file attached to the message you are answering can be read, by its gugu-file:// link")
        }
        perform(.readFile(itemId: String(link.dropFirst(prefix.count)), agentId: context.agentUserId), authorize) { response in self.queue.async {
            do {
                let file = try response.get() as? [String: Any] ?? [:]
                guard file["status"] as? String == "ready", let chat = file["chat_id"] as? String else { throw Self.failure("not_granted", "This file is deleted or not visible") }
                try self.usedChat(context, chat)
                let sha256 = file["sha256"] ?? NSNull()
                if let text = file["text"] as? String { done(.success(["text": text, "sha256": sha256])); return }
                guard let size = file["size_bytes"] as? Int, size <= 1 << 20, let link = file["url"] as? String else { throw Self.failure("unsupported", "This phone tool reads text files of up to 1 MB") }
                self.broker.storedBytes(link) { stored in self.queue.async {
                    do {
                        try self.check(); try authorize()
                        let bytes = try stored.get()
                        guard bytes.count == size else { throw Self.failure("file_changed", "The file changed while it was read") }
                        done(.success(["bytes": bytes.base64EncodedString(), "firstBytes": bytes.prefix(2).map(Int.init), "sha256": sha256]))
                    } catch { done(.failure(error)) }
                } }
            } catch { done(.failure(error)) }
        } }
    }
    private func validate(_ context: GuguHostContext) throws {
        try check()
        guard context.ownerId == store.binding.ownerId, context.installationId == store.binding.installationId,
              let input = try store.record("inputs", id: context.jobId), input["agentId"] as? String == context.agentUserId,
              input["sessionId"] as? String == context.sessionId, input["contextEpoch"] as? String == context.contextEpoch else { throw Self.failure("stale_context", "Communication context differs from native admitted input") }
    }
    private func verifySources(_ context: GuguHostContext, _ authorize: @escaping Authorize, _ done: @escaping (Result<Void, Error>) -> Void) {
        do {
            try validate(context); try authorize()
            sources.authorize(context) { response in self.queue.async {
                do { _ = try response.get(); try authorize(); done(.success(())) }
                catch { done(.failure(error)) }
            } }
        } catch { done(.failure(error)) }
    }
    private func usedChat(_ context: GuguHostContext, _ chat: String) throws {
        try sources.includeChat(chat, context: context)
    }
    private func member(_ chat: String, _ agent: String, _ authorize: @escaping Authorize, recipients: [String] = [], _ done: @escaping (Result<Void, Error>) -> Void) {
        perform(.chatMembers(chatId: chat, agentId: agent), authorize) { response in done(response.flatMap { raw in Result {
            guard let members = raw as? [[String: Any]], members.contains(where: { $0["user_id"] as? String == agent }), recipients.allSatisfy({ id in members.contains { $0["user_id"] as? String == id } }) else { throw Self.failure("not_granted", "Agent or recipient is no longer a member of this chat") }
        } }) }
    }
    private func rules(_ chat: String, _ agent: String, _ authorize: @escaping Authorize, _ done: @escaping (Result<String, Error>) -> Void) {
        perform(.chatFacts(chatId: chat, agentId: agent), authorize) { response in self.queue.async {
            do {
                let facts = try Self.row(response.get()), own = facts["group_prompt"] as? String ?? ""
                if !own.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty { done(.success(own)); return }
                if facts["kind"] as? String == "topic", let source = facts["source_chat_id"] as? String {
                    self.perform(.chatFacts(chatId: source, agentId: agent), authorize) { response in done(response.flatMap { raw in Result { try Self.row(raw)["group_prompt"] as? String ?? "" } }) }; return
                }; done(.success(""))
            } catch { done(.failure(error)) }
        } }
    }
    private func resolveChat(_ raw: String, _ authorize: @escaping Authorize, _ done: @escaping (Result<String, Error>) -> Void) {
        if UUID(uuidString: raw) != nil { done(.success(raw)); return }
        perform(.resolveChat(raw), authorize) { response in done(response.flatMap { raw in Result { try Self.uuid(Self.row(raw)["id"] as? String ?? "") } }) }
    }
    private func resolveRecipients(_ raw: [String]?, _ authorize: @escaping Authorize, _ done: @escaping (Result<[String]?, Error>) -> Void) {
        guard let raw else { done(.success(nil)); return }; var values: [String] = []
        func next(_ index: Int) {
            guard index < raw.count else { done(.success(values)); return }
            do {
                let address = raw[index]
                if address.hasPrefix("user:") { values.append(try Self.uuid(address, prefix: "user:")); next(index + 1); return }
                if address.hasPrefix("session:") {
                    let session = try Self.uuid(address, prefix: "session:"), rows = try store.snapshot()["agents"] as? [String: [String: Any]] ?? [:]
                    guard let agent = rows.values.first(where: { $0["sessionId"] as? String == session })?["agentUserId"] as? String else { throw Self.failure("not_granted", "Session recipient is not on this phone") }
                    values.append(agent); next(index + 1); return
                }
                guard address.hasPrefix("gugu:") else { throw Self.failure("invalid_args", "Recipient requires a typed address") }
                perform(.resolveUser(String(address.dropFirst(5))), authorize) { response in self.queue.async {
                    do { values.append(try Self.uuid(Self.row(response.get())["id"] as? String ?? "")); next(index + 1) } catch { done(.failure(error)) }
                } }
            } catch { done(.failure(error)) }
        }; next(0)
    }
    private func perform(_ operation: GuguIOSCloudOperation, _ authorize: @escaping Authorize, _ done: @escaping (Result<Any, Error>) -> Void) {
        do { try check(); try authorize() } catch { done(.failure(error)); return }
        broker.perform(operation, binding: store.binding) { response in self.queue.async {
            do { try self.check(); try authorize(); done(.success(try response.get())) } catch { done(.failure(error)) }
        } }
    }
    private static func row(_ raw: Any) throws -> [String: Any] {
        guard let row = (raw as? [[String: Any]])?.first ?? raw as? [String: Any] else { throw failure("cloud_protocol_error", "Cloud operation returned no row") }; return row
    }
    private static func typed(_ raw: Any, messages: Bool = false) -> Any {
        if let rows = raw as? [Any] { return rows.map { typed($0, messages: messages) } }
        guard let row = raw as? [String: Any] else { return raw }
        var value: [String: Any] = [:]
        for (key, item) in row {
            if let id = item as? String, !id.contains(":"), ["user_id", "sender_user_id", "owner_user_id", "creator_user_id", "agent_user_id", "reply_to_sender_user_id"].contains(key) { value[key] = "user:\(id)" }
            else if let id = item as? String, !id.contains(":"), ["message_id", "reply_to_message_id", "thread_root_id", "source_message_id"].contains(key) || (messages && key == "id") { value[key] = "msg:\(id)" }
            else if key == "to_user_ids", let ids = item as? [String] { value[key] = ids.map { $0.contains(":") ? $0 : "user:\($0)" } }
            else { value[key] = typed(item) }
        }; return value
    }
    private static func uuid(_ raw: String, prefix: String = "") throws -> String {
        let value = !prefix.isEmpty && raw.hasPrefix(prefix) ? String(raw.dropFirst(prefix.count)) : raw
        guard UUID(uuidString: value) != nil else { throw failure("invalid_args", "Expected a registered UUID address") }; return value
    }
    private static func failure(_ code: String, _ text: String) -> GuguHostFailure { .init(code: code, message: text) }
    private static func safe(_ error: Error) -> GuguHostFailure { error as? GuguHostFailure ?? failure("message_failed", "Native communication failed") }
}
