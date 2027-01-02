// @vitest-environment jsdom
import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

const native = vi.hoisted(() => ({ values: new Map<string, string>(), engine: { start: vi.fn(), enter: vi.fn(), stop: vi.fn() }, created: vi.fn() }))
vi.mock('@capacitor/core', () => ({
  Capacitor: { isNativePlatform: () => true, getPlatform: () => 'ios' },
  registerPlugin: () => ({
    get: async ({ key }: { key: string }) => ({ value: native.values.get(key) ?? null }),
    write: async ({ key, value }: { key: string; value: string }) => { native.values.set(key, value) },
    remove: async ({ key }: { key: string }) => { native.values.delete(key) },
  }),
}))
vi.mock('react-i18next', async original => ({ ...await original<object>(), useTranslation: () => ({ t: (key: string) => key }) }))
vi.mock('../../../apps/desktop/src/mobile/opening/engine', () => ({
  loadOpeningFont: async () => {},
  Opening: class { constructor(_host: HTMLElement, options: unknown) { native.created(options); return native.engine } },
}))

const src = '../../../apps/desktop/src'
const flag = () => localStorage.getItem('gugu.opening')
const layer = () => document.querySelector('[data-testid="phone-opening"]')
let root: Root | undefined

async function mount() {
  const { PhoneOpening } = await import(`${src}/mobile/opening/PhoneOpening`)
  const container = document.body.appendChild(document.createElement('div'))
  root = createRoot(container)
  await act(async () => root!.render(<><img className="gugu-auth-phone-illustration" alt="" /><PhoneOpening /></>))
  await act(() => vi.dynamicImportSettled())
}

beforeEach(() => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
  vi.resetModules()
  vi.clearAllMocks()
  native.values.clear()
  localStorage.clear()
  vi.stubGlobal('matchMedia', () => ({ matches: false, addEventListener: () => {}, removeEventListener: () => {} }))
})
afterEach(async () => {
  await act(async () => root?.unmount())
  root = undefined
  document.body.replaceChildren()
  vi.useRealTimers()
  vi.unstubAllGlobals()
})

describe('which open gets the opening screen', () => {
  it('marks it only when the native sign-in store was never written', async () => {
    const { mainAuthSessionStorage, MAIN_AUTH_STORAGE_KEY } = await import(`${src}/lib/supabase`)
    await mainAuthSessionStorage.storage.getItem(MAIN_AUTH_STORAGE_KEY)
    expect(flag()).toBe('pending')

    localStorage.clear()
    // The same device afterwards: signed out, or an install that ran before this screen existed.
    await mainAuthSessionStorage.storage.getItem(MAIN_AUTH_STORAGE_KEY)
    expect(flag()).toBeNull()
  })

  it('draws nothing on any other open', async () => {
    await mount()
    expect(layer()).toBeNull()
    expect(native.created).not.toHaveBeenCalled()
  })
})

describe('the opening screen', () => {
  beforeEach(() => localStorage.setItem('gugu.opening', 'pending'))

  it('flies in on its own and counts as seen when done', async () => {
    vi.useFakeTimers()
    await mount()
    expect(native.engine.start).toHaveBeenCalled()
    await act(() => vi.advanceTimersByTimeAsync(3900))
    expect(native.engine.enter).toHaveBeenCalled()
    await act(async () => { native.created.mock.calls[0]![0].onDone(); await vi.advanceTimersByTimeAsync(30) })
    expect(layer()).toBeNull()
    expect(flag()).toBeNull()
  })

  it('is seen the moment it is skipped', async () => {
    vi.useFakeTimers()
    await mount()
    const button = document.querySelector('button')!
    expect(button.textContent).toBe('auth.openingSkip')
    await act(async () => button.click())
    expect(flag()).toBeNull()
    await act(() => vi.advanceTimersByTimeAsync(200))
    expect(layer()).toBeNull()
  })

  it('gets out of the way of the sign-in page when drawing fails', async () => {
    native.created.mockImplementationOnce(() => { throw new Error('no WebGL2') })
    await mount()
    expect(layer()).toBeNull()
    expect(flag()).toBeNull()
  })

  it('never covers the sign-in page for long', async () => {
    vi.useFakeTimers()
    await mount()
    await act(() => vi.advanceTimersByTimeAsync(12_000))
    expect(layer()).toBeNull()
  })
})

describe('the startup animation before it', () => {
  const start = async () => {
    const host = document.createElement('div')
    host.setAttribute('data-gugu-boot', '')
    document.body.replaceChildren(host)
    Reflect.deleteProperty(document, 'startupContinuity')
    const motion = await import(`${src}/lib/platform/startup-motion`)
    const handle = motion.startStartupMotion({ palette: { background: '#fff', foregroundRgb: '0,0,0' } })!
    return { host, handle, motion }
  }

  it('is not played on the open the opening screen may follow', async () => {
    expect((await start()).host.childElementCount).toBe(0)
  })

  it('leaves the native splash up until the page has content', async () => {
    const { host, handle, motion } = await start()
    const frame = vi.fn(), content = vi.fn()
    void handle.frameReady.then(frame, () => {})
    motion.subscribeStartupContentReady(content)
    await new Promise(resolve => setTimeout(resolve, 100))
    expect(frame).not.toHaveBeenCalled()

    motion.commitStartupContent()
    await expect(handle.frameReady).rejects.toThrow('Startup replaced by content')
    expect(content).toHaveBeenCalledOnce()
    expect(host.isConnected).toBe(false)
  })

  it('plays as before on every other open', async () => {
    localStorage.setItem('app-theme', 'light')
    expect((await start()).host.querySelector('iframe')).not.toBeNull()
  })
})
