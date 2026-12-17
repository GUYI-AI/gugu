# Renderer

Paths below start at `apps/desktop/src/session/renderer/`.

## Main entry points

- [embedded.tsx](../../src/session/renderer/embedded.tsx) publishes the session page mount and unmount functions to the host.
- `App.tsx` composes the top-level providers.
- `app/workspace.tsx` brings the sidebar, keyboard handling and workspace layout together.
- `app/view-registry.ts` lists the views, including `app/home-view.tsx` and the session views.
- `app/modal-registry.ts` and `app/app-menu-events.tsx` handle modal registration and app menu events.
- `lib/ipc.ts` creates the typed RPC client and event emitter.

## Feature areas

Inside `features/`, start with `sessions/` for session creation, ACP, session configuration
and stores. See `sessions/stores/session-selectors.ts` and `projects/stores/project-selectors.ts`
for access by ID. The sidebar, tabs and remote hosts have their own directories.

The [MCP guide](../integrations/mcp.md) distinguishes the per-session panel
from the library. Other features include `settings/`, `integrations/`,
`automations/`, `browser/` and `command-palette/`.

## Shared Renderer Infrastructure (`apps/desktop/src/session/renderer/lib/`)

- `ipc.ts` — typed RPC client and event emitter
- `modal/` — modal provider, renderer, store, and close-guard infrastructure
- `layout/` — workspace layout, navigation and panel resizing
- `commands/` — command registry (`registry.ts`) and view-level `commandProvider` hooks
- `pty/` — frontend PTY sessions, pool provider, panes, prompt injection
- `text-model/`, `codemirror/`, `editor/` — file text models and the CodeMirror editors
- `stores/` — cross-feature stores (navigation, host state and resource monitoring)
- `providers/`, `hooks/`, `components/`, `ui/`, `theme/` — shared providers, hooks, and UI primitives

## Tests

- Renderer unit tests: `apps/desktop/src/session/renderer/tests/`
- Playwright-backed browser tests: `apps/desktop/src/session/renderer/tests/browser/`

## When Editing Here

- Follow the [renderer conventions](../conventions/renderer-patterns.md) for modal, view, PTY and store patterns.
- Register new modals in `app/modal-registry.ts` and new views in `app/view-registry.ts`.
- For a typed call such as `rpc.sessionCreate.createAndProvisionSession(params)`, follow the [IPC guide](../conventions/ipc.md).
