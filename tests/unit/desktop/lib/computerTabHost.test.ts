import { beforeEach, describe, expect, it, vi } from 'vitest'

const f = vi.hoisted(() => ({
  pages: new Map<number, unknown>(), binding: new Map<number, unknown>(),
  server: { existingPage: vi.fn(), pageFor: vi.fn(), closeSession: vi.fn() }, beside: vi.fn(), read: vi.fn(), member: vi.fn(), browser: vi.fn(), openPane: vi.fn(async () => 'web-1'), act: vi.fn(), giveBack: vi.fn(async () => {}), view: vi.fn(),
}))
vi.mock('electron', () => ({ webContents: { fromId: (id: number) => f.pages.get(id) } }))
vi.mock('../../../../apps/desktop/electron/mcp/gugu-im-server.mjs', () => ({ restRpc: f.member }))
vi.mock('@main/core/app-pages/bindings', () => ({ bindings: f.binding }))
vi.mock('@main/core/session-extension-services', () => ({ agentRecord: async () => ({ projectId: 'project' }), sessionActions: async () => ({ showSessionAppPageOnDesktop: async () => {}, desktopSessionTabs: f.beside, openSessionBrowserPane: f.openPane }) }))
vi.mock('@main/core/apps/session-app-page-host', () => ({ accountSessionBrowser: () => f.server }))
// Waiting for a page that never comes takes 8 s; here a tenth.
vi.mock('node:timers/promises', async original => {
  const real = await original<typeof import('node:timers/promises')>()
  return { ...real, setTimeout: (ms: number, value?: unknown, options?: object) => real.setTimeout(ms / 10, value, options) }
})
vi.mock('@main/core/browser/computer-pane-read', () => ({ readLocalComputerPanes: f.read }))
vi.mock('@main/core/browser/agent-browser-state', () => ({ setAgentBrowserState: vi.fn() }))
vi.mock('@main/core/browser/browser-page-runtime', () => ({ acquireBrowserPage: vi.fn() }))
vi.mock('@main/core/browser/browser-webcontents-registry', () => ({ browserWebContentsRegistry: { browserForConversation: f.browser } }))
vi.mock('@main/core/browser/computer-page-view', () => ({ computerPageView: f.view, NO_LOGS: 'Nothing new.' }))

import { heldTaskPage } from '@main/core/browser/held-task-page'
import { acquireBrowserPage } from '@main/core/browser/browser-page-runtime'
import { liveWindowActivity } from '@main/core/apps/live-window-activity'
import { observeLiveWindowSources } from '@main/core/app-pages/live-window-source-changes'
import { bindComputerTabs } from '../../../../apps/desktop/electron/sessionpage/computer-tab-host'
import { takeBack } from '@main/core/lent-to-account'
import { windowOverLink } from '../../../support/windowOverLink'
import { answerComputerPageRequest, browserOfTab } from '@main/core/browser/computer-tabs'
import type { GuguMcpContext } from '../../../../apps/desktop/electron/acp-engine-utils'

const request = () => new AbortController().signal
function page(id: number) {
  const listeners = new Set<() => void>()
  return {
    id, listeners, hostWebContents: { id: 9 }, getURL: () => 'gugu-ext://synthetic/index.html', isDestroyed: () => false,
    once: (_: string, close: () => void) => listeners.add(close), removeListener: (_: string, close: () => void) => listeners.delete(close),
  }
}
const context = { kind: 'social', nativeSessionId: 'mine', agentId: 'actual-agent', expectedOwnerUserId: 'owner' } as GuguMcpContext
const bound = { extensionId: 'synthetic', embedderId: 9, operator: { kind: 'person' }, metrics: { visible: true }, tabId: 'group-app-slot:group#ui' }

describe('computer tabs on this computer', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    // Every tab of this window is lent through its page's runtime, which keeps it drawing.
    vi.mocked(acquireBrowserPage).mockReturnValue({ ready: Promise.resolve(), capture: vi.fn(), setActive: vi.fn(), dispose: vi.fn() } as never)
    f.view.mockReturnValue({ act: f.act, release: f.giveBack, assertControl: vi.fn() })
    f.read.mockResolvedValue([{ scope: 'chat', scopeId: 'group', kind: 'app', title: 'App', tabId: 'ui', slot: 'group-app-slot:group#ui' }])
    f.member.mockResolvedValue([{ kind: 'group', chat_id: 'group', name: 'Market' }])
  })

  it('works the App page bound to that group tab, and gives it back unread once the agent is out of the group', async () => {
    const app = page(101)
    f.pages.set(101, app)
    f.pages.set(102, page(102))
    f.binding.set(101, { ...bound, pageId: 101, resourceChat: 'group' })
    f.binding.set(102, { ...bound, pageId: 102, tabId: 'group-app-slot:other#ui', resourceChat: 'other' })
    const api = bindComputerTabs(context, request())
    const [row] = await api.list(request())
    expect(row).toMatchObject({ link: 'gugu-chat://group/tab/ui', kind: 'app', where: 'group Market', canBorrow: true })

    const lease = await api.borrow(row!.link, request())
    expect(f.view.mock.calls[0]![0]).toBe(app)
    const { allows } = f.view.mock.calls[0]![1] as { allows(url: string): boolean }
    expect(['gugu-ext://synthetic/other.html', 'gugu-ext://another/index.html', 'https://example.com/'].map(allows)).toEqual([true, false, false])

    await lease.act({ kind: 'ax', full: false }, request())
    expect(f.member.mock.calls.every(call => call[0] === context && call[1] === 'list_my_chats_as' && call[2].p_as_user_id === 'actual-agent')).toBe(true)
    await expect(lease.act({ kind: 'navigate', url: 'https://example.com' }, request())).rejects.toThrow('stays on its App')
    expect(f.act).toHaveBeenCalledTimes(1)

    f.member.mockResolvedValue([])
    await expect(lease.act({ kind: 'picture' }, request())).rejects.toThrow('not available')
    expect(f.act).toHaveBeenCalledTimes(1)
    expect(f.giveBack).toHaveBeenCalledTimes(1)
    expect(app.listeners.size).toBe(0)
    await expect(api.borrow(row!.link, request())).rejects.toThrow('not available')
  })

  it('answers an App tab\'s logs with what the App reported, each report once', async () => {
    f.pages.set(101, page(101))
    const reports = ['error: No file is open']
    f.binding.set(101, { ...bound, pageId: 101, resourceChat: 'group', reports })
    f.act.mockResolvedValueOnce('warning: slow').mockResolvedValue('Nothing new.')
    const lease = await bindComputerTabs(context, request()).borrow('gugu-chat://group/tab/ui', request())
    const logs = () => lease.act({ kind: 'logs' }, request())
    expect(await logs()).toBe('App reported error: No file is open\nwarning: slow')
    expect(await logs()).toBe('Nothing new.')
    reports.push('hint: no such icon')
    expect(await logs()).toBe('App reported hint: no such icon')
    await lease.release()
  })

  it('keeps the one page a session has on a Gugu server, and closes its picture on the desktop with it', async () => {
    vi.stubEnv('GUGU_SERVER_MODE', '1')
    vi.stubEnv('GUGU_DEVICE_KIND', 'server')
    try {
      const own = { ...page(0), getTitle: () => 'Order', getURL: () => 'https://shop.example/' }
      f.server.existingPage.mockResolvedValueOnce(null).mockResolvedValue(own)
      f.beside.mockResolvedValue([{ tab_id: 'picture', kind: 'task-page', title: 'Page', closable: true }, { tab_id: 'web', kind: 'browser', title: 'Beside', closable: true }])
      const api = bindComputerTabs(context, request())
      const link = await api.open('https://shop.example/', request())
      await expect(api.open('https://other.example/', request())).rejects.toThrow(`(await cua.getTab("${link}")).goto(url)`)
      expect(f.server.pageFor).toHaveBeenCalledExactlyOnceWith('mine', 'https://shop.example/', expect.anything())

      expect((await api.list(request())).map(({ title, canBorrow }) => [title, canBorrow])).toEqual([['Order', true], ['Beside', false]])
      await (await api.borrow(link, request())).closeTab(request())
      expect(f.server.closeSession).toHaveBeenCalledExactlyOnceWith('mine')
      expect(f.beside).toHaveBeenLastCalledWith('mine', expect.anything(), 'picture')
    } finally { vi.unstubAllEnvs() }
  })

  it('in an account’s own process, opens and works a web tab whose page only the window holds', async () => {
    const dispose = vi.fn(), setActive = vi.fn()
    vi.mocked(acquireBrowserPage).mockReturnValue({ ready: Promise.resolve(), capture: vi.fn(), setActive, dispose } as never)
    const sent: string[] = []
    windowOverLink({ computerPage: request => { sent.push(request.op === 'call' ? request.method : request.op); return answerComputerPageRequest(request, 'account-a') } })
    try {
      const web = { ...page(301), getURL: () => 'https://shop.example/' }
      f.browser.mockReturnValue(web)
      f.read.mockResolvedValue([{ scope: 'session', scopeId: 'mine', kind: 'browser', title: 'Order', tabId: 'tab-1', browserId: 'web-1' }])
      const api = bindComputerTabs(context, request())
      const link = await api.open('https://shop.example/', request())
      expect(f.openPane).toHaveBeenCalledTimes(1)
      expect(f.server.pageFor).not.toHaveBeenCalled()
      expect(await api.list(request())).toMatchObject([{ link, canBorrow: true }])

      const lease = await api.borrow(link, request())
      expect(f.view.mock.calls[0]![0]).toBe(web)
      f.act.mockResolvedValueOnce('Order — https://shop.example/')
      const done = new AbortController()
      expect(await lease.act({ kind: 'ax', full: false }, done.signal)).toBe('Order — https://shop.example/')
      expect(setActive.mock.calls).toEqual([[true], [false]])
      // The end of the tool call reaches the window after the answer did: the caption on the page ends with it.
      const inWindow = f.act.mock.calls[0]![1] as AbortSignal
      expect(inWindow.aborted).toBe(false)
      done.abort()
      await vi.waitFor(() => expect(inWindow.aborted).toBe(true))

      const stopped = new AbortController()
      f.act.mockImplementationOnce((_: unknown, signal: AbortSignal) => new Promise((_resolve, reject) => signal.addEventListener('abort', () => reject(signal.reason))))
      const waiting = lease.act({ kind: 'picture' }, stopped.signal)
      await vi.waitFor(() => expect(f.act).toHaveBeenCalledTimes(2))
      stopped.abort()
      await expect(waiting).rejects.toThrow('stopped')

      f.view.mock.results[0]!.value.assertControl.mockImplementation(() => { throw new Error('person took over') })
      await expect(lease.closeTab(request())).rejects.toThrow('person took over')
      expect(sent.at(-1)).toBe('assertControl')
      await lease.release()
      expect([f.giveBack.mock.calls.length, dispose.mock.calls.length, web.listeners.size]).toEqual([1, 1, 0])
      expect(sent).toEqual(expect.arrayContaining(['panes', 'pages', 'open', 'act', 'stop', 'release']))

      // The person closes the tab while it is lent.
      const again = await api.borrow(link, request())
      for (const close of [...web.listeners]) close()
      await vi.waitFor(() => expect(again.signal.aborted).toBe(true))
      expect(f.giveBack).toHaveBeenCalledTimes(2)

      // The link to the account's process is gone: the window takes back what that account held, and no other's.
      await api.borrow(link, request())
      takeBack('account-b')
      expect(f.giveBack).toHaveBeenCalledTimes(2)
      takeBack('account-a')
      await vi.waitFor(() => expect(f.giveBack).toHaveBeenCalledTimes(3))
    } finally { windowOverLink(null) }
  })

  it('finds the browser of a session\'s own web tab by its link, and of nothing else', async () => {
    f.read.mockResolvedValue([{ scope: 'session', scopeId: 'mine', kind: 'browser', title: 'Order', tabId: 'tab-1', browserId: 'web-1' },
      { scope: 'session', scopeId: 'mine', kind: 'file', title: 'a.txt', tabId: 'tab-2' }])
    expect(await browserOfTab('mine', 'gugu-session://mine/tab/tab-1', request())).toBe('web-1')
    for (const link of ['gugu-session://mine/tab/tab-2', 'gugu-session://mine/tab/gone', 'gugu-session://other/tab/tab-1', 'gugu-chat://mine/tab/tab-1', 'web-1'])
      expect(await browserOfTab('mine', link, request())).toBeUndefined()
  })

  it('has an App tab that is not shown drawn while it is lent, and says when its page does not come', async () => {
    f.pages.clear(); f.binding.clear()
    const api = bindComputerTabs(context, request())
    expect(await api.list(request())).toMatchObject([{ kind: 'app', canBorrow: true }])
    setTimeout(() => { f.pages.set(101, page(101)); f.binding.set(101, { ...bound, pageId: 101, resourceChat: 'group', reports: [] }) }, 50)
    const lease = await api.borrow('gugu-chat://group/tab/ui', request())
    f.act.mockResolvedValue('tree')
    expect(await lease.act({ kind: 'ax', full: false }, request())).toBe('tree')
    const asked = () => f.read.mock.calls.flatMap(([{ wake, rest }]) => wake ? [`wake ${wake}`] : rest ? [`rest ${rest}`] : [])
    expect(asked()).toEqual(['wake ui'])
    await lease.release()
    expect(asked()).toEqual(['wake ui', 'rest ui'])

    f.binding.set(101, { ...bound, pageId: 101, resourceChat: 'group', metrics: { visible: false } })
    const hidden = await api.borrow('gugu-chat://group/tab/ui', request())
    await expect(hidden.act({ kind: 'ax', full: false }, request())).rejects.toThrow('That App did not come up here')
    await hidden.release()
  })

  it('lends a tab of a topic and of its private chat, and names where each is', async () => {
    const tab = (scopeId: string, pageId: number) => {
      f.pages.set(pageId, page(pageId))
      f.binding.set(pageId, { ...bound, pageId, tabId: `group-app-slot:${scopeId}#ui`, resourceChat: 'parent' })
      return { scope: 'chat', scopeId, kind: 'app', title: scopeId, tabId: 'ui', slot: `group-app-slot:${scopeId}#ui` }
    }
    f.read.mockResolvedValue([tab('topic', 201), tab('dm', 202), tab('ai', 203)])
    f.member.mockResolvedValue([{ kind: 'topic', chat_id: 'topic', name: 'Friday' }, { kind: 'dm', chat_id: 'dm', name: 'Codex' }, { kind: 'ai', chat_id: 'ai', name: 'Old' }])
    const rows = await bindComputerTabs(context, request()).list(request())
    expect(rows.map(({ where, canBorrow }) => [where, canBorrow])).toEqual([['topic Friday', true], ['your private chat', true]])
  })

  it('offers people the own web page worked last to watch, never a group’s, until it is given back', async () => {
    const web = (scope: string, scopeId: string, tabId: string) => ({ scope, scopeId, kind: 'browser', title: tabId, tabId, browserId: tabId })
    f.read.mockResolvedValue([web('session', 'mine', 'one'), web('session', 'mine', 'two'), web('chat', 'group', 'three')])
    const pages = Object.fromEntries(['one', 'two', 'three'].map((id, at) => [id, { ...page(300 + at), getURL: (): string => 'https://shop.example/' }]))
    f.browser.mockImplementation((id: string) => pages[id])
    vi.mocked(acquireBrowserPage).mockReturnValue({ ready: Promise.resolve(), setActive: vi.fn(), dispose: vi.fn(), capture: vi.fn() } as never)
    const changed = vi.fn(), off = observeLiveWindowSources('mine', changed)
    const api = bindComputerTabs(context, request()), watched = () => heldTaskPage('mine')?.browserId
    const look = { kind: 'ax', full: false } as const
    // As Electron answers for a tab whose first page has not arrived.
    pages.one!.getURL = () => ''

    const group = await api.borrow('gugu-chat://group/tab/three', request())
    await group.act(look, request())
    expect(watched()).toBeUndefined()
    expect(changed).not.toHaveBeenCalled()

    const rows = await api.list(request()), link = (title: string) => rows.find(row => row.title === title)!.link
    const one = await api.borrow(link('one'), request()), two = await api.borrow(link('two'), request())
    await two.act(look, request())
    expect(watched()).toBe('two')
    const before = liveWindowActivity('mine', 'browser-use')!
    await one.act(look, request())
    expect(watched()).toBe('one')
    expect(liveWindowActivity('mine', 'browser-use')).toBeGreaterThan(before)

    await one.release()
    expect(watched()).toBe('two')
    changed.mockClear()
    await two.release()
    expect(watched()).toBeUndefined()
    expect(changed).toHaveBeenCalled()
    await group.release()
    off()
  })

  it('does not let a side conversation borrow its source agent’s group or request the directory', async () => {
    const api = bindComputerTabs({ ...context, kind: 'social', forkOf: 'source' } as GuguMcpContext, request())
    await expect(api.borrow('gugu-chat://group/tab/ui', request())).rejects.toThrow('not available')
    expect(f.member).not.toHaveBeenCalled()
    expect(f.read).not.toHaveBeenCalled()
  })
})
