# Observability

`@gugu/session-wire` exposes observability at the same boundaries that own runtime
behavior: server calls, client calls, live topic attachment, mutation dedupe,
live-client resyncs, transport connection events, and scope cleanup.

## Ambient Logger

The logger interface and redaction utilities live in `@gugu/session-shared/logger`.
Wire uses the shared ambient logger to attach call context without passing a
logger through every domain function:

```ts
import { log, runWithLogger } from '@gugu/session-shared/logger';

await runWithLogger(logger.child({ requestId: 'r1' }), async () => {
  log.info('handling request');
});
```

Node entry points can install the `AsyncLocalStorage` store:

```ts
import { installAsyncLogContext } from '@gugu/session-shared/logger/context-node';

installAsyncLogContext();
```

Browser and renderer code use a synchronous fallback. It still supports a root
logger and scoped synchronous blocks, but it does not preserve context across
`await`.

## Instrumentation Hooks

Use `WireInstrumentation` for typed events that can be adapted to logs, metrics,
or tracing:

```ts
const instrumentation: WireInstrumentation = {
  callEnd: (event) => logger.debug('wire call', { path: event.path, ok: event.ok }),
};

serve(transport, controller, { logger, instrumentation });
const connection = connect(clientTransport, { instrumentation });
const contractClient = client(api, connection);
```

Hooks currently cover:

- procedure start/end, cancellation, and duration.
- snapshot timing and errors.
- live topic attach/detach.
- live model/log resync reasons.
- mutation dedupe hits.
- scope cleanup errors.
- transport connect/disconnect events.

Serving and client options are documented in [API serving](./api/serving.md).

## Scope Logging

`createScope({ logger, label })` attaches a logger to the scope tree. Children
inherit the logger with a `scope` binding containing their label path:

```ts
const runtimeScope = createScope({ label: 'runtime', logger });
const sessionScope = runtimeScope.child('session:abc');

sessionScope.log.info('session started');
```

Cleanup errors are reported through the scope logger by default.

Scope lifecycle behavior is documented in [runtime lifecycle](./runtime/lifecycle.md).
