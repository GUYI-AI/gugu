// @vitest-environment jsdom
import { beforeEach, describe, expect, it, vi } from 'vitest'

const opened = vi.hoisted(() => ({ openLink: vi.fn(), notify: vi.fn() }))
vi.mock('../../../../apps/desktop/src/platform', () => ({ platform: { kind: 'electron', capabilities: {} } }))
vi.mock('../../../../apps/desktop/src/session/renderer/lib/ipc', () => ({ rpc: { extensions: { openLink: opened.openLink } } }))
vi.mock('../../../../apps/desktop/src/lib/notices', async original => ({ ...await original<object>(), notify: opened.notify }))
const { followOpenedLink, OPEN_LINK_TARGET } = await import('../../../../apps/desktop/src/lib/guguLinks')

const chat = '11111111-1111-4111-8111-111111111111'

beforeEach(() => { opened.openLink.mockReset().mockResolvedValue({ kind: 'opened' }); opened.notify.mockReset() })

describe('a link the OS handed the desktop app', () => {
  it.each([
    [`gugu-beta://chat/${chat}`, { kind: 'chat', chatId: chat }],
    [`gugu-beta://project/${chat}`, { kind: 'chat', chatId: chat }],
    ['gugu-beta://session/s1', { kind: 'session', sessionId: 's1' }],
    ['gugu-beta://app/notes', { kind: 'app-detail', extensionId: 'notes' }],
    ['gugu-beta://ext/notes/main/a?x=1', { kind: 'app', extensionId: 'notes', tab: 'main', path: 'a', query: { x: '1' }, place: null }],
  ])('opens %s through the session host, as a click does', async (link, target) => {
    followOpenedLink(link)
    await vi.waitFor(() => expect(opened.openLink).toHaveBeenCalledOnce())
    expect(opened.openLink.mock.calls[0]![0].target).toEqual(expect.objectContaining(target))
  })

  it.each([
    ['gugu-beta://gugu.example/j/?208803.n4bQgYhMfWWaL-qgxVrQFQ', { nav: 'group_join', publicId: 208803, joinToken: '9f86d081884c7d659a2feaa0c55ad015' }],
    ['gugu-beta://gugu.example/j/?123456789', { nav: 'add_friend', query: '123456789' }],
  ])('takes the share link %s where a scan of its code goes', async (link, route) => {
    const asked: unknown[] = []
    const shell = (event: Event) => { event.preventDefault(); const { target, resolve } = (event as CustomEvent).detail; asked.push(target); resolve() }
    window.addEventListener(OPEN_LINK_TARGET, shell)
    followOpenedLink(link)
    window.removeEventListener(OPEN_LINK_TARGET, shell)
    expect(asked).toEqual([{ kind: 'share', route }])
    expect(opened.openLink).not.toHaveBeenCalled()
  })

  it.each([
    'gugu-beta://gugu.example/j/?r=0123456789AB', 'gugu-beta://unknown/thing', 'https://example.com/',
  ])('leaves %s alone and says nothing', async (link) => {
    followOpenedLink(link)
    await new Promise(resolve => setTimeout(resolve))
    expect(opened.openLink).not.toHaveBeenCalled()
    expect(opened.notify).not.toHaveBeenCalled()
  })

  it('says why an App link did not open', async () => {
    opened.openLink.mockResolvedValue({ kind: 'failed', reason: 'not-installed', name: 'notes' })
    followOpenedLink('gugu-beta://app/notes')
    await vi.waitFor(() => expect(opened.notify).toHaveBeenCalledOnce())
    expect(opened.notify.mock.calls[0]![0]).toMatchObject({ tier: 'error', title: expect.stringMatching(/notes.*(未安装|not installed)/) })
  })
})
