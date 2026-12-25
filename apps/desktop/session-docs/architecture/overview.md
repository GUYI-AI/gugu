# Architecture Overview

Paths start at the repository root. The [build entry list](../../../../scripts/build/product-build-entries.mts) defines the main process, preload and renderer inputs.

## Process Model

- [Desktop host](../../electron/main.ts) owns the application lifecycle and loads the session backend.
- [Session backend](../../electron/session/main/) owns RPC controllers, domain services, the database, PTY orchestration and SSH.
- [Preload](../../electron/preload.ts) bridges the host and the renderer.
- [Session renderer](../../src/session/renderer/) contains the React UI, feature areas and typed RPC client.
- [Shared modules](../../src/session/shared/) define the provider registry, IPC primitives and domain types.

## Boot Sequence

1. [window-entry.ts](../../electron/window-entry.ts) sets the desktop device kind before dynamically importing [main.ts](../../electron/main.ts). The [headless server](../../electron/server-entry.ts) loads the same main module through its own entry.
2. The host loads the [session bridge](../../electron/sessionpage/emdash-main-bridge.ts). Its [embedded boot module](../../electron/session/main/embedded-boot.ts) registers the [RPC router](../../electron/session/main/rpc.ts) assembled from domain controllers.
3. [preload.ts](../../electron/preload.ts) exposes `window.electronAPI` through Electron's `contextBridge`, including `invoke`, `eventSend` and `eventOn`.
4. The renderer uses [lib/ipc.ts](../../src/session/renderer/lib/ipc.ts) for typed RPC calls and events.

## Build Tooling

- [vite.config.mts](../../../../vite.config.mts) builds the main process, preloads and both renderer pages.
- [vitest.config.ts](../../../../vitest.config.ts) defines the test projects, including `session-main`, `session-main-db` and `session-browser`.
- The root [tsconfig.json](../../../../tsconfig.json) defines the desktop TypeScript settings and path aliases.

## Read Next

- Main process details: `main-process.md`
- Renderer details: `renderer.md`
- Shared modules and provider registry: `shared.md`
