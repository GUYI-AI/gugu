# Main Process Patterns

## Controller Pattern

Trace a session creation request through these files.

1. The [project sessions store](../../src/session/renderer/features/sessions/stores/project-sessions-store.ts) calls `rpc.sessionCreate.createAndProvisionSession(params)` through `@renderer/lib/ipc`.
2. [rpc.ts](../../electron/session/main/rpc.ts) registers `sessionCreateController` as `sessionCreate`.
3. [create-controller.ts](../../electron/session/main/core/sessions/create-controller.ts) defines that controller with `createRPCController` from `@shared/lib/ipc/rpc`. Its `createAndProvisionSession` handler calls `createAndProvision`, which creates the session through `sessionService.createSessionStartingNow`, admits the first turn and provisions the workspace in one device crossing.

Keep domain logic in services or operations. Add the controller to the router
when introducing a new namespace. See [IPC conventions](ipc.md) for registration
and the preload boundary.

## Service Pattern

For stateful concerns, use singleton classes:

```ts
export class AppService {
  private cache = new Map();

  async initialize() { /* ... */ }
  async doSomething(id: string) { /* ... */ }
}

export const appService = new AppService();
```

**Rules:**
- Module-level singleton export
- Follow [session startup](../../electron/session/main/embedded-boot.ts) to find the phase that initializes the service.
- Services hold long-lived state (caches, subscriptions, connections)

## Provider Pattern

[Project provider creation](../../electron/session/main/core/projects/create-project-provider.ts)
combines a machine runtime, an execution context, a filesystem and Git operations.
For a concrete terminal implementation see
[LocalTerminalProvider](../../electron/session/main/core/terminals/impl/local-terminal-provider.ts).
Trace connections separately in [remote development](../workflows/remote-development.md).

## Result type

Explicit error handling via discriminated union:

```ts
import { ok, err, type Result } from '@gugu/session-shared';

async function doSomething(): Promise<Result<Data, SomeError>> {
  if (problem) return err({ type: 'not_found' as const });
  return ok(data);
}
```

**Rules:**
- Prefer `Result<T, E>` over thrown exceptions for expected failure modes
- Controllers convert Result types to IPC-compatible responses

## Event System (`apps/desktop/electron/session/main/lib/events.ts`)

Topic-based event emitter for main ↔ renderer communication:

```ts
import { events } from '@main/lib/events';

// Emit to a specific topic (e.g., session ID)
events.emit(ptyDataChannel, buffer, sessionId);

// Listen on a specific topic
const unsub = events.on(ptyDataChannel, (data) => {...}, sessionId);
```

Channel naming: without topic → `eventName`, with topic → `eventName.{topic}`

See [IPC conventions](ipc.md#event-system) for event definitions.
