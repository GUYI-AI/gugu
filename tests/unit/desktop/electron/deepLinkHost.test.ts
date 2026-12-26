import { afterEach, describe, expect, it, vi } from 'vitest'

const handlers = vi.hoisted(() => new Map<string, (...args: never[]) => void>())
const electron = vi.hoisted(() => ({ relaunch: vi.fn(), quit: vi.fn() }))
vi.mock('electron', () => ({ app: { ...electron, on: (name: string, handler: (...args: never[]) => void) => { handlers.set(name, handler) } } }))
vi.mock('@gugu/edition/shared', async original => {
  const actual = await original<typeof import('@gugu/edition/shared')>()
  return { ...actual, edition: { ...actual.edition, isAccountLink: (link: string) => link.includes('invitation_token') } }
})
const { installDeepLinkHost } = await import('../../../../apps/desktop/electron/deep-link-host')
const { scheduleDesktopRelaunch } = await import('../../../../apps/desktop/electron/desktop-relaunch')

const argv = process.argv
afterEach(() => { process.argv = argv; handlers.clear(); vi.useRealTimers(); electron.relaunch.mockClear() })

function start(...links: string[]) {
  process.argv = ['/gugu', '--flag', ...links]
  vi.stubEnv('GUGU_TIER', 'beta')
  const send = vi.fn(), focus = vi.fn()
  const state = { mainWindow: null as { isDestroyed: () => boolean; webContents: { send: typeof send } } | null }
  const host = installDeepLinkHost({ state: state as never, focusMainWindow: focus })
  const fire = (name: string, ...args: unknown[]) => (handlers.get(name) as (...args: unknown[]) => void)(...args)
  return { ...host, send, focus, fire, openWindow: () => { state.mainWindow = { isDestroyed: () => false, webContents: { send } } } }
}

describe('links the OS hands the desktop app', () => {
  it('keeps the link this start was made with until the signed-in page opens it, once', () => {
    const at = start('gugu-beta://app/notes')
    expect(at.openedLinks.take()).toEqual(['gugu-beta://app/notes'])
    expect(at.openedLinks.take()).toEqual([])
    expect(at.openedLinks.takeToOpen()).toEqual(['gugu-beta://app/notes'])
    expect(at.openedLinks.takeToOpen()).toEqual([])
  })

  it('gives sign-in answers and invitations to the sign-in screen only', () => {
    const invitation = 'gugu-beta://team/invite?region=cn#invitation_token=x', at = start(invitation)
    at.fire('second-instance', {}, ['/gugu', 'gugu-beta://auth/callback?code=c'])
    expect(at.openedLinks.take()).toEqual([invitation, 'gugu-beta://auth/callback?code=c'])
    expect(at.openedLinks.takeToOpen()).toEqual([])
  })

  // Windows does not start with two links in a row that no `--` stands before.
  it.each([
    ['nothing once all are opened', true, []], ['one not opened yet', false, ['gugu-beta://app/notes']],
    ['two not opened yet', false, ['gugu-beta://app/notes', 'gugu-beta://session/s1']],
  ])('starts again without its first link and takes along %s, after one `--`', async (_name, opened, links) => {
    const at = start('--', 'gugu-beta://team/invite#invitation_token=x', 'gugu-beta://app/notes')
    if (links.length !== 1) at.fire('second-instance', {}, ['/gugu', 'gugu-beta://session/s1'])
    if (opened) at.openedLinks.takeToOpen()
    vi.useFakeTimers({ toFake: ['setTimeout'] })
    await scheduleDesktopRelaunch({ info: vi.fn(), warn: vi.fn(), error: vi.fn() } as never)
    expect(electron.relaunch.mock.calls).toEqual([[{ args: ['--flag', '--', ...links] }]])
  })

  it('opens the link the last run handed over, as one of its arguments', () => {
    const invitation = 'gugu-beta://team/invite?region=cn#invitation_token=x', state = { mainWindow: null }
    process.argv = ['/gugu']
    vi.stubEnv('GUGU_TIER', 'beta')
    expect(installDeepLinkHost({ state, focusMainWindow: vi.fn(), handedOver: invitation }).openedLinks.take()).toEqual([invitation])
    expect(installDeepLinkHost({ state, focusMainWindow: vi.fn(), handedOver: 'https://example.com/' }).openedLinks.take()).toEqual([])
  })

  it('keeps one macOS hands over before there is a window', () => {
    const at = start(), preventDefault = vi.fn()
    at.fire('open-url', { preventDefault }, 'gugu-beta://chat/1')
    expect(preventDefault).toHaveBeenCalledOnce()
    at.openWindow()
    expect(at.openedLinks.takeToOpen()).toEqual(['gugu-beta://chat/1'])
  })

  it('brings the window up and tells its page of a link opened while the app runs', () => {
    const at = start()
    at.openWindow()
    at.fire('second-instance', {}, ['/gugu', '--flag', 'gugu-beta://session/s1'])
    at.fire('open-url', { preventDefault: vi.fn() }, 'gugu-beta://session/s2')
    expect(at.focus).toHaveBeenCalledTimes(2)
    expect(at.send.mock.calls).toEqual([['opened-links:available'], ['opened-links:available']])
    expect(at.openedLinks.takeToOpen()).toEqual(['gugu-beta://session/s1', 'gugu-beta://session/s2'])
  })

  it('leaves the links of another build and of the web alone', () => {
    const at = start('https://example.com/')
    at.fire('second-instance', {}, ['/gugu', 'gugu://app/notes'])
    at.fire('open-url', { preventDefault: vi.fn() }, 'https://example.com/')
    expect(at.openedLinks.take()).toEqual([])
  })
})
