// @vitest-environment jsdom
import { act, type ComponentProps } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import type { extensionViewStore } from '@/session/renderer/features/extensions/extension-view-store'
import { PeekCovered } from '@/components/appSlot/peekCovered'

const fixtures = vi.hoisted(() => ({
  claim: vi.fn<typeof extensionViewStore.claim>(),
  release: vi.fn<typeof extensionViewStore.release>(),
  listed: true,
}))

vi.mock('@/session/renderer/features/extensions/extension-view-store', () => ({
  extensionViewStore: { claim: fixtures.claim, release: fixtures.release },
}))
vi.mock('@/session/renderer/features/extensions/installed-extensions', () => ({
  useInstalledApps: () => ({
    state: 'value',
    value: { residentTabContributions: fixtures.listed ? [{ kind: 'notes' }] : [] },
  }),
}))
vi.mock('react-i18next', async (importOriginal) => ({
  ...await importOriginal<typeof import('react-i18next')>(),
  useTranslation: () => ({ t: (key: string) => key }),
}))

const { ClaimedPage } = await import('@/components/appSlot/ClaimedPage')

let root: Root
let container: HTMLDivElement
let box: DOMRect
let resize: (rect: DOMRect) => void
const stopResize = vi.fn()

beforeEach(() => {
  vi.clearAllMocks()
  fixtures.claim.mockReturnValue(7)
  fixtures.listed = true
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
  box = new DOMRect(0, 0, 200, 100)
  vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockImplementation(() => box)
  vi.stubGlobal('ResizeObserver', class {
    constructor(callback: (entries: { contentRect: DOMRect }[]) => void) {
      resize = (contentRect) => callback([{ contentRect }])
    }
    observe() {}
    disconnect() { stopResize() }
  })
  container = document.body.appendChild(document.createElement('div'))
  root = createRoot(container)
})

afterEach(() => {
  if (container.isConnected) {
    act(() => root.unmount())
    container.remove()
  }
  vi.restoreAllMocks()
  vi.unstubAllGlobals()
})

function render(props: Partial<ComponentProps<typeof ClaimedPage>> = {}, covered = false) {
  return act(async () => root.render(<PeekCovered.Provider value={covered}>
    <ClaimedPage slotId="slot" chatId="chat" kind="notes" {...props} />
  </PeekCovered.Provider>))
}

it('claims the visible file slot once and follows the latest opening callback', async () => {
  const nav = { canBack: true, canForward: false }
  const firstOpen = vi.fn(() => undefined)
  const nextOpen = vi.fn(() => undefined)
  await render({ resourceChat: 'resource-chat', itemId: 'file', snapshot: 0, navigation: nav, takeOpening: firstOpen })
  const first = fixtures.claim.mock.calls[0]?.[1]
  expect(fixtures.claim).toHaveBeenCalledExactlyOnceWith('notes', expect.objectContaining({
    tabId: 'slot', chatId: 'chat', resourceChat: 'resource-chat', itemId: 'file', snapshot: 0, navigation: nav,
  }))

  await render({ resourceChat: 'resource-chat', itemId: 'file', snapshot: 0, navigation: { ...nav }, takeOpening: nextOpen })
  expect(fixtures.claim).toHaveBeenCalledOnce()
  first?.takeOpening?.()
  expect(firstOpen).not.toHaveBeenCalled()
  expect(nextOpen).toHaveBeenCalledOnce()

  act(() => root.unmount())
  container.remove()
  expect(fixtures.release).toHaveBeenCalledExactlyOnceWith('notes', 7)
  expect(stopResize).toHaveBeenCalledOnce()
})

it('retains a covered page but releases and reclaims it on later ancestor visibility changes', async () => {
  await render()
  await render({}, true)
  await act(async () => { container.style.display = 'none' })
  expect(fixtures.release).not.toHaveBeenCalled()

  await render()
  await act(async () => { container.className = 'hidden-ancestor' })
  expect(fixtures.release).toHaveBeenCalledExactlyOnceWith('notes', 7)

  await act(async () => { container.style.display = '' })
  expect(fixtures.claim).toHaveBeenCalledTimes(2)
})

it('waits for a nonzero box and handles the resident page being unavailable', async () => {
  fixtures.listed = false
  box = new DOMRect(0, 0, 0, 0)
  await render()
  expect(fixtures.claim).not.toHaveBeenCalled()
  expect(container.querySelector('[data-testid="group-app-slot-no-page"]')).not.toBeNull()

  box = new DOMRect(0, 0, 200, 100)
  await act(async () => resize(box))
  await act(async () => resize(box))
  expect(fixtures.claim).toHaveBeenCalledOnce()
})
