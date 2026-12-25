# Renderer Patterns

Paths starting with `apps/` are relative to the repository root.

## Modal System

All modals use a registry-based system. Only one modal can be active at a time.

- `apps/desktop/src/session/renderer/app/modal-registry.ts` — central registry mapping modal IDs to components
  (`createModal`, `modalRegistry`)
- `apps/desktop/src/session/renderer/lib/modal/modal-provider.tsx` — React context managing active modal state
  (`useModalContext`, `showModal`, `BaseModalProps`)
- `apps/desktop/src/session/renderer/lib/modal/modal-renderer.tsx` — renders the currently active modal
- `apps/desktop/src/session/renderer/lib/modal/modal-store.ts` — modal state store

**Adding a modal:**
1. Create the component accepting `BaseModalProps<TResult>` (provides `onSuccess` and `onClose` callbacks)
2. Register it in `apps/desktop/src/session/renderer/app/modal-registry.ts`
3. Open it via the hook:

```tsx
const { showModal } = useModalContext();
showModal('myModal', { projectId: '123', onSuccess: (result) => {...} });
```

**Rules:**
- All modals must be registered in `apps/desktop/src/session/renderer/app/modal-registry.ts`
- `showModal` is type-safe — TypeScript infers required args from the registry
- `hasActiveCloseGuard` prevents dismissal during critical operations

## View System

Views use a registry + parameterized navigation pattern.

- `apps/desktop/src/session/renderer/app/view-registry.ts` — view definitions (required `MainPanel`, optional
  `WrapView` and `TitlebarSlot`) plus navigation guards (`setupNavigationGuards`)
- Under `apps/desktop/src/session/renderer/lib/layout/`, see `provider.tsx` for the workspace view,
  `navigation-provider.tsx` for navigation and parameters, and `layout-provider.tsx` for panel layout.

**Key behaviors:**
- `navigate(viewId, params?)` (from `useNavigate`) is type-safe; params are optional when all fields are optional
- Params persist per-view (navigating away and back preserves params)
- `updateViewParams(viewId, partial)` updates params without re-navigating

**Rules:**
- Views are singletons — one per ViewId
- Add new views to `apps/desktop/src/session/renderer/app/view-registry.ts`

## PTY Frontend (`apps/desktop/src/session/renderer/lib/pty/`)

- `pty.ts` — `FrontendPty` class; subscribing fetches the main-process screen snapshot
  (`electron/session/main/core/pty/pty-screen.ts`: screen content plus terminal modes), and
  the main process hands over to live output without a gap, so there is no renderer-side
  buffer and no missed output
- `pty-session.ts` — session lifecycle
- `pty-pool-provider.tsx` — `TerminalPoolProvider` managing reusable xterm.js instances
- `pty-pane.tsx` — terminal pane component
- `prompt-injection.ts`, `pty-input-buffer.ts`, `pty-keybindings.ts`, `pty-clipboard.ts` — input handling

**Rules:**
- Historical output comes from the main-process screen snapshot; do not add renderer-side buffering
- `sessionId` format: `makePtySessionId(projectId, scopeId, leafId)` from
  `apps/desktop/src/session/shared/core/pty/ptySessionId.ts` — deterministic
- Trace panel sizing in `lib/layout/panel-resize-handle.tsx` and terminal sizing in `lib/pty/use-pty-pane-resize.ts` under the renderer.

## Reading and updating state

Start with the [client state model](../../../../docs/design/client-state-model.md).
Identify the owner of a value before adding a subscription. For server key/value
state, define the read on a replica and subscribe to the relevant key with
`useReplica(model, [id])`. [replica.ts](../../src/lib/replica.ts) owns the
underlying query. Use `useAppSettingsKey(key)` for an individual setting.

Keep write failures distinct. Remove a reversible optimistic layer on failure.
Leave a retryable outbox operation in the outbox. See the model's write rules
before choosing either path.

## State Outside React

For state that must survive React unmounts or be shared across unrelated components:

- Use the [view state table](../../src/lib/session/viewStateTable.ts) for panel state that must survive remounting.
- Cross-feature stores live in `apps/desktop/src/session/renderer/lib/stores/`.
- Existing session and project stores use selectors under `features/sessions/stores/`
  and `features/projects/stores/`. Access them through the selectors and view hooks.
