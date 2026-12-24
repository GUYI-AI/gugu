# Shared native inbox envelope projection

Refs #1877. The native runtime exposes `readDelivery` only to native code. Its
input is a picked authoritative `pull_agent_inbox_v2` row, native owner/Agent
identity, and optional Agent-visible thread history. Credential-shaped fields are rejected before entering JSC.

`runtime/ios/delivery.mjs` invokes the existing core delivery-envelope producer,
mention/identity helpers, thread bootstrap and listen-mode defaults. It does not
implement another delivery XML format. The projected route retains the original
message/chat/thread IDs, privacy and sender. An owner DM keeps the existing direct
answer semantics. No replacement source UUID is generated.

Missing client_message_id, identity or private-file reference columns reject
an incompatible row. Invalid machine IDs and a whisper with no exact recipient
fail closed. A sender-less whisper is a server notice to this Agent and must name
only it. An attachment is delivered as the shared reader writes it (name, type,
caption) with a line saying this iPhone cannot open files: the native host has no
tool that reads attachment bytes. It is never refused, because a refused row stays
unread and the pump stops at it, so every later row of the agent's inbox waits.
A webhook post (no sender) carries its webhook, as on other hosts.

Projection alone does not establish permission or durable admission and does not
advance a read cursor. `GuguIOSInboxDelivery` checks the projection against its
authoritative row. Scheduler admission atomically retains the original source
UUID, input, private/thread route and context source lineage before accepting
it. Re-projection after a name change cannot run the original UUID again. The future native inbox pump must recheck the original
source context, persist the exact input/route, then acknowledge
delivery using the existing cloud cursor/fence protocol. Reopening a projection
or journal never executes an input or retries an uncertain write. Inbox pumping,
Pi communication tools still block public readiness.

This slice changes the runtime resource. A must rebuild it from the same frozen
source, keep its exact manifest/hash and license bodies, and run the actual JSC
driver. Source and syntax checks alone do not prove the resource or an iOS App.
