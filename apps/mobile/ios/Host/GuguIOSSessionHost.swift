import Foundation

/// The phone's session host as a reader sees it: the desktop's session-page host protocol (host-ws-protocol.ts) in
/// windows opened over the device link (`taskhost.open / frame / close`, as device-session-host.ts takes them) or over
/// the plugin by this phone's own page; the same one the Android runtime keeps (phone-session-host.mjs). A window asks
/// (`invoke`) and is pushed what it subscribed to: a session's timeline from its cursor on, read again whenever the
/// host's tasks changed (`changed`), and what waits on it (the life view), the one reader contract every host keeps.
final class GuguIOSSessionHost {
    /// One host call (channel, args, request UUID), answered `{result}` or `{error}` as the adapter answers it.
    typealias Invoke = (String, [Any], String, @escaping ([String: Any]) -> Void) -> Void
    typealias Publish = ([String: Any]) -> Void
    private static let heartbeat: TimeInterval = 20, stale: TimeInterval = 40, pieceChars = 200_000, wireVersion = 4
    private static let timelinePush = "session-timeline:push", recordStatus = "session-record:status", lifeView = "session:life-view"
    private enum Answer { case value(Any), failed([String: Any]) }
    private final class Subscription {
        let id: String, conversationId: String, options: [String: Any]
        var cursor: [String: Any], reading = false, again = false
        init(id: String, conversationId: String, cursor: [String: Any], options: [String: Any]) { self.id = id; self.conversationId = conversationId; self.cursor = cursor; self.options = options }
    }
    private final class Window {
        let client: String, owner: String, publish: Publish
        var subscribed = Set<String>(), subscriptions: [String: Subscription] = [:]
        var outSeq = 0, nextIn = 0, held: [Int: [[String: Any]]] = [:], parts: [String] = []
        var lastHeard = Date(), closed = false
        init(client: String, owner: String, publish: @escaping Publish) { self.client = client; self.owner = owner; self.publish = publish }
    }
    private let queue = DispatchQueue(label: "app.gugu.ios.session-host")
    private let protocolVersion: Int
    private let invoke: Invoke
    private var windows: [String: Window] = [:]
    private var beat: DispatchSourceTimer?
    private var nextSender = 1_000_000

    /// `protocolVersion`: what a window's open answers (REMOTE_PROTOCOL_VERSION of the session-host protocol it speaks).
    init(protocolVersion: Int, invoke: @escaping Invoke) { self.protocolVersion = protocolVersion; self.invoke = invoke }

    /// One `taskhost.*` request from a reader over the link `owner`; `publish` pushes to it. Answered with the device RPC
    /// reply's `{result}` or `{error}`; nil for a request that is not the session host's.
    func handle(_ type: String, _ payload: Any, owner: String, publish: @escaping Publish, completion: @escaping ([String: Any]?) -> Void) {
        queue.async {
            let body = payload as? [String: Any] ?? [:]
            let client = (body["client"] as? String).flatMap { $0.range(of: "^[A-Za-z0-9_-]{8,64}$", options: .regularExpression) != nil ? $0 : nil }
            switch type {
            case "taskhost.open":
                guard let client else { completion(Self.failure("invalid_payload", "client 是必填的")); return }
                self.open(client, owner: owner, publish: publish)
                completion(["result": ["opened": true, "protocol": self.protocolVersion, "now": Self.now()]])
            case "taskhost.frame":
                guard let client, let seq = body["seq"] as? Int, let frames = body["frames"] as? [[String: Any]] else { completion(Self.failure("invalid_payload", "client / seq / frames 是必填的")); return }
                guard let window = self.windows[client] else { completion(Self.failure("not_open", "session host window is not open")); return }
                self.receive(window, seq, frames)
                completion(["result": ["ok": true, "now": Self.now()]])
            case "taskhost.close":
                if let client, let window = self.windows[client] { self.shut(window, "client close") }
                completion(["result": ["closed": true]])
            case "taskhost.call":
                guard let channel = body["channel"] as? String, let args = body["args"] as? [Any] else { completion(Self.failure("invalid_payload", "channel and args are required")); return }
                self.call(channel, args) { value, error in
                    if let error { completion(["error": error]) }
                    else { completion(["result": ["value": value ?? NSNull(), "protocol": self.protocolVersion, "now": Self.now()]]) }
                }
            default: completion(nil)
            }
        }
    }
    /// The host's tasks changed: every subscription reads on from its cursor (pushing only what moved it).
    func changed() { queue.async { for window in self.windows.values { for subscription in window.subscriptions.values { self.pull(window, subscription) } } } }
    /// The link `owner` is gone: so are the windows opened over it.
    func closeOwner(_ owner: String) { queue.async { for window in self.windows.values where window.owner == owner { self.shut(window, "link closed") } } }
    func close() { queue.async { for window in self.windows.values { self.shut(window, "host stopped") }; self.beat?.cancel(); self.beat = nil } }

    private func open(_ client: String, owner: String, publish: @escaping Publish) {
        if let prior = windows[client] { shut(prior, "replaced") }
        let window = Window(client: client, owner: owner, publish: publish)
        windows[client] = window
        nextSender += 1
        send(window, ["t": "hello", "v": Self.wireVersion, "sender": nextSender])
        if beat == nil {
            // The reader's heartbeat keeps its window (and the link's attachment) alive; one not heard for two beats is let go.
            let timer = DispatchSource.makeTimerSource(queue: queue)
            timer.schedule(deadline: .now() + Self.heartbeat, repeating: Self.heartbeat)
            timer.setEventHandler { [weak self] in
                guard let self else { return }
                for window in self.windows.values {
                    if Date().timeIntervalSince(window.lastHeard) > Self.stale { self.shut(window, "heartbeat lost") } else { self.send(window, ["t": "hb"]) }
                }
            }
            timer.resume(); beat = timer
        }
    }
    private func shut(_ window: Window, _ reason: String) {
        guard !window.closed else { return }
        window.closed = true; window.subscriptions.removeAll()
        if windows[window.client] === window { windows.removeValue(forKey: window.client) }
        NSLog("Gugu iOS session host window closed (%@)", reason)
    }
    /// Batches in seq order (the link does not keep it), a frame from its pieces; a frame repeated is not taken twice.
    private func receive(_ window: Window, _ seq: Int, _ frames: [[String: Any]]) {
        guard seq >= window.nextIn else { return }
        window.held[seq] = frames
        while let pieces = window.held.removeValue(forKey: window.nextIn) {
            window.nextIn += 1
            for piece in pieces {
                // This host asks for no packed frames, and its readers send text: a binary or packed one is a protocol error.
                guard let text = piece["f"] as? String else { shut(window, "unsupported frame"); return }
                guard let count = piece["n"] as? Int else { frame(window, text); continue }
                window.parts.append(text)
                if window.parts.count == count { let joined = window.parts.joined(); window.parts = []; frame(window, joined) }
            }
        }
    }
    private func frame(_ window: Window, _ text: String) {
        guard !window.closed else { return }
        guard let message = (try? JSONSerialization.jsonObject(with: Data(text.utf8))) as? [String: Any], let kind = message["t"] as? String else { shut(window, "bad frame"); return }
        window.lastHeard = Date()
        switch kind {
        case "sub": if let channel = message["channel"] as? String { window.subscribed.insert(channel) }
        case "unsub": if let channel = message["channel"] as? String { window.subscribed.remove(channel) }
        case "invoke":
            guard let id = message["id"], let channel = message["channel"] as? String else { return }
            let args = message["args"] as? [Any] ?? []
            let answer: (Any?, [String: Any]?) -> Void = { value, error in
                if let error { self.send(window, ["t": "result", "id": id, "ok": false, "error": ["name": "Error", "message": error["message"] as? String ?? "failed", "code": error["code"] as? String ?? "failed"]]) }
                else { self.send(window, ["t": "result", "id": id, "ok": true, "value": value ?? NSNull()]) }
            }
            if channel == "sessionTimeline.sessionSubscribe" { subscribe(window, args.first as? [String: Any] ?? [:]) { answer(Self.wrapped($0), nil) } }
            else if channel == "sessionTimeline.sessionUnsubscribe" {
                if let id = (args.first as? [String: Any])?["subscriptionId"] as? String { window.subscriptions.removeValue(forKey: id) }
                answer(["ok": true, "value": NSNull()], nil)
            } else { call(channel, args, answer) }
        default: return
        }
    }
    /// `sessionTimeline.*` answers as the desktop's router does: `{ok, value}`, a failure `{ok: false, error}`.
    private func call(_ channel: String, _ args: [Any], _ done: @escaping (Any?, [String: Any]?) -> Void) {
        invoke(channel, args, UUID().uuidString.lowercased()) { reply in self.queue.async {
            let error = reply["error"] as? [String: Any]
            if channel.hasPrefix("sessionTimeline.") { done(Self.wrapped(error.map { .failed($0) } ?? .value(reply["result"] ?? NSNull())), nil) }
            else if let error { done(nil, Self.failure(error)) }
            else { done(reply["result"] ?? NSNull(), nil) }
        } }
    }
    private func subscribe(_ window: Window, _ input: [String: Any], _ done: @escaping (Answer) -> Void) {
        let id = (input["subscriptionId"] as? String)?.trimmingCharacters(in: .whitespaces) ?? ""
        guard !id.isEmpty, let conversationId = input["conversationId"] as? String else { done(.failed(["code": "invalid_subscription", "message": "subscriptionId 是必填的"])); return }
        var options: [String: Any] = ["trim": input["trim"] as? Bool == true, "terminalPatch": input["terminalPatch"] as? Bool == true]
        if let lean = input["lean"], !(lean is NSNull) { options["lean"] = lean }
        let start = { (cursor: [String: Any], read: Bool) in
            let subscription = Subscription(id: id, conversationId: conversationId, cursor: cursor, options: options)
            window.subscriptions[id] = subscription
            if read { self.pull(window, subscription) }
            done(.value(["subscriptionId": id]))
        }
        // From now, unless the reader holds a cursor: what it holds is read on from at once.
        if let cursor = input["cursor"] as? [String: Any] { start(cursor, true); return }
        invoke("sessionTimeline.sessionSnapshot", [["conversationId": conversationId, "limit": 1, "trim": true]], UUID().uuidString.lowercased()) { reply in self.queue.async {
            guard let cursor = (reply["result"] as? [String: Any])?["cursor"] as? [String: Any] else { done(.failed(reply["error"] as? [String: Any] ?? ["code": "invalid_backend_reply", "message": "Snapshot has no cursor"])); return }
            start(cursor, false)
        } }
    }
    /// A change during a read is read after it; a subscription that cannot go on is ended and says why.
    private func pull(_ window: Window, _ subscription: Subscription) {
        if subscription.reading { subscription.again = true; return }
        subscription.reading = true; subscription.again = false
        var input = subscription.options; input["conversationId"] = subscription.conversationId; input["cursor"] = subscription.cursor
        let held = subscription.cursor
        invoke("sessionTimeline.sessionAfter", [input], UUID().uuidString.lowercased()) { reply in self.queue.async {
            subscription.reading = false
            guard window.subscriptions[subscription.id] === subscription else { return }
            let result = reply["result"] as? [String: Any]
            let ok = result?["ok"] as? Bool
            let next = ((ok == true ? result?["batch"] : result?["snapshot"]) as? [String: Any])?["cursor"] as? [String: Any]
            guard let result, let ok, let next else {
                window.subscriptions.removeValue(forKey: subscription.id)
                let error = reply["error"] as? [String: Any] ?? ["code": "invalid_backend_reply", "message": "Timeline read has no cursor"]
                self.event(window, "\(Self.recordStatus).\(subscription.id)", ["subscriptionId": subscription.id, "error": ["code": error["code"] ?? "subscribe_failed", "message": error["message"] ?? "Timeline read failed"]])
                return
            }
            subscription.cursor = next
            let moved = !ok || next["epoch"] as? String != held["epoch"] as? String || (next["seq"] as? Int) != (held["seq"] as? Int)
            if moved { self.event(window, "\(Self.timelinePush).\(subscription.id)", ["subscriptionId": subscription.id, "result": result]) }
            if subscription.again { self.pull(window, subscription) }
            self.pushLifeView(window, subscription)
        } }
    }
    /// After the timeline: an input that left the queue is already in it.
    private func pushLifeView(_ window: Window, _ subscription: Subscription) {
        guard window.subscribed.contains(Self.lifeView) else { return }
        let conversationId = subscription.conversationId
        invoke("sessions.lifeView", [conversationId.hasPrefix("session:") ? String(conversationId.dropFirst(8)) : conversationId], UUID().uuidString.lowercased()) { reply in self.queue.async {
            guard window.subscriptions[subscription.id] === subscription else { return }
            // A refused read ends the subscription at its next pull, which says why.
            if let view = reply["result"] as? [String: Any] { self.event(window, Self.lifeView, view) }
        } }
    }
    private func event(_ window: Window, _ channel: String, _ data: Any) {
        if window.subscribed.contains(channel) { send(window, ["t": "event", "channel": channel, "data": data]) }
    }
    /// One message, one batch; a frame longer than a piece goes in pieces the reader joins (`p` / `n`).
    private func send(_ window: Window, _ message: [String: Any]) {
        guard !window.closed, let data = try? JSONSerialization.data(withJSONObject: message) else { return }
        let text = String(decoding: data, as: UTF8.self)
        var pieces: [[String: Any]] = []
        if text.count <= Self.pieceChars { pieces = [["f": text]] }
        else {
            var slices: [String] = [], rest = Substring(text)
            while !rest.isEmpty { slices.append(String(rest.prefix(Self.pieceChars))); rest = rest.dropFirst(Self.pieceChars) }
            pieces = slices.enumerated().map { ["f": $0.element, "p": $0.offset, "n": slices.count] }
        }
        window.publish(["type": "taskhost.frame", "client": window.client, "seq": window.outSeq, "frames": pieces])
        window.outSeq += 1
    }
    private static func wrapped(_ answer: Answer) -> [String: Any] {
        switch answer {
        case .value(let value): return ["ok": true, "value": value]
        case .failed(let error): return ["ok": false, "error": ["code": error["code"] ?? "session_action_failed", "message": error["message"] ?? "Session action failed", "admission": error["admission"] ?? "rejected"]]
        }
    }
    private static func failure(_ code: String, _ message: String) -> [String: Any] { ["error": ["code": code, "message": message, "admission": "rejected"]] }
    private static func failure(_ error: [String: Any]) -> [String: Any] { ["code": error["code"] ?? "call_failed", "message": error["message"] ?? "Host call failed", "admission": error["admission"] ?? "rejected"] }
    private static func now() -> Int64 { Int64(Date().timeIntervalSince1970 * 1000) }
}

