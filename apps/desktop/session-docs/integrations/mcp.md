# MCP

## Main Files

- `apps/desktop/electron/session/main/core/mcp/services/McpService.ts` — `listForAgent`: which servers a session in a given directory loads
- `apps/desktop/electron/session/main/core/mcp/utils/` — registration conversion
- `apps/desktop/electron/session/main/core/mcp/controller.ts` — `/mcp` session panel (`sessionPanel`), `listForAgent`
- `apps/desktop/src/session/renderer/features/mcp/components/` — `/mcp` session panel adapter

## Current Behavior

- The Library has an [MCP tab](../../src/session/shared/library-tabs.ts). Its [host](../../src/session/renderer/features/library/library-host.ts) routes `mcpLibrary` requests to the selected machine. The session's `/mcp` panel uses `mcp.sessionPanel`.
- [McpService.listForAgent](../../electron/session/main/core/mcp/services/McpService.ts) reads the selected harness's registrations. Its adapter applies the harness's own merge rules. Find each adapter's `mcp-scopes.ts` under `packages/session-plugins/src/agents/impl/`. Session start, the `/mcp` panel and the session's record of started servers all use this one read, and a config file that does not parse counts as no servers.
- Gugu does not ask a harness CLI to list its servers: `codex mcp list` contacts every HTTP server for OAuth discovery and reads the OAuth keyring, and `opencode debug config` boots an instance that runs the project's plugins. Reading configs must not execute or contact anything.
- Gugu never writes users' agent config files; the adapter write gate only allows `'owned'` scopes (#5157).
- Per-session enable/disable lives in the `/mcp` panel (`mcp.sessionPanel`).

## Rules

- do not assume all providers support the same MCP transport types
- keep canonical MCP data in shared types and adapt at the edges
- do not send env, headers, or unmasked secrets to the renderer
