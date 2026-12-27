# Replicas

Replicas are consumer-instantiated materialization wrappers around client handles from
`client()`. The typed client itself never stores live state. A consumer chooses
one of four shapes:

- Own state: `LiveState`, `LiveLog`, `LiveJob`, or `LiveModelHost`.
- Stream directly: use a client `snapshot()`/`attach()` handle with no local store,
  for example PTY output written straight into xterm.
- Forward: pass client handles or subtrees to `createController()` so a hop stays stateless.
- Replica: wrap a client handle to hold local state and serve it downstream.

## State Replicas

`ReplicaState` follows one live model member through its client handle:

```ts
import { ReplicaState } from '@gugu/session-wire';
import { createImmutableMobxStore } from '@gugu/session-wire/util/mobx';

const state = new ReplicaState(contractClient.conversation.state({ conversationId: 'demo' }, 'state'), {
  store: createImmutableMobxStore(),
  onChange: (value, meta) => console.log(value, meta.kind),
});

await state.ready;
console.log(state.current());
await state.dispose();
```

It follows upstream snapshots and updates, stores current state in a pluggable
`StateStore`, and re-emits updates in a replica-local cursor space. If no store is
supplied, the replica uses the plain immutable store. MobX consumers can pass
`createImmutableMobxStore()` for snapshot/reference consumers such as
`useSyncExternalStore`.

A `ReplicaState` or `ReplicaLog` whose `ready` rejects (the snapshot failed —
`NOT_FOUND` for a keyed instance that does not exist yet or any more,
`DISCONNECTED` for a call in flight when the runtime crashed — or the attach
failed) releases its own attachment before the rejection reaches the caller. The
caller usually never holds the object (`await replica.ready` threw), so nobody
else would dispose it, and a kept attachment would pin the topic, re-attach on
reconnect and start delivering to a replica nobody reads. To retry, construct a
new replica. A caller that builds several replicas at once still owns disposing
the ones that did become ready when it gives up on the set.

## Log Replicas

Use a `ReplicaLog` when a process needs a local retained text buffer or wants
to serve log output downstream:

```ts
import { ReplicaLog } from '@gugu/session-wire';

const output = new ReplicaLog(contractClient.ptyOutput.handle({ sessionId }), {
  maxBufferBytes: 1024 * 1024,
});

await output.ready;
output.onAppend((chunk) => index(chunk));
console.log(output.text());
await output.dispose();
```

Without a custom sink, the log replica keeps an eager internal `LiveLog` buffer
that is readable through `text()` and can serve downstream clients. With a custom
`store`, the sink owns storage: readable `LogStore`s expose `text()`, while
write-only `LogSink`s (for example xterm scrollback) support reset/append without
allocating a duplicate string buffer.

For terminal rendering, prefer the client handle directly:

```ts
const output = contractClient.ptyOutput.handle({ sessionId });
term.write((await output.snapshot()).data.text);
const detach = await output.attach((update) => {
  term.write((update.delta as { chunk: string }).chunk);
});
```

## Serving Replicas

`ReplicaState` and `ReplicaLog` are `LiveSource`s, so a live log resolver can
return one:

```ts
const controller = createController(api, {
  ptyOutput: (key) => outputs.get(key.sessionId),
  build: upstream.build, // forward without local state
});
```

Use replicas only when the hop needs local state. If the hop is a pure relay,
forward the client subtree instead.
