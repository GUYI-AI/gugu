# Agent Docs

This guide covers the desktop session subsystem. Start with the [repository rules](../../../AGENTS.md) and [product concepts](../../../docs/design/concepts.md) for guidance shared by all clients.

## Recommended Reading Order

1. [Quickstart](quickstart.md)
2. [Architecture overview](architecture/overview.md)
3. The page for the area you are changing

## Directory Layout

- `architecture/`
  - system structure and major code ownership boundaries
  - [`acp-runtime.md`](architecture/acp-runtime.md) — ACP runtime, session manager, connection pool, cells, live models, and API contract ownership
- `workflows/`
  - [testing](workflows/testing.md), [worktrees](workflows/worktrees.md) and [remote development](workflows/remote-development.md)
- `integrations/`
  - provider, MCP, and external service guidance
- `risky-areas/`
  - places where incorrect changes are expensive
- `conventions/`
  - coding contracts and repo rules

## Maintenance Rules

- Prefer one page per concrete topic.
- Avoid volatile counts unless you can verify them cheaply.
- Link to the source-of-truth file paths.
- Update the smallest relevant page instead of expanding `AGENTS.md`.
