# IPC Conventions

## RPC Pattern

The primary IPC mechanism is a typed RPC system:

- Controllers under `apps/desktop/electron/session/main/core/` define handlers.
- [rpc.ts](../../electron/session/main/rpc.ts) assigns each controller a namespace.
- [embedded-boot.ts](../../electron/session/main/embedded-boot.ts) calls `registerRPCRouter`.
- [lib/ipc.ts](../../src/session/renderer/lib/ipc.ts) creates the typed renderer client.

```ts
// Illustrative main-process controller
import { createRPCController } from '@shared/lib/ipc/rpc';
export const exampleController = createRPCController({
  async doSomething(id: string) {
    return await service.doSomething(id);
  },
});

// Renderer — call via typed client
import { rpc } from '@renderer/lib/ipc';
const result = await rpc.example.doSomething('123');
```

## Preload Bridge

The [desktop preload](../../electron/preload.ts) exposes `window.electronAPI`.
It provides `invoke`, `eventSend`, `eventOn` and `getPathForFile` alongside
host-specific methods. The session bridge adds `requestWirePort`, served by a
session host, not by the preload. Prefer the typed RPC and event paths for
session calls.

## Event System

[Shared event primitives](../../src/session/shared/lib/ipc/events.ts) define
`createEventEmitter`. Find event definitions in `shared/events/` and beside
the corresponding domain in `shared/core/`.

## Rules

- Prefer the RPC pattern for new IPC methods — add a handler to the appropriate controller.
- Keep the preload bridge small; do not add manual IPC channels casually.
- Keep the RPC router type (`RpcRouter`) importable by the renderer for type inference.
- Prefer existing service boundaries over adding logic directly inside controllers.
- Update tests when controller shape or IPC wiring changes.
