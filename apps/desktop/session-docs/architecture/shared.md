# Shared Modules

## Main Shared Areas

- Agent/provider DTOs:
  - `apps/desktop/src/session/shared/core/agents/agent-payload.ts`
  - provider metadata and capabilities are sourced from `packages/session-plugins/src/agents/registry.ts`
- [RPC and event primitives](../conventions/ipc.md) live under `apps/desktop/src/session/shared/lib/ipc/`.
- Under `apps/desktop/src/session/shared/`, `events/` contains app and browser events. Domain events also live with their owners, for example `core/agents/agentEvents.ts`.
- `mcp-library.ts` and `skill-library.ts` define the library contracts. Use the [MCP guide](../integrations/mcp.md) to trace server discovery.
- Look under `core/` for session, workspace, Git, filesystem and terminal types. Examples include `core/sessions/create-session.ts`, `core/pty/ptySessionId.ts` and `core/app-settings.ts`.

## Path aliases

Use the root [TypeScript paths](../../../../tsconfig.json) and
[build aliases](../../electron/sessionpage/emdash-aliases.mjs) to resolve imports.
For example, `@/` starts at `apps/desktop/src/` and `@root/` at
`apps/desktop/electron/session/`. Build tools resolve these aliases before runtime.

## Provider Metadata Rules

When adding a provider:

1. add or update its plugin in `packages/session-plugins/src/agents/impl/` and register it in
   `packages/session-plugins/src/agents/registry.ts`
2. add any required env passthrough in `apps/desktop/electron/session/main/core/pty/pty-env.ts`
3. add or update hook/plugin installation in `apps/desktop/electron/session/main/core/agent-hooks/` if the provider
   supports explicit events
4. update renderer surfaces that consume agent metadata from `rpc.agents.*`
5. add tests for non-standard spawn or detection behavior
