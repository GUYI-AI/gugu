import { act } from 'react'
import { afterEach, expect, it, vi } from 'vitest'
import { EXTENSION_WIDGET_READY_API_VERSION } from '@shared/extensions/bridge-protocol'
import { AppPage } from '@renderer/features/apps/app-view-layer'
import { createReactHarness } from '../../../../../../../tests/support/testHarness'
import { until } from '../../../../../../../tests/support/awaitCondition'
import '@/styles/tokens.css'
import '@renderer/index.css'

const saved = vi.hoisted(() => ({ put: vi.fn(async () => true), capture: vi.fn(async () => ({ success: true, data: 'data:image/png;base64,fixture' })) }))
vi.mock('@/lib/messages/widgetSnapshots', async original => ({ ...(await original<object>()),
  widgetSnapshots: { capture: () => ({ accountId: 'reader', generation: 1 }), put: saved.put },
  widgetSnapshotWebP: async () => new Blob(['picture'], { type: 'image/webp' }),
}))
vi.mock('@/store/theme', async original => ({ ...(await original<object>()), useTheme: () => ({ theme: 'light' }) }))
vi.mock('@renderer/features/apps/installed-apps', async original => {
  const installed = { withheld: () => null, manifestFor: (id: string) => id === 'ready' ? { apiVersion: EXTENSION_WIDGET_READY_API_VERSION } : undefined }
  return { ...(await original<object>()), useInstalledApps: () => ({ state: 'value', stale: false, error: null, value: installed }),
    peekInstalledApps: () => installed, peekInstalledAppsTracked: () => installed, fetchInstalledApps: async () => installed }
})

let harness: ReturnType<typeof createReactHarness>, slot: HTMLElement
afterEach(() => {
  harness?.cleanup()
  slot?.remove()
  vi.useRealTimers()
  saved.capture.mockClear(); saved.put.mockClear()
  vi.unstubAllGlobals()
})

async function mount(app = 'snapshot') {
  harness = createReactHarness()
  slot = harness.container
  Object.assign(slot.style, { position: 'fixed', top: '20px', left: '20px', width: '400px', height: '200px' })
  const painted = vi.fn()
  const bind = vi.fn(async () => ({ success: true }))
  vi.stubGlobal('electronAPI', { eventOn: () => () => {}, invoke: async (channel: string) => {
    if (channel === 'extensions.activate') return { success: true, data: { partition: 'snapshot', entryUrl: 'about:blank' } }
    if (channel === 'extensions.bindSurface') return bind()
    if (channel === 'extensions.captureWidget') return saved.capture()
    if (channel === 'extensions.reportLayout' || channel === 'log:write') return { success: true }
    throw new Error(`Unexpected bridge call: ${channel}`)
  } })
  const widget = { id: 'widget', originMessageId: 'origin', messageId: 'reference', data: {}, senderId: 'sender' }
  const target = { workspace: null, conversation: 'chat', tabId: 'widget:widget', widget }
  await harness.render(<AppPage extensionId={app} kind={`${app}.main`} inline={target} accountId="reader" onPainted={painted} />)
  await until('the guest is mounted in the bubble\'s own box', () => !!harness.container.querySelector('webview'))
  // In the document flow, inside the slot: the list moves it with the bubble, no layer copies its position.
  const box = harness.container.querySelector<HTMLElement>('[data-extension-view]')!
  expect(box.parentElement).toBe(slot)
  expect(box.className).not.toContain('bg-background')
  const guest = harness.container.querySelector('webview')!
  Object.assign(guest, { getWebContentsId: () => 123 })
  return { guest, box, bind, painted }
}

it('draws a widget page in its bubble, clear until painted, and saves its picture at most every two seconds', async () => {
  const { guest, box, bind, painted } = await mount()
  act(() => guest.dispatchEvent(new Event('dom-ready')))
  await until('the guest is bound through the normal bridge', () => bind.mock.calls.length === 1)
  await Promise.resolve()
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'performance'] })
  const send = (channel: string) => guest.dispatchEvent(Object.assign(new Event('ipc-message'), { channel, args: [] }))
  act(() => send('gugu-page-painted'))
  await vi.advanceTimersByTimeAsync(0)
  expect(painted).toHaveBeenLastCalledWith(true)
  expect(box.className).toContain('bg-background')
  expect(saved.capture).toHaveBeenCalledTimes(1)
  await vi.advanceTimersByTimeAsync(250)
  send('gugu-widget-changed')
  await vi.advanceTimersByTimeAsync(1000)
  expect(saved.capture).toHaveBeenCalledTimes(1)
  await vi.advanceTimersByTimeAsync(750)
  expect(saved.capture).toHaveBeenCalledTimes(2)
  expect(saved.put).toHaveBeenCalledTimes(2)
  send('gugu-widget-changed')
  slot.style.display = 'none'
  await vi.advanceTimersByTimeAsync(2000)
  expect(saved.capture).toHaveBeenCalledTimes(2)
})

it.each([
  { app: 'snapshot', loaded: true, elapsed: 0 },
  { app: 'snapshot', loaded: true, elapsed: 80 },
  { app: 'snapshot', loaded: false, elapsed: 2_800 },
  { app: 'ready', loaded: false, elapsed: 9_800 },
])('does not reveal a replacement widget on the old guest’s timer ($app, $elapsed ms)', async ({ app, loaded, elapsed }) => {
  const { guest, box, painted } = await mount(app)
  const reload = vi.fn()
  Object.assign(guest, { reload })
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'requestAnimationFrame', 'cancelAnimationFrame'] })
  const emit = (event: string) => act(() => guest.dispatchEvent(new Event(event)))
  emit('dom-ready')
  if (loaded) emit('did-finish-load')
  await vi.advanceTimersByTimeAsync(elapsed)
  emit('render-process-gone')
  expect(reload).toHaveBeenCalledOnce()
  emit('dom-ready')
  await act(async () => { await vi.advanceTimersByTimeAsync(600) })
  expect(painted).toHaveBeenLastCalledWith(false)
  expect(saved.capture).not.toHaveBeenCalled()
  expect(guest.className).toContain('opacity-0')
  const channel = app === 'ready' ? 'gugu-page-ready' : 'gugu-page-painted'
  act(() => guest.dispatchEvent(Object.assign(new Event('ipc-message'), { channel, args: [] })))
  expect(painted).toHaveBeenLastCalledWith(true)
  expect(box.className).toContain('bg-background')
})
