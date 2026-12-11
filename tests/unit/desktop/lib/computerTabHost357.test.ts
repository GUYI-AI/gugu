import { describe, expect, it, vi } from 'vitest'

const f = vi.hoisted(() => {
  const pages = new Map<number, unknown>()
  const binding = new Map<number, unknown>()
  return {
    pages, binding,
    read: vi.fn(),
    member: vi.fn(),
    browser: vi.fn(),
    findSession: vi.fn(async () => ({ projectId: 'project' })),
  }
})
vi.mock('electron', () => ({ webContents: { fromId: (id: number) => f.pages.get(id) } }))
vi.mock('../../../../apps/desktop/electron/mcp/gugu-im-server.mjs', () => ({ restRpc: f.member }))
vi.mock('@main/core/app-pages/bindings', () => ({ bindings: f.binding }))
vi.mock('@main/core/session-extension-services', () => ({ agentRecord: f.findSession }))
vi.mock('@main/core/browser/computer-pane-read', () => ({ readLocalComputerPanes: f.read }))
vi.mock('@main/core/browser/browser-webcontents-registry', () => ({ browserWebContentsRegistry: { browserForConversation: f.browser } }))

import { bindComputerTabs } from '../../../../apps/desktop/electron/sessionpage/computer-tab-host'
import type { GuguMcpContext } from '../../../../apps/desktop/electron/acp-engine-utils'

const request = () => new AbortController().signal
function page(id: number, url: string, type: string) {
  const listeners = new Set<() => void>()
  return {
    id, listeners, hostWebContents: { id: 9 },
    getType: () => type, getURL: () => url, isDestroyed: () => false,
    once: (_: string, close: () => void) => listeners.add(close),
    removeListener: (_: string, close: () => void) => listeners.delete(close),
    capturePage: vi.fn(async () => ({ isEmpty: () => false, toDataURL: () => 'picture:' + id })),
    sendInputEvent: vi.fn(),
  }
}
function agent() {
  const lifetime = new AbortController()
  const context = {
    kind: 'social', nativeSessionId: 'mine', agentId: 'actual-agent', expectedOwnerUserId: 'owner',
  } as GuguMcpContext
  return { context, lifetime, api: bindComputerTabs(context, lifetime.signal) }
}
describe('computer host adapters', () => {
  it('routes by trusted actor to the bound App, aborts and releases on vanished membership, and denies App click', async () => {
    const app = page(101, 'gugu-ext://synthetic/index.html', 'webview')
    const wrong = page(102, 'gugu-ext://synthetic/index.html', 'webview')
    f.pages.set(101, app)
    f.pages.set(102, wrong)
    const appBinding = { extensionId: 'synthetic', embedderId: 9, operator: { kind: 'person' }, metrics: { visible: true } }
    f.binding.set(101, { ...appBinding, pageId: 101, tabId: 'group-app-slot:group#ui', resourceChat: 'group' })
    f.binding.set(102, { ...appBinding, pageId: 102, tabId: 'group-app-slot:group#ui', resourceChat: 'other' })
    f.member.mockResolvedValue([{ kind: 'group', chat_id: 'group' }])
    f.read.mockResolvedValue([{ scope: 'chat', scopeId: 'group', kind: 'app', title: 'App',
      tabId: 'ui', slot: 'group-app-slot:group#ui' }])
    const { api, context } = agent()
    const [row] = await api.list(request())
    expect(row?.link).toEqual('gugu-chat://group/tab/ui')
    const lease = await api.borrow(row!.link, request())
    expect(await lease.act({ kind: 'picture' })).toEqual({ dataUrl: 'picture:101' })
    await expect(lease.act({ kind: 'click', x: 0, y: 0 })).rejects.toThrow('not supported')
    expect(app.sendInputEvent).not.toHaveBeenCalled()
    expect(wrong.capturePage).not.toHaveBeenCalled()
    const check = f.member.mock.calls.at(-1)!
    expect(check.slice(0, 3)).toEqual([context, 'list_my_chats_as', { p_as_user_id: 'actual-agent' }])
    expect(check[5]).toBeInstanceOf(AbortSignal)
    f.member.mockResolvedValue([])
    await expect(lease.act({ kind: 'picture' })).rejects.toThrow('not available')
    expect(lease.signal.aborted).toBe(true)
    expect(app.capturePage).toHaveBeenCalledTimes(1)
    expect(app.listeners.size).toBe(0)
    f.member.mockResolvedValue([{ kind: 'group', chat_id: 'group' }])
    const next = await api.borrow(row!.link, request())
    await next.release()
  })

  it('does not let a side conversation borrow its source agent’s group or request the directory', async () => {
    f.read.mockClear()
    f.member.mockClear()
    const { context, lifetime } = agent()
    const api = bindComputerTabs({ ...context, kind: 'social', forkOf: 'source' } as GuguMcpContext, lifetime.signal)
    await expect(api.borrow('gugu-chat://group/tab/ui', request())).rejects.toThrow('not available')
    expect(f.member).not.toHaveBeenCalled()
    expect(f.read).not.toHaveBeenCalled()
  })
})
