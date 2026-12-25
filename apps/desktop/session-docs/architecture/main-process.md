# Main Process

## Structure

The desktop host embeds the session backend. Follow the [boot sequence](overview.md#boot-sequence)
for startup, window creation and preload wiring. Paths below start at `apps/desktop/electron/session/main/`.

## Domain modules

[The router](../../electron/session/main/rpc.ts) lists the RPC namespaces.
A namespace need not have the same name as its source directory.

| Work | Where to start |
| --- | --- |
| Create a session | `core/sessions/create-controller.ts` and the `sessionCreate` namespace |
| Sessions, approvals and agent activity | `core/sessions/`, `core/session-timeline/`, `core/asks/` and `core/agent-hooks/` |
| Engine discovery and runtime | `core/agents/`, `core/dependencies/`, `core/acp/` and `core/runtime/` |
| Working directories, filesystem and Git | `core/projects/create-project-provider.ts`, `core/workspaces/` and `core/git/` |
| Terminals and port forwarding | `core/terminals/`, `core/pty/` and `core/pty/direct-terminal/` |
| Apps, MCP and skills | `core/apps/`, `core/mcp/`, `core/mcp-library/` and `core/skill-library/` |
| Source hosting and issues | `core/github/`, `core/integrations/`, `core/issues/` and `core/pull-requests/` |
| Persistence and configuration | `db/`, `core/settings/` and `core/view-state/` |
| Host services and logging | `lib/host-ipc.ts`, `lib/events.ts` and `lib/logger.ts` |

For connections see [SSH](../risky-areas/ssh.md). The desktop host handles
[application updates](../risky-areas/updater.md).

## IPC / RPC Structure

[Embedded boot](../../electron/session/main/embedded-boot.ts) registers the
router with Electron. Follow the [IPC guide](../conventions/ipc.md) for
shared primitives and the renderer client.

## When editing here

- [Controllers, services and events](../conventions/main-patterns.md)
- [PTY and provider startup](../risky-areas/pty.md)
- [Persistence and migrations](../risky-areas/database.md)
