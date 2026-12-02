// @vitest-environment jsdom
import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { BrowserSettingsCard } from '@renderer/features/settings/components/BrowserSettingsCard'
import type { AppSettingsKeyApi } from '@renderer/features/settings/use-app-settings-key'
import type { useShowModal } from '@renderer/lib/modal/modal-provider'
import type { toast } from '@renderer/lib/hooks/use-toast'
import type { AppSettings } from '@shared/core/app-settings'
import type { BrowsingDataKind } from '@shared/browser'
import { fakeAppSettings } from '../../../support/appSettingsDouble'

const io = vi.hoisted(() => ({
  update: vi.fn<AppSettingsKeyApi<'browser'>['update']>(),
  confirm: vi.fn<ReturnType<typeof useShowModal<'confirmActionModal'>>>(),
  clear: vi.fn<(kind: BrowsingDataKind) => Promise<{ success: true } | { success: false; error: string }>>(),
  toast: vi.fn<typeof toast>(),
  reload: vi.fn(),
}))

const settings = {
  profiles: [{ id: 'work', name: 'Work' }],
  defaultProfileId: 'work',
  relaxCorsForLocalhost: false,
} satisfies AppSettings['browser']

vi.mock('@renderer/features/settings/use-app-settings-key', () => ({
  useAppSettingsKey: () => fakeAppSettings(settings, { update: io.update }),
}))
vi.mock('@renderer/localization/use-session-messages', () => ({
  useSessionMessages: () => ({ translate: (key: string) => key }),
}))
vi.mock('@/lib/replica', () => ({
  replica: () => ({}),
  useReplica: () => ({ state: 'unknown' }),
  retryOf: () => undefined,
}))
vi.mock('@renderer/lib/modal/modal-provider', () => ({ useShowModal: () => io.confirm }))
vi.mock('@renderer/lib/hooks/use-toast', () => ({ toast: io.toast }))
vi.mock('@renderer/lib/ipc', () => ({ rpc: { browser: { clearBrowsingData: io.clear } } }))
vi.mock('@renderer/features/browser/browser-session-store', () => ({
  browserSessionStore: { activeSessions: [{ browserId: 'focused' }, { browserId: 'unmounted' }] },
}))
vi.mock('@renderer/features/browser/browser-controls-registry', () => ({
  browserControlsRegistry: { get: (id: string) => id === 'focused' ? { adapter: { reload: io.reload } } : undefined },
}))

let root: Root
let container: HTMLDivElement

beforeEach(async () => {
  vi.clearAllMocks()
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
  container = document.createElement('div')
  document.body.append(container)
  root = createRoot(container)
  await act(async () => { root.render(<BrowserSettingsCard />) })
})

afterEach(async () => {
  await act(async () => { root.unmount() })
  container.remove()
  vi.unstubAllGlobals()
})

function button(label: string) {
  const match = Array.from(container.querySelectorAll('button')).find((element) =>
    element.getAttribute('aria-label') === label || element.textContent?.trim() === label,
  )
  if (!match) throw new Error(`Missing button: ${label}`)
  return match
}

async function click(label: string) {
  await act(async () => { button(label).click() })
}

function profileInput() {
  const field = container.querySelector<HTMLInputElement>('input[aria-label="browserSettings.newProfileLabel"]')
  if (!field) throw new Error('New profile input did not open')
  return field
}

function applyConfirmation() {
  const options = io.confirm.mock.lastCall?.[0]
  if (!options?.onSuccess) throw new Error('Clear browsing data did not ask for confirmation')
  return options.onSuccess({ dontAskAgain: false, scopeChecked: false, optionChecked: false })
}

describe('BrowserSettingsCard', () => {
  it('trims a new profile name and gives it a unique id', async () => {
    await click('browserSettings.addProfile')
    profileInput().value = '  Work  '
    await click('browserSettings.saveNewProfile')
    expect(io.update).toHaveBeenCalledExactlyOnceWith({
      profiles: [{ id: 'work', name: 'Work' }, { id: 'work-2', name: 'Work' }],
    })
    expect(container.querySelector('input[aria-label="browserSettings.newProfileLabel"]')).toBeNull()
  })

  it('cancels profile entry by Escape and ignores a blank name', async () => {
    await click('browserSettings.addProfile')
    await act(async () => {
      profileInput().dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }))
    })
    expect(container.querySelector('input[aria-label="browserSettings.newProfileLabel"]')).toBeNull()

    await click('browserSettings.addProfile')
    profileInput().value = '  '
    await click('browserSettings.saveNewProfile')
    expect(io.update).not.toHaveBeenCalled()
  })

  it('waits for confirmation and reloads active sessions when the selected category is cleared', async () => {
    type ClearResult = Awaited<ReturnType<typeof io.clear>>
    const request = Promise.withResolvers<ClearResult>()
    io.clear.mockReturnValueOnce(request.promise)
    await click('browserSettings.showBrowsingDataOptions')
    await click('browserSettings.categoryCookiesAction')
    expect(io.confirm).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({
      title: 'browserSettings.confirmCookiesTitle',
      variant: 'destructive',
    }))
    expect(io.clear).not.toHaveBeenCalled()

    await act(async () => { applyConfirmation() })
    expect(io.clear).toHaveBeenCalledExactlyOnceWith('cookies')
    expect(button('browserSettings.clearAllBrowsingData').disabled).toBe(true)
    await act(async () => { request.resolve({ success: true }) })
    expect(io.reload).toHaveBeenCalledTimes(1)
    expect(io.toast).toHaveBeenCalledExactlyOnceWith({ title: 'browserSettings.clearedToast' })
    expect(button('browserSettings.clearAllBrowsingData').disabled).toBe(false)
  })

  it('shows a destructive notice after a failed clear and leaves sessions alone', async () => {
    io.clear.mockResolvedValueOnce({ success: false, error: 'Cannot clear' })
    await click('browserSettings.clearAllBrowsingData')
    await act(async () => { applyConfirmation() })
    expect(io.clear).toHaveBeenCalledExactlyOnceWith('all')
    expect(io.reload).not.toHaveBeenCalled()
    expect(io.toast).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({
      title: 'browserSettings.clearBrowsingDataFailed',
      variant: 'destructive',
    }))
    expect(button('browserSettings.clearAllBrowsingData').disabled).toBe(false)
  })
})
