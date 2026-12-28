import Foundation

/// Only existing public cloud operations. No schema, RPC name or URL is supplied
/// by a renderer/tool call. Model credentials have a separate native-only path.
enum GuguIOSCloudOperation {
    case registerDevice([String: Any])
    case heartbeat(instanceId: String)
    case readDevice
    case withdrawDevice([String: Any])
    case activeAgent(String)
    case startProvision(operationId: String, provisionId: String, displayName: String, modelId: String, locale: String?)
    case readProvision(String)
    case claimProvision(operationId: String, retryProvisionId: String?)
    case prepareProvision([String: Any])
    case readCommand(String)
    case settleProvision(String)
    case completeProvision(String)
    case pendingCommands(perAgent: Int)
    case recoverCommands
    case claimCommand(id: String, claimToken: String, instanceId: String, at: String)
    case recheckCommand(id: String, claimToken: String)
    case completeCommand(id: String, claimToken: String, result: [String: Any], at: String)
    case failCommand(id: String, claimToken: String, message: String, at: String)
    case inbox(agentId: String, chatId: String?, afterSeq: Int?, scanAfter: [String: Any]?, scanFence: Int?)
    case markRead(agentId: String, chatId: String, messageId: String)
    case runtimeState([String: Any])
    case modelSelection(agentId: String, modelId: String)
    case sendMessage([String: Any])
    /// A failed turn's notice (`deliveryDisclosureMessage`'s row): a system row under a stable id; a second post is a no-op.
    case postNotice([String: Any])
    case birthGroup(String)
    case joinBirthGroup(chatId: String, agentId: String)
    /// The two below serve `joinBirthGroup` on a server without the sandbox rule.
    case sandboxRuleRequired
    case joinBirthGroupBeforeRule(chatId: String, agentId: String)
    case resolveChat(String)
    case resolveUser(String)
    case chatFacts(chatId: String, agentId: String)
    case chatMembers(chatId: String, agentId: String)
    case chatList(agentId: String)
    case chatHistory(chatId: String, agentId: String, before: Int?, limit: Int)
    /// A folder file as the agent reads it now; a text file's answer carries its text.
    case readFile(itemId: String, agentId: String)
    /// The messages of a chat the agent can read named by `ref`: 8+ leading characters of an id, or `#<seq>` (any timeline).
    case messagesById(chatId: String, agentId: String, ref: String)
}

private final class GuguIOSBrokerRedirects: NSObject, URLSessionTaskDelegate {
    func urlSession(_ session: URLSession, task: URLSessionTask, willPerformHTTPRedirection response: HTTPURLResponse,
                    newRequest request: URLRequest, completionHandler: @escaping (URLRequest?) -> Void) { completionHandler(nil) }
}

final class GuguIOSCloudBroker {
    // Only the owner-bound presence projection consumes PostgREST errors.
    // Other operations, including model access, keep their opaque HTTP failure.
    struct RuntimeStateRejection: Error { let body: [String: Any] }
    private static let runtimeStatePath = "rest/v1/rpc/set_agent_runtime_state"
    typealias Credentials = (GuguIOSHostBinding) throws -> GuguIOSOwnerCredentials
    typealias Send = (URLRequest, @escaping (Data?, URLResponse?, Error?) -> Void) -> Void
    private let root: URL
    private let anonKey: String
    private let credentials: Credentials
    private let send: Send
    private let redirects: GuguIOSBrokerRedirects?
    private let session: URLSession?
    private let capabilityLock = NSLock()
    private var capabilities: [String]?

    init(configuration: GuguIOSBackendConfiguration, credentials: @escaping Credentials, send: Send? = nil) throws {
        root = try configuration.baseURL(); anonKey = configuration.anonKey; self.credentials = credentials
        if let send { self.send = send; redirects = nil; session = nil }
        else {
            let redirects = GuguIOSBrokerRedirects(), config = URLSessionConfiguration.ephemeral
            config.httpCookieStorage = nil; config.urlCache = nil; config.requestCachePolicy = .reloadIgnoringLocalCacheData
            config.timeoutIntervalForRequest = 30; config.timeoutIntervalForResource = 45
            let session = URLSession(configuration: config, delegate: redirects, delegateQueue: nil)
            self.session = session; self.redirects = redirects
            self.send = { request, done in session.dataTask(with: request, completionHandler: done).resume() }
        }
    }

    func perform(_ operation: GuguIOSCloudOperation, binding: GuguIOSHostBinding,
                 completion: @escaping (Result<Any, Error>) -> Void) {
        do {
            let spec = try specification(operation, binding: binding)
            try Self.rejectCredentials(spec.body)
            request(binding: binding, path: spec.path, method: spec.method, schema: spec.schema,
                    query: spec.query, body: spec.body, prefer: spec.prefer) { result in
                guard case .joinBirthGroup(let chat, let agent) = operation, Self.missingFunction(result) else { completion(result); return }
                // @@@server-without-sandbox-rule (packages/core/src/cloud/groupAdmin.ts): only the rule's function without
                // arguments says the server has no rule; then the agent joins as it did before it.
                self.perform(.sandboxRuleRequired, binding: binding) { probe in
                    guard Self.missingFunction(probe) else { completion(result); return }
                    self.perform(.joinBirthGroupBeforeRule(chatId: chat, agentId: agent), binding: binding, completion: completion)
                }
            }
        } catch { completion(.failure(error)) }
    }

    private static func missingFunction(_ result: Result<Any, Error>) -> Bool {
        if case .failure(let error) = result { return (error as? GuguHostFailure)?.missingFunction == true }
        return false
    }

    /// The bytes behind the signed link of a stored file. The link is the permission: the owner's credentials are not sent along.
    func storedBytes(_ link: String, completion: @escaping (Result<Data, Error>) -> Void) {
        guard let url = URL(string: link), url.scheme == "https" || url.scheme == root.scheme else { completion(.failure(Self.failure("cloud_protocol_error", "The file has no usable link"))); return }
        send(URLRequest(url: url, timeoutInterval: 30)) { bytes, response, _ in
            guard (response as? HTTPURLResponse)?.statusCode == 200, let bytes else { completion(.failure(Self.failure("cloud_transport_uncertain", "The file could not be downloaded"))); return }
            completion(.success(bytes))
        }
    }

    /// Internal model-access transport; its credential-bearing result must never
    /// be returned to the generic host-call adapter or written to the journal.
    func modelAccess(binding: GuguIOSHostBinding, body: [String: Any], completion: @escaping (Result<Any, Error>) -> Void) {
        guard let action = body["action"] as? String, ["catalog", "issue", "renew", "checkpoint", "revoke"].contains(action) else {
            completion(.failure(Self.noEffect(Self.failure("invalid_args", "Unknown model access operation")))); return
        }
        platformModels { answer in
            switch answer {
            case .failure(let error): completion(.failure(Self.noEffect(error)))
            case .success:
                self.request(binding: binding, path: "functions/v1/model-access", method: "POST", schema: nil, query: [], body: body, prefer: nil, completion: completion)
            }
        }
    }

    /// Succeeds only where capabilities() offers platform_models; the lease model asks this before it records an issue.
    func platformModels(completion: @escaping (Result<Void, Error>) -> Void) {
        offered("platform_models") { answer in
            completion(answer.flatMap { $0 ? .success(()) : .failure(Self.failure("platform_models_unavailable", "This installation offers no official models")) })
        }
    }

    /// Official services run only where the installation names them in capabilities() (the answer the app reads too).
    /// One answer per broker; a failed read lets the next call ask again.
    private func offered(_ name: String, completion: @escaping (Result<Bool, Error>) -> Void) {
        capabilityLock.lock(); let known = capabilities; capabilityLock.unlock()
        if let known { completion(.success(known.contains(name))); return }
        struct Answer: Decodable { let release: String; let capabilities: [String] }
        var request = URLRequest(url: root.appendingPathComponent("rest/v1/rpc/capabilities"))
        request.httpMethod = "POST"; request.httpBody = Data("{}".utf8); request.timeoutInterval = 15
        request.setValue("application/json", forHTTPHeaderField: "Content-Type")
        request.setValue(anonKey, forHTTPHeaderField: "apikey")
        request.setValue("Bearer " + anonKey, forHTTPHeaderField: "Authorization")
        send(request) { bytes, response, error in
            guard error == nil, let response = response as? HTTPURLResponse, response.statusCode == 200, let bytes,
                  let answer = try? JSONDecoder().decode(Answer.self, from: bytes) else {
                completion(.failure(Self.failure("capabilities_unavailable", "Installation capabilities are unavailable"))); return
            }
            self.capabilityLock.lock(); self.capabilities = answer.capabilities; self.capabilityLock.unlock()
            completion(.success(answer.capabilities.contains(name)))
        }
    }

    private func request(binding: GuguIOSHostBinding, path: String, method: String, schema: String?,
                         query: [URLQueryItem], body: [String: Any]?, prefer: String?,
                         completion: @escaping (Result<Any, Error>) -> Void) {
        do {
            try binding.validate()
            let ticket = try credentials(binding)
            guard ticket.binding == binding, ticket.expiresAt > Date(), !ticket.accessToken.isEmpty,
                  !ticket.accessToken.contains("\r"), !ticket.accessToken.contains("\n") else { throw Self.failure("auth_unavailable", "Native owner credentials are unavailable") }
            var components = URLComponents(url: root.appendingPathComponent(path), resolvingAgainstBaseURL: false)!
            if !query.isEmpty { components.queryItems = query }
            guard let url = components.url else { throw Self.failure("invalid_args", "Cannot encode cloud operation") }
            var request = URLRequest(url: url)
            request.httpMethod = method; request.timeoutInterval = 30
            request.setValue(anonKey, forHTTPHeaderField: "apikey")
            request.setValue("Bearer \(ticket.accessToken)", forHTTPHeaderField: "Authorization")
            request.setValue("application/json", forHTTPHeaderField: "Content-Type")
            if let schema { request.setValue(schema, forHTTPHeaderField: method == "GET" ? "Accept-Profile" : "Content-Profile") }
            if let prefer { request.setValue(prefer, forHTTPHeaderField: "Prefer") }
            if let body { request.httpBody = try JSONSerialization.data(withJSONObject: body, options: [.sortedKeys, .withoutEscapingSlashes]) }
            let sentAt = Date()
            send(request) { bytes, response, error in
                GuguServerClock.shared.observe(date: (response as? HTTPURLResponse)?.value(forHTTPHeaderField: "Date"), sentAt: sentAt, receivedAt: Date())
                do {
                    // Native publication is checked again before any data leaves
                    // the broker, including same-owner token rotation/retirement.
                    let current = try self.credentials(binding)
                    guard current.binding == binding, current.accessToken == ticket.accessToken, current.expiresAt > Date() else {
                        throw Self.failure("stale_context", "Native owner credentials changed during cloud operation")
                    }
                    if let error {
                        var failure = Self.failure("cloud_transport_uncertain", "Cloud request did not return a known result")
                        failure.noEffect = Self.unconnected.contains((error as? URLError)?.code ?? .unknown)
                        throw failure
                    }
                    guard let response = response as? HTTPURLResponse, (200..<300).contains(response.statusCode) else {
                        if path == Self.runtimeStatePath, response is HTTPURLResponse, let bytes,
                           let body = try? JSONSerialization.jsonObject(with: bytes) as? [String: Any], body["message"] is String {
                            throw RuntimeStateRejection(body: body)
                        }
                        let status = (response as? HTTPURLResponse)?.statusCode ?? 0
                        var failure = Self.failure("cloud_http_error", "Cloud HTTP status \(status)")
                        failure.noEffect = (400..<500).contains(status)
                        failure.missingFunction = bytes.flatMap { try? JSONSerialization.jsonObject(with: $0) as? [String: Any] }?["code"] as? String == "PGRST202"
                        throw failure
                    }
                    guard let bytes, !bytes.isEmpty else { completion(.success(NSNull())); return }
                    let value: Any
                    do { value = try JSONSerialization.jsonObject(with: bytes, options: [.fragmentsAllowed]) }
                    catch { throw Self.failure("cloud_protocol_error", "Cloud response is not valid JSON") }
                    completion(.success(value))
                } catch { completion(.failure(error)) }
            }
        } catch { completion(.failure(Self.noEffect(error))) }
    }

    /// URLSession errors raised before any connection carried the request.
    private static let unconnected: Set<URLError.Code> = [.cannotFindHost, .dnsLookupFailed, .cannotConnectToHost, .notConnectedToInternet,
                                                         .secureConnectionFailed, .appTransportSecurityRequiresSecureConnection, .badURL, .unsupportedURL]
    /// A failure raised before `send`: nothing left the phone.
    static func noEffect(_ error: Error) -> Error {
        guard var failure = error as? GuguHostFailure else { return error }
        failure.noEffect = true; return failure
    }

    private struct Spec {
        let path: String
        var method = "POST"
        var schema: String? = "identity"
        var body: [String: Any]? = nil
        var query: [URLQueryItem] = []
        var prefer: String? = nil
    }
    private func specification(_ operation: GuguIOSCloudOperation, binding b: GuguIOSHostBinding) throws -> Spec {
        func rpc(_ name: String, _ body: [String: Any], schema: String = "identity") -> Spec {
            Spec(path: "rest/v1/rpc/\(name)", schema: schema, body: body)
        }
        func read(_ table: String, _ fields: String, _ filters: [(String, String)]) -> Spec {
            Spec(path: "rest/v1/\(table)", method: "GET", query: [URLQueryItem(name: "select", value: fields)] + filters.map { URLQueryItem(name: $0.0, value: "eq.\($0.1)") })
        }
        func id(_ value: String) throws -> String {
            guard UUID(uuidString: value) != nil else { throw Self.failure("invalid_args", "Cloud identity must be a UUID") }; return value
        }
        switch operation {
        case .registerDevice(let row):
            guard row["device_id"] as? String == b.deviceId, row["user_id"] as? String == b.ownerId else { throw Self.failure("stale_context", "Device registration differs from native binding") }
            return Spec(path: "rest/v1/gugu_devices", body: row, query: [.init(name: "on_conflict", value: "device_id")], prefer: "resolution=merge-duplicates,return=representation")
        case .readDevice: return read("gugu_devices", "device_id,user_id,capabilities", [("device_id", b.deviceId), ("user_id", b.ownerId)])
        case .withdrawDevice(let capabilities):
            return Spec(path: "rest/v1/gugu_devices", method: "PATCH", body: ["capabilities": capabilities, "updated_at": ISO8601DateFormatter().string(from: Date())],
                query: [.init(name: "device_id", value: "eq.\(b.deviceId)"), .init(name: "user_id", value: "eq.\(b.ownerId)"), .init(name: "select", value: "device_id")], prefer: "return=representation")
        case .heartbeat(let instance): return rpc("runtime_instance_heartbeat", ["p_instance_id": try id(instance), "p_device_id": b.deviceId])
        case .activeAgent(let agent): return read("active_users", "id,type,owner_user_id,device_id,display_name,gugu_number,desired_status", [("id", try id(agent)), ("owner_user_id", b.ownerId), ("device_id", b.deviceId), ("type", "agent")])
        case .startProvision(let operation, let provision, let name, let model, let locale):
            let member: [String: Any] = ["provision_id": try id(provision), "member_key": "single", "display_name": name, "agent_type": "pi", "inherit_memory": false, "history_import_required": false]
            var blueprint: [String: Any] = ["kind": "single", "concurrency_limit": 1, "members": [member]]
            if let locale { blueprint["locale"] = locale }
            return rpc("start_agent_provision_operation", ["p_operation_id": try id(operation), "p_device_id": b.deviceId,
                "p_blueprint": blueprint, "p_memory_content": NSNull(),
                "p_initial_message": NSNull(), "p_model": "platform:\(model)", "p_effort": NSNull(), "p_permission_mode": NSNull()])
        case .readProvision(let value): return read("agent_provisions", "*", [("id", try id(value))])
        case .claimProvision(let operation, let retry): return rpc("claim_provision_slots", ["p_operation_id": try id(operation), "p_limit": 1, "p_retry_provision_ids": try retry.map { [try id($0)] } as Any? ?? NSNull()])
        case .prepareProvision(let row):
            guard row["device_id"] as? String == b.deviceId else { throw Self.failure("stale_context", "Provision targets another device") }
            var args: [String: Any] = [:]
            for key in ["id", "operation_id", "member_key", "device_id", "display_name", "agent_type", "project_path", "avatar", "special_focus", "initial_message_id", "initial_message_text"] {
                args["p_\(key == "id" ? "provision_id" : key)"] = row[key] ?? NSNull()
            }
            return rpc("prepare_agent_provision", args)
        case .readCommand(let value): return read("gugu_device_commands", "*", [("id", try id(value)), ("device_id", b.deviceId)])
        case .settleProvision(let value): return rpc("settle_agent_provision_terminal", ["p_provision_id": try id(value)])
        case .completeProvision(let value): return rpc("complete_agent_provision", ["p_provision_id": try id(value)])
        case .pendingCommands(let count):
            guard count > 0 else { throw Self.failure("invalid_args", "Invalid command batch") }
            return rpc("fetch_fair_pending_device_commands", ["p_device_id": b.deviceId, "p_per_agent": count])
        case .recoverCommands: return rpc("recover_orphaned_device_commands", ["p_device_id": b.deviceId])
        case .claimCommand(let command, let token, let instance, let at):
            return Spec(path: "rest/v1/gugu_device_commands", method: "PATCH", body: ["status": "running", "claimed_at": at, "claim_token": try id(token), "claimed_by": try id(instance)],
                query: [.init(name: "id", value: "eq.\(try id(command))"), .init(name: "device_id", value: "eq.\(b.deviceId)"), .init(name: "status", value: "eq.pending"), .init(name: "select", value: "id,claim_token")], prefer: "return=representation")
        case .recheckCommand(let command, let token): return rpc("recheck_device_command_execution", ["p_id": try id(command), "p_claim_token": try id(token)])
        case .completeCommand(let command, let token, let result, let at):
            return Spec(path: "rest/v1/gugu_device_commands", method: "PATCH", body: ["status": "done", "result": result, "completed_at": at, "error": NSNull(), "claim_token": NSNull()],
                query: [.init(name: "id", value: "eq.\(try id(command))"), .init(name: "device_id", value: "eq.\(b.deviceId)"), .init(name: "claim_token", value: "eq.\(try id(token))"), .init(name: "status", value: "eq.running"), .init(name: "select", value: "id")], prefer: "return=representation")
        case .failCommand(let command, let token, let message, let at):
            return Spec(path: "rest/v1/gugu_device_commands", method: "PATCH", body: ["status": "error", "error": message, "completed_at": at, "claim_token": NSNull()],
                query: [.init(name: "id", value: "eq.\(try id(command))"), .init(name: "device_id", value: "eq.\(b.deviceId)"), .init(name: "claim_token", value: "eq.\(try id(token))"), .init(name: "status", value: "eq.running"), .init(name: "select", value: "id")], prefer: "return=representation")
        case .inbox(let agent, let chat, let seq, let scan, let fence):
            return rpc("pull_agent_inbox_v2", ["p_agent_user_id": try id(agent), "p_chat_id": try chat.map(id) as Any? ?? NSNull(), "p_after_seq": seq as Any? ?? NSNull(), "p_limit": 80, "p_scan_after": scan as Any? ?? NSNull(), "p_scan_max_ingest_seq": fence as Any? ?? NSNull()])
        case .markRead(let agent, let chat, let message): return rpc("mark_read_on_deliver", ["p_user_id": try id(agent), "p_chat_id": try id(chat), "p_message_id": try id(message)])
        case .runtimeState(let body): return Spec(path: Self.runtimeStatePath, body: body)
        case .modelSelection(let agent, let model): return rpc("report_agent_model_selection", ["p_agent_user_id": try id(agent), "p_applied": ["source": "platform", "modelId": model], "p_error": NSNull()])
        case .sendMessage(let body): return rpc("send_message_idempotent", body, schema: "chat")
        case .postNotice(let row):
            guard row["content_type"] as? String == "system", let notice = row["id"] as? String, let chat = row["chat_id"] as? String, let sender = row["sender_user_id"] as? String else {
                throw Self.failure("invalid_args", "A failure notice is a system row with its id, chat and sender")
            }
            _ = try [notice, chat, sender].map(id)
            return Spec(path: "rest/v1/messages", schema: "chat", body: row, query: [.init(name: "on_conflict", value: "id")], prefer: "resolution=ignore-duplicates,return=minimal")
        case .birthGroup(let target):
            let numeric = !target.isEmpty && target.allSatisfy { $0.isASCII && $0.isNumber }
            return Spec(path: "rest/v1/chats", method: "GET", schema: "chat", query: [.init(name: "select", value: "id,kind,status"), .init(name: numeric ? "public_id" : "id", value: "eq.\(numeric ? target : try id(target))")])
        // The person creating here was asked about the sandbox rule in the app.
        case .joinBirthGroup(let chat, let agent): return rpc("add_group_agent_v2", ["p_chat_id": try id(chat), "p_agent_user_id": try id(agent), "p_message": NSNull(), "p_as_user_id": b.ownerId, "p_as_task": true, "p_confirmed": true], schema: "chat")
        case .sandboxRuleRequired: return rpc("sandbox_rule_required", [:])
        case .joinBirthGroupBeforeRule(let chat, let agent): return rpc("add_group_agent", ["p_chat_id": try id(chat), "p_agent_user_id": try id(agent), "p_message": NSNull(), "p_as_user_id": b.ownerId, "p_as_task": true], schema: "chat")
        case .resolveChat(let address):
            guard !address.isEmpty, address.allSatisfy({ $0.isASCII && $0.isNumber }), Int64(address) != nil else { throw Self.failure("invalid_args", "Chat public ID must be numeric") }
            return Spec(path: "rest/v1/chats", method: "GET", schema: "chat", query: [.init(name: "select", value: "id"), .init(name: "public_id", value: "eq.\(address)")])
        case .resolveUser(let address):
            guard !address.isEmpty, address.allSatisfy({ $0.isASCII && $0.isNumber }), Int64(address) != nil else { throw Self.failure("invalid_args", "Gugu public ID must be numeric") }
            return Spec(path: "rest/v1/active_users", method: "GET", query: [.init(name: "select", value: "id,display_name,type,gugu_number"), .init(name: "gugu_number", value: "eq.\(address)")])
        case .chatFacts(let chat, let agent): return rpc("chat_facts", ["p_chat_id": try id(chat), "p_as_user_id": try id(agent)], schema: "chat")
        case .chatMembers(let chat, let agent): return rpc("list_member_ids", ["p_chat_id": try id(chat), "p_as_user_id": try id(agent)], schema: "chat")
        case .chatList(let agent): return rpc("list_my_chats_as", ["p_as_user_id": try id(agent)], schema: "chat")
        case .chatHistory(let chat, let agent, let before, let limit):
            guard (1...100).contains(limit) else { throw Self.failure("invalid_args", "History limit must be between 1 and 100") }
            return rpc("message_history_as", ["p_chat_id": try id(chat), "p_as_user_id": try id(agent), "p_before_seq": before as Any? ?? NSNull(), "p_limit": limit, "p_thread_root_id": NSNull()], schema: "chat")
        case .readFile(let item, let agent):
            return Spec(path: "functions/v1/attachments/file-download", schema: nil, body: ["ref": ["item_id": try id(item)], "as": try id(agent), "request_id": UUID().uuidString.lowercased()])
        case .messagesById(let chat, let agent, let ref):
            let seq = ref.hasPrefix("#") && (2...16).contains(ref.count) && ref.dropFirst().allSatisfy { $0.isASCII && $0.isNumber }
            let prefix = (8...36).contains(ref.count) && ref.allSatisfy { $0.isHexDigit || $0 == "-" }
            guard seq || prefix else { throw Self.failure("invalid_args", "A message reference is 8 or more characters of its id, or #<seq>") }
            return rpc("messages_by_id_as", ["p_as": try id(agent), "p_id": ref.lowercased(), "p_chat_id": try id(chat)], schema: "chat")
        }
    }

    static func rejectCredentials(_ value: Any?) throws {
        if let object = value as? [String: Any] {
            for (key, item) in object {
                guard !["accessToken", "access_token", "refreshToken", "refresh_token", "apiKey", "api_key", "Authorization", "token"].contains(key) else {
                    throw failure("invalid_args", "Credentials are not part of durable cloud operations")
                }
                try rejectCredentials(item)
            }
        } else if let items = value as? [Any] { for item in items { try rejectCredentials(item) } }
    }
    static func failure(_ code: String, _ text: String) -> GuguHostFailure { GuguHostFailure(code: code, message: text) }
    deinit { session?.invalidateAndCancel() }
}
