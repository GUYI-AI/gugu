# Where to start in Gugu

[简体中文](repository-map.zh-CN.md)

| Change | Start here | Follow the behavior |
| --- | --- | --- |
| Desktop UI | [apps/desktop/src](../apps/desktop/src/) | [App.tsx](../apps/desktop/src/App.tsx) and [components](../apps/desktop/src/components/) |
| Groups and files | [Groups](../apps/desktop/src/components/groups/) | [Chat](../apps/desktop/src/components/chat/) and [group concepts](design/concepts.md) |
| Tasks | [Workspace](../apps/desktop/src/session/renderer/app/workspace.tsx) | [Renderer](../apps/desktop/session-docs/architecture/renderer.md) and [runtime](../packages/session-runtime/src/) |
| Phone UI | [Shared UI](../apps/desktop/src/mobile/) | [Android](../apps/mobile/README.md) and [iOS](../apps/mobile/README-ios.md) |
| Startup | [Desktop](../apps/desktop/electron/window-entry.ts) or [headless](../apps/desktop/electron/server-entry.ts) | [Main process](../apps/desktop/electron/main.ts) |
| Tests | [Unit tests](../tests/unit/) | [End-to-end tests](../tests/e2e/) |

For example, if a task runs on the wrong computer, follow the device choice from the workspace through the [renderer call](../apps/desktop/src/session/renderer/lib/ipc.ts), [preload bridge](../apps/desktop/electron/preload.ts) and [session router](../apps/desktop/electron/session/main/rpc.ts).

Start from the latest `dev`. Follow [Contributing](../CONTRIBUTING.md) for checks and open the pull request against `dev`.
