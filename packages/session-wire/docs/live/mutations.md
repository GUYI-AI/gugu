# Mutations

Mutations connect API calls to live model updates. A mutation can update one
model, many instances of one model, or several model refs. The key extra piece
is the `mutationId`: it tags emitted `LiveUpdate`s so clients can prove their
bound live models have observed the mutation.

## Why Mutation IDs Exist

An RPC result only tells the caller that the server handler finished. It does
not prove every live subscription in the UI has applied the corresponding
patches. Mutation ids bridge that gap:

```ts
server.produce(
  (draft) => {
    draft.tasks.push({ id: 'task-2', title: 'Apply the first patch', done: false });
  },
  { mutationIds: ['example-add-task'] }
);
```

The update carries `mutationIds: ['example-add-task']`. A `ReplicaState` can resolve
`waitForMutation('example-add-task')` when it applies that update.

## Hosts and Context

Live model contract mutations run against a keyed `LiveModelHost` instance. The
host owns each instance's member `LiveState`s and resolves schema-only mutation
handlers supplied at host creation:

```ts
const sessions = createLiveModelHost(sessionContract, {
  mutations: {
    setTitle: (ctx, input) => {
      ctx.produce('metadata', (draft) => {
        draft.title = input.title;
      });
      return ok({ title: input.title });
    },
  },
});

sessions.create({ sessionId: 'demo' }, {
  metadata: { title: 'Untitled' },
  transcript: { items: [] },
});
```

Keys use `stableStringify()`, so object key order does not matter when hosts and
client bindings look up an instance. `LiveModelMutationContext` is instance-bound:
`ctx.key` identifies the current host instance and `ctx.produce(member, mutator)`
records the cursor of every touched member model. The wire result is:

```ts
type LiveMutationResult<D, E> =
  | { success: true; data: { data: D; cursors: LiveCursorEntry[] } }
  | { success: false; error: E };
```

The `data.data` value is the domain result. `data.cursors` tells the client which
live model bindings need to catch up.

## Client Settling

A live model client handle sends a mutation with `mutate(name, envelope)`:

```ts
const result = await contractClient.session.mutate('setTitle', {
  key: { sessionId: 'demo' },
  input: { title: 'Grouped wire' },
  mutationId: 'custom-mutation',
});
```

If no id is provided, the client generates one with `createMutationId()`. A
`ReplicaState` following a touched member has observed the mutation once it
applies an update tagged with that id (`waitForMutation`) or reaches the returned
cursor (`waitForCursor`).

## Idempotency and Retries

`MutationResultCache` is the server-side idempotency cache used by
`createLiveModelHost()`. It stores settled mutation results by `mutationId` and
shares one in-flight execution for concurrent duplicates.

By default, `createLiveModelHost()` creates a cache with:

- `DEFAULT_MUTATION_RESULT_CACHE_TTL_MS` (5 minutes).
- `DEFAULT_MUTATION_RESULT_CACHE_MAX_ENTRIES` (1000).

Configure or disable it on the live model host:

```ts
const sessionsHost = createLiveModelHost(api.session, {
  idempotency: { ttlMs: 60_000, maxEntries: 500 },
});

const withoutDedupe = createLiveModelHost(api.session, { idempotency: false });
```

The client retries `DISCONNECTED` mutation calls with the same `mutationId` by
default:

```ts
await contractClient.session.mutate(
  'addNote',
  { key, input, mutationId: 'add-note-1' },
  { retry: { maxRetries: 1 } }
);
```

Set `retry: false` to disable retries for a specific call. Retries never happen
for `CANCELLED` errors.

The cache is process-local and temporary. It provides at-most-once behavior
within one server process lifetime, not durable exactly-once semantics. If a
mutation has durable side effects such as database writes, store the
`mutationId` in that domain layer too.

Use `procedure()` for API calls that do not need live model cursor settling.
`mutation()` is only valid as a member of `liveModel().mutations`
in the contract API.
