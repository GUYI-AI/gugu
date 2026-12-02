// @vitest-environment jsdom
import { act, type ComponentProps } from 'react'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { TerminalModelMenu } from '@renderer/features/sessions/view/terminal-model-menu'
import { createReactHarness } from '../../../support/testHarness'

const wire = vi.hoisted(() => ({
  reload: vi.fn(), showConfirm: vi.fn(), retryCatalog: vi.fn(), retryStartup: vi.fn(),
  refreshCatalog: vi.fn(), refreshHarness: vi.fn(), rememberEffort: vi.fn(),
  translate: (key: string) => key,
  models: { old: { name: 'Old' }, chosen: { name: 'Chosen' } },
}))

vi.mock('@gugu/session-ui/react/components', async (original) => {
  const actual = await original<typeof import('@gugu/session-ui/react/components')>()
  return {
    ...actual,
    ComposerModelMenu: ({ selectedModel, disabled, onModelChange }: ComponentProps<typeof actual.ComposerModelMenu>) =>
      <button type="button" data-testid="pick-model" disabled={disabled} onClick={() => onModelChange?.('chosen')}>{selectedModel}</button>,
  }
})
vi.mock('@renderer/features/sessions/session-reload-confirm', () => ({
  SessionReloadConfirm: ({ open, target, onConfirm }: { open: boolean; target: string; onConfirm: () => void }) =>
    open ? <button type="button" data-testid="confirm-reload" onClick={onConfirm}>{target}</button> : null,
}))
vi.mock('@renderer/features/sessions/request-session-reload', () => ({ requestSessionReload: wire.reload }))
vi.mock('@renderer/features/sessions/stores/session-registry', () => ({ sessionRegistry: { get: () => undefined } }))
vi.mock('@renderer/features/sessions/stores/session-startup-failures', () => ({ sessionStartupFailures: { retry: wire.retryStartup } }))
vi.mock('@renderer/lib/machine-routing', () => ({ machineRegistry: { machineOf: () => undefined } }))
vi.mock('@renderer/lib/modal/modal-provider', async (original) => ({
  ...await original<object>(), useShowModal: () => wire.showConfirm,
}))
vi.mock('@renderer/lib/electron-api', async (original) => ({
  ...await original<object>(), findSessionHostBridge: () => undefined,
}))
vi.mock('@renderer/lib/stores/use-agents', () => ({ useAgents: () => ({ state: 'unknown' }) }))
vi.mock('@renderer/lib/stores/use-codex-preparation-notice', () => ({ useCodexPreparationNotice: () => undefined }))
vi.mock('@renderer/localization/use-session-messages', () => ({ useSessionMessages: () => ({ translate: wire.translate }) }))
vi.mock('@renderer/features/sessions/session-config/platform-model-catalog', () => ({
  usePlatformModelCatalog: () => ({ models: [], known: true, refresh: wire.refreshCatalog, retry: wire.retryCatalog }),
}))
vi.mock('@renderer/features/sessions/session-config/use-harness-model-options', () => ({
  useHarnessModelOptions: () => ({ options: wire.models, state: 'known', refresh: wire.refreshHarness }),
}))
vi.mock('@renderer/features/sessions/session-config/use-composer-model-options', () => ({
  useComposerModelOptions: () => wire.models, composerModelFooter: () => ({}),
}))
vi.mock('@renderer/features/sessions/session-config/effort-options', () => ({
  localizeEffortOptions: () => null, resolveComposerTargetEfforts: () => null,
}))
vi.mock('@renderer/features/sessions/session-config/last-live-effort', () => ({
  pickedEffort: () => undefined, rememberPickedEffort: wire.rememberEffort,
}))
vi.mock('@/lib/replica', async (original) => ({
  ...await original<object>(), useReplica: () => ({ state: 'unknown' }),
}))

let harness: ReturnType<typeof createReactHarness>
beforeEach(() => {
  vi.clearAllMocks()
  wire.reload.mockReset()
  harness = createReactHarness()
})
afterEach(() => { harness.cleanup() })

async function open(notStarted = false) {
  await harness.render(<TerminalModelMenu sessionId="terminal-a" providerId="codex" recordedModel="old" notStarted={notStarted} />)
}
function button(id: string) {
  return harness.container.querySelector<HTMLButtonElement>(`[data-testid="${id}"]`)
}
async function click(id: string) {
  const control = button(id)
  expect(control?.disabled).toBe(false)
  await act(async () => { control?.click() })
}

it('waits for confirmation before switching a running terminal and shows the applied selection', async () => {
  wire.reload.mockResolvedValue({ ok: true })
  await open()
  expect(button('pick-model')?.textContent).toBe('old')
  await click('pick-model')
  expect(button('confirm-reload')?.textContent).toBe('Chosen')
  expect(wire.reload).not.toHaveBeenCalled()
  await click('confirm-reload')
  expect(wire.reload).toHaveBeenCalledExactlyOnceWith({
    sessionId: 'terminal-a', reason: 'model-switch', model: 'chosen', modelSource: 'own',
  })
  expect(button('pick-model')?.textContent).toBe('chosen')
  expect(button('confirm-reload')).toBeNull()
  expect(wire.retryCatalog).toHaveBeenCalledOnce()
})

it('records a new selection and retries first startup without showing a restart confirmation', async () => {
  wire.reload.mockResolvedValue({ ok: true, notStarted: true })
  await open(true)
  await click('pick-model')
  expect(wire.reload).toHaveBeenCalledOnce()
  expect(wire.retryStartup).toHaveBeenCalledExactlyOnceWith('terminal-a')
  expect(button('confirm-reload')).toBeNull()
})

it('keeps the recorded selection and reports a reload failure', async () => {
  wire.reload.mockResolvedValue({ ok: false, error: 'Cannot reload this terminal' })
  await open()
  await click('pick-model')
  await click('confirm-reload')
  expect(wire.showConfirm).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({
    title: 'chat.modelSwitchFailedTitle', description: 'Cannot reload this terminal', confirmLabel: 'common.close',
  }))
  expect(button('pick-model')?.textContent).toBe('old')
  expect(wire.retryCatalog).not.toHaveBeenCalled()
})
