import Foundation

// scripts/test/ios-native.sh HostSessionHostTests
func require(_ condition: @autoclosure () -> Bool, _ text: String) {
    if !condition() { FileHandle.standardError.write(Data("session host test failed: \(text)\n".utf8)); exit(1) }
}
/// A host whose session `S` the test moves on, and one reader's window on it, frames read back as the page reads them.
final class Fixture {
    let lock = NSLock()
    var seq = 1, pushed: [[String: Any]] = [], reads: [String] = []
    lazy var host = GuguIOSSessionHost(protocolVersion: 20) { channel, args, _, done in
        self.lock.lock(); self.reads.append(channel); let seq = self.seq; self.lock.unlock()
        let input = args.first as? [String: Any] ?? [:]
        switch channel {
        case "sessionTimeline.sessionSnapshot": done(["result": ["cursor": ["epoch": "e", "seq": seq], "turns": []]])
        case "sessionTimeline.sessionAfter":
            let held = (input["cursor"] as? [String: Any])?["seq"] as? Int ?? 0
            done(["result": ["ok": true, "batch": ["cursor": ["epoch": "e", "seq": seq], "turns": seq > held ? [["id": "t\(seq)"]] : []]]])
        case "sessionTimeline.sessionOlder": done(["result": ["epoch": "e", "turns": [["text": String(repeating: "x", count: 450_000)]], "hasOlder": false]])
        case "sessionTimeline.sessionSend": done(["error": ["code": "queue_full", "message": "full", "admission": "rejected"]])
        default: done(["error": ["code": "unknown_method", "message": "no \(channel)", "admission": "rejected"]])
        }
    }
    func ask(_ type: String, _ payload: [String: Any], owner: String = "peer") -> [String: Any]? {
        let done = DispatchSemaphore(value: 0); var answer: [String: Any]?
        host.handle(type, payload, owner: owner, publish: { batch in self.lock.lock(); self.pushed.append(batch); self.lock.unlock() }) { answer = $0; done.signal() }
        require(done.wait(timeout: .now() + 5) == .success, "\(type) not answered")
        return answer
    }
    var sent = 0
    func frame(_ client: String, _ message: [String: Any]) {
        let text = String(decoding: try! JSONSerialization.data(withJSONObject: message), as: UTF8.self)
        require(ask("taskhost.frame", ["client": client, "seq": sent, "frames": [["f": text]]])?["result"] != nil, "frame refused"); sent += 1
    }
    /// Every message pushed to `client` so far, in order.
    func messages(_ client: String) -> [[String: Any]] {
        Thread.sleep(forTimeInterval: 0.2)
        lock.lock(); defer { lock.unlock() }
        return pushed.filter { $0["client"] as? String == client }.flatMap { $0["frames"] as! [[String: Any]] }.filter { $0["n"] == nil }.map {
            try! JSONSerialization.jsonObject(with: Data(($0["f"] as! String).utf8)) as! [String: Any]
        }
    }
}

let f = Fixture(), client = "clientAAAA01"
let opened = f.ask("taskhost.open", ["client": client])?["result"] as? [String: Any]
require(opened?["opened"] as? Bool == true && opened?["protocol"] as? Int == 20, "open answer")
require(f.messages(client).first?["t"] as? String == "hello", "hello first")

f.frame(client, ["t": "invoke", "id": 1, "channel": "sessionTimeline.sessionSnapshot", "args": [["conversationId": "S"]]])
f.frame(client, ["t": "invoke", "id": 2, "channel": "sessionTimeline.sessionSend", "args": [["conversationId": "S", "text": "x"]]])
f.frame(client, ["t": "invoke", "id": 3, "channel": "nope.channel", "args": []])
let results = Dictionary(uniqueKeysWithValues: f.messages(client).filter { $0["t"] as? String == "result" }.map { ($0["id"] as! Int, $0) })
require((results[1]?["value"] as? [String: Any])?["ok"] as? Bool == true, "sessionTimeline answers wrapped {ok, value}")
require(((results[2]?["value"] as? [String: Any])?["error"] as? [String: Any])?["code"] as? String == "queue_full", "a sessionTimeline failure is {ok:false, error}")
require(results[3]?["ok"] as? Bool == false && (results[3]?["error"] as? [String: Any])?["code"] as? String == "unknown_method", "other failures fail the invoke")

f.frame(client, ["t": "sub", "channel": "session-timeline:push.sub"])
f.frame(client, ["t": "invoke", "id": 4, "channel": "sessionTimeline.sessionSubscribe", "args": [["conversationId": "session:S", "subscriptionId": "sub", "cursor": NSNull(), "trim": true]]])
var pushes: [[String: Any]] { f.messages(client).filter { $0["t"] as? String == "event" } }
require(pushes.isEmpty, "no cursor: nothing pushed until something changes")
f.lock.lock(); f.seq = 2; f.lock.unlock()
f.host.changed()
require(pushes.count == 1, "a change is pushed")
let push = pushes[0]["data"] as! [String: Any], result = push["result"] as! [String: Any]
require(push["subscriptionId"] as? String == "sub" && ((result["batch"] as! [String: Any])["cursor"] as! [String: Any])["seq"] as? Int == 2, "pushed from its cursor")
f.host.changed()
require(pushes.count == 1, "an unchanged read pushes nothing")

// A message longer than a piece goes in pieces the reader joins.
f.frame(client, ["t": "invoke", "id": 5, "channel": "sessionTimeline.sessionOlder", "args": [["conversationId": "S", "beforeTurnId": "t"]]])
Thread.sleep(forTimeInterval: 0.2)
f.lock.lock(); let pieces = f.pushed.last.map { $0["frames"] as! [[String: Any]] } ?? []; f.lock.unlock()
require(pieces.count == 3 && pieces.allSatisfy { $0["n"] as? Int == 3 && ($0["f"] as! String).count <= 200_000 }, "a long message goes in pieces")
let joined = try! JSONSerialization.jsonObject(with: Data(pieces.map { $0["f"] as! String }.joined().utf8)) as! [String: Any]
require(joined["id"] as? Int == 5 && (joined["value"] as? [String: Any])?["ok"] as? Bool == true, "the pieces join into the answer")

f.host.closeOwner("peer")
Thread.sleep(forTimeInterval: 0.2)
require((f.ask("taskhost.frame", ["client": client, "seq": f.sent, "frames": []])?["error"] as? [String: Any])?["code"] as? String == "not_open", "the link's windows go with it")
print("session host: 10 checks passed")
