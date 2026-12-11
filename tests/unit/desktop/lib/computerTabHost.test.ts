import { beforeEach, describe, expect, it, vi } from 'vitest'

const f = vi.hoisted(() => ({
  pages: new Map<number, unknown>(), binding: new Map<number, unknown>(),
  read: vi.fn(), member: vi.fn(), browser: vi.fn(), act: vi.fn(), giveBack: vi.fn(async () => {}), view: vi.fn(),
}))
vi.mock('electron', () => ({ webContents: { fromId: (id: number) => f.pages.get(id) } }))
vi.mock('../../../../apps/desktop/electron/mcp/gugu-im-server.mjs', () => ({ restRpc: f.member }))
vi.mock('@main/core/app-pages/bindings', () => ({ bindings: f.binding }))
vi.mock('@main/core/session-extension-services', () => ({ agentRecord: async () => ({ projectId: 'project' }), sessionActions: vi.fn() }))
vi.mock('@main/core/browser/computer-pane-read', () => ({ readLocalComputerPanes: f.read }))
vi.mock('@main/core/browser/agent-browser-state', () => ({ setAgentBrowserState: vi.fn() }))
vi.mock('@main/core/browser/browser-page-runtime', () => ({ acquireBrowserPage: vi.fn() }))
vi.mock('@main/core/browser/browser-webcontents-registry', () => ({ browserWebContentsRegistry: { browserForConversation: f.browser } }))
vi.mock('@main/core/browser/computer-page-view', () => ({ computerPageView: f.view }))

import { bindComputerTabs } from '../../../../apps/desktop/electron/sessionpage/computer-tab-host'
import type { GuguMcpContext } from '../../../../apps/desktop/electron/acp-engine-utils'

const request = () => new AbortController().signal
function page(id: number) {
  const listeners = new Set<() => void>()
  return {
    id, listeners, hostWebContents: { id: 9 }, getType: () => 'webview', getURL: () => 'gugu-ext://synthetic/index.html', isDestroyed: () => false,
    once: (_: string, close: () => void) => listeners.add(close), removeListener: (_: string, close: () => void) => listeners.delete(close),
  }
}
const context = { kind: 'social', nativeSessionId: 'mine', agentId: 'actual-agent', expectedOwnerUserId: 'owner' } as GuguMcpContext
const bound = { extensionId: 'synthetic', embedderId: 9, operator: { kind: 'person' }, metrics: { visible: true }, tabId: 'group-app-slot:group#ui' }

describe('computer tabs on this computer', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    f.view.mockReturnValue({ act: f.act, release: f.giveBack })
    f.read.mockResolvedValue([{ scope: 'chat', scopeId: 'group', kind: 'app', title: 'App', tabId: 'ui', slot: 'group-app-slot:group#ui' }])
    f.member.mockResolvedValue([{ kind: 'group', chat_id: 'group', title: 'Market' }])
  })

  it('works the App page bound to that group tab, and gives it back unread once the agent is out of the group', async () => {
    const app = page(101)
    f.pages.set(101, app)
    f.pages.set(102, page(102))
    f.binding.set(101, { ...bound, pageId: 101, resourceChat: 'group' })
    f.binding.set(102, { ...bound, pageId: 102, resourceChat: 'other' })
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

  it('does not let a side conversation borrow its source agent’s group or request the directory', async () => {
    const api = bindComputerTabs({ ...context, kind: 'social', forkOf: 'source' } as GuguMcpContext, request())
    await expect(api.borrow('gugu-chat://group/tab/ui', request())).rejects.toThrow('not available')
    expect(f.member).not.toHaveBeenCalled()
    expect(f.read).not.toHaveBeenCalled()
  })
})
