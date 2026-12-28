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
caption) with the link `phone_file_read` takes and a line saying that only text of
up to 1 MB opens on this iPhone. A webhook post (no sender) carries its webhook,
as on other hosts.

No row may hold the ones behind it. A row the projection refuses (it would be
refused again on every pull) gets the shared `deliveryRejected` notice on its chat,
except a whisper, and is marked read. Deliveries of one chat that are waiting when
a turn starts become one input through `mergeDeliveryEnvelopes`, as on desktop, so
a phone that was away does not run one turn per missed message; a whisper only
merges with whispers of the same person. An agent whose own inbox is refused (for
example, removed from a chat its context used) does not make the phone unready;
a cloud or credential outage does.

Device commands other than create and delivery wake are settled too: `agent.stop`
stops the work the phone had taken on when the stop was asked, and any other type
fails with a message saying so. A command's failure never blocks the host or the
commands after it.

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
