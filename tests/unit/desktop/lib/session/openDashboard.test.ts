import { autorun } from 'mobx'
import { resetInstallationCapabilitiesForTest } from '@gugu/core/cloud/optionalServices'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

const invoke = vi.fn()
const shell = { kind: 'electron' }
vi.mock('../../../../../apps/desktop/src/lib/supabase', () => ({ dataClient: { functions: { invoke: (...args: unknown[]) => invoke(...args) } } }))
const warn = vi.fn()
vi.mock('../../../../../apps/desktop/src/lib/log', () => ({ rendererLogger: () => ({ debug: vi.fn(), info: vi.fn(), warn: (...a: unknown[]) => warn(...a), error: vi.fn() }) }))
vi.mock('@/platform', () => ({ platform: { get kind() { return shell.kind } } }))
vi.mock('@capacitor/core', () => ({ Capacitor: { isNativePlatform: () => false, getPlatform: () => 'web' } }))

const { openDashboard } = await import('../../../../../apps/desktop/src/lib/session/openDashboard')
const { billingPanelAvailable, canPurchaseHere, dashboardUrl } = await import('../../../../../apps/desktop/src/lib/session/appLinks')

const settle = () => new Promise((resolve) => setTimeout(resolve, 20))
let open: ReturnType<typeof vi.fn>
beforeEach(() => {
  invoke.mockReset()
  warn.mockReset()
  shell.kind = 'electron'
  open = vi.fn()
  vi.stubGlobal('window', { open })
  vi.stubGlobal('__GUGU_SERVER_CHANNEL__', 'stable')
  vi.stubGlobal('__GUGU_BACKEND__', { site: 'https://gugu.nextmind.space', siteSharesLogin: true })
})
afterEach(() => vi.unstubAllGlobals())

describe('openDashboard', () => {
  it('refreshes observed billing links when the capability answer arrives', () => {
    const answers: boolean[] = []
    const stop = autorun(() => { answers.push(billingPanelAvailable()) })
    try {
      resetInstallationCapabilitiesForTest(null)
      resetInstallationCapabilitiesForTest({ release: 'test', capabilities: new Set(['billing']) })
      expect(answers).toEqual([true, false, true])
    } finally { stop() }
  })

  it('does not open a tab or request a handoff without billing, even on stable', async () => {
    shell.kind = 'web'
    for (const answer of [null, { release: 'test', capabilities: new Set(['platform_models']) }]) {
      resetInstallationCapabilitiesForTest(answer)
      openDashboard()
      await settle()
      expect(open).not.toHaveBeenCalled()
      expect(invoke).not.toHaveBeenCalled()
    }
  })

  it('opens the bills page with the handed-over login in the fragment, never in the query', () => {
    expect(dashboardUrl()).toBe('https://gugu.nextmind.space/dashboard/#billing')
    expect(dashboardUrl('a/b')).toBe('https://gugu.nextmind.space/dashboard/#billing&handoff=a%2Fb')
  })

  it('asks dashboard-handoff with its own session and opens the dashboard with that token', async () => {
    invoke.mockResolvedValue({ data: { token_hash: 'h1', type: 'magiclink' }, error: null })
    openDashboard()
    await settle()
    expect(invoke).toHaveBeenCalledWith('dashboard-handoff', { body: {}, timeout: 4000 })
    expect(open).toHaveBeenCalledWith('https://gugu.nextmind.space/dashboard/#billing&handoff=h1', '_blank', 'noopener,noreferrer')
  })

  it('without a token (signed out, network, function error) opens the plain dashboard and says why in the log', async () => {
    invoke.mockResolvedValue({ data: null, error: new Error('FunctionsHttpError 401') })
    openDashboard()
    await settle()
    expect(open).toHaveBeenCalledWith('https://gugu.nextmind.space/dashboard/#billing', '_blank', 'noopener,noreferrer')
    expect(warn).toHaveBeenCalledWith({ reason: 'FunctionsHttpError 401' }, expect.stringMatching(/dashboard-handoff/))
  })

  it('a Beta or development build buys in the app and links no bills page: the official panel has other accounts', async () => {
    // Beta builds are baked with the shared test database; the production panel knows none of its orders.
    vi.stubGlobal('__GUGU_SERVER_CHANNEL__', 'beta')
    vi.stubGlobal('__GUGU_BACKEND__', { site: 'https://gugu.nextmind.space' })
    for (const kind of ['electron', 'web']) {
      shell.kind = kind
      expect(canPurchaseHere()).toBe(true)
      expect(billingPanelAvailable()).toBe(false)
      openDashboard()
      await settle()
      expect(invoke).not.toHaveBeenCalled()
      expect(open).not.toHaveBeenCalled()
    }
  })

  it('a build with its own site keeps the link, opened without handing over a login', async () => {
    vi.stubGlobal('__GUGU_SERVER_CHANNEL__', 'beta')
    vi.stubGlobal('__GUGU_BACKEND__', { site: 'https://panel.example.com' })
    expect(billingPanelAvailable()).toBe(true)
    openDashboard()
    await settle()
    expect(invoke).not.toHaveBeenCalled()
    expect(open).toHaveBeenCalledTimes(1)
  })

  it('on the web version reserves the tab during the click, then navigates it without an opener', async () => {
    shell.kind = 'web'
    const tab = { opener: {} as unknown, location: { replace: vi.fn() } }
    open.mockReturnValue(tab)
    let answer!: (value: unknown) => void
    invoke.mockReturnValue(new Promise((resolve) => { answer = resolve }))
    openDashboard()
    expect(open).toHaveBeenCalledTimes(1)
    expect(open).toHaveBeenCalledWith('about:blank', '_blank')
    answer({ data: { token_hash: 'h2' }, error: null })
    await settle()
    expect(tab.opener).toBeNull()
    expect(tab.location.replace).toHaveBeenCalledWith('https://gugu.nextmind.space/dashboard/#billing&handoff=h2')
    expect(open).toHaveBeenCalledTimes(1)
  })

  it('a second click while the login is still being fetched asks for no second one and opens no second tab', async () => {
    // Minting replaces the user's unused one-time login: a second mint would leave the first tab with a dead link.
    for (const kind of ['electron', 'web']) {
      shell.kind = kind
      invoke.mockReset()
      open.mockReset()
      const tab = { opener: {} as unknown, location: { replace: vi.fn() } }
      open.mockReturnValue(tab)
      let answer!: (value: unknown) => void
      invoke.mockReturnValue(new Promise((resolve) => { answer = resolve }))
      openDashboard()
      openDashboard()
      await settle()
      expect(invoke).toHaveBeenCalledTimes(1)
      answer({ data: { token_hash: 'h3' }, error: null })
      await settle()
      expect(open).toHaveBeenCalledTimes(1)
      // Once it has opened, the next click works again.
      invoke.mockResolvedValue({ data: { token_hash: 'h4' }, error: null })
      openDashboard()
      await settle()
      expect(invoke).toHaveBeenCalledTimes(2)
    }
  })
})
