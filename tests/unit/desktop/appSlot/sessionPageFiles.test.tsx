// @vitest-environment jsdom
import './chatFileReadsStub'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { act, createElement } from 'react'
import { createReactHarness } from '../../../support/testHarness'

/**
 * A chat's file clicked on an agent's session page (`SessionClickPlace`) shows in that page's own resource tab beside
 * it (owner 2026-12-05): the page stays. The chat's own panel, also on screen, leaves such an ask to that page; a later
 * click on another session page opens there; a resource tab restored for a group finds its host again.
 */

vi.mock('../../../../apps/desktop/src/platform', () => ({
  get platform() { return { kind: 'electron', capabilities: { appUpdates: false, notifications: false, rendererCommandBridge: false } } },
}))
vi.mock('../../../../apps/desktop/src/components/appSlot/appsHere', () => ({
  appsHere: { runs: () => true, grantable: (manifest: unknown) => manifest, installAttachment: vi.fn(), groupFileOpener: vi.fn(), appInChat: vi.fn(async () => ({ success: true, data: { files: [] } })), setOpenWithDefault: vi.fn() },
}))
const bridge = vi.hoisted(() => ({ openChatResource: vi.fn(async (_target: { sessionId: string }) => {}) }))
vi.mock('@/lib/sessionpageViewRequestBridge', () => ({ readSessionpageViewRequestBridge: () => bridge }))
const summaries = vi.hoisted(() => ({ rows: new Map<string, { peerUserId: string | null }>() }))
vi.mock('@/lib/chatSummariesBridge', async original => ({
  ...await original<typeof import('../../../../apps/desktop/src/lib/chatSummariesBridge')>(),
  readChatSummary: (chatId: string) => summaries.rows.get(chatId) ?? null,
}))
vi.mock('@/components/appSlot/GroupTabContent', () => ({ GroupTabContent: () => null }))
// No session page is mounted here: the host's portals find no pane, as before one opens (OwnedAgentResourceSlots.test).
vi.mock('@/session/renderer/features/sessions/stores/session-selectors', () => ({ getSessionView: () => undefined, getSessionPageStore: () => undefined, asProvisioned: (value: unknown) => value }))

const { useChatOpener } = await import('../../../../apps/desktop/src/components/appSlot/useChatOpener')
const { OwnedAgentResourcesHost } = await import('../../../../apps/desktop/src/components/appSlot/OwnedAgentResourcesHost')
const { hostOwnedAgentResources, clearOwnedAgentResources, ownedAgentResourceHost, OWNED_AGENT_RESOURCE_HOST_REQUEST } = await import('../../../../apps/desktop/src/lib/ownedAgentResources')
const { askChatFile, panelTabsOf } = await import('../../../../apps/desktop/src/session/renderer/features/chats/chat-tabs/chat-layouts')

const GROUP = 'group-gugu'
const page = (sessionId: string) => ({ kind: 'session' as const, projectId: 'project', sessionId })
const video = (itemId: string) => ({ chatId: GROUP, itemId, name: `${itemId}.mp4`, typedName: `${itemId}.mp4`, file: { contentType: 'video/mp4' }, choice: { kind: 'none' } }) as never
// MainLayout's openFile for a click on a session page: the chat's resources hosted on that page, then the file asked.
// An ask nobody takes never settles: fire it and let the openers run, so a missed open fails the assertion, ❌ hangs.
const settle = () => act(async () => { for (let i = 0; i < 5; i++) await Promise.resolve() })
const clickOnPage = async (sessionId: string, itemId: string) => {
  act(() => {
    hostOwnedAgentResources('me', GROUP, { projectId: 'project', sessionId })
    void askChatFile(GROUP, { itemId, opener: video(itemId), asked: page(sessionId) }).catch(() => {})
  })
  await settle()
}
const openedOn = () => bridge.openChatResource.mock.calls.map(([target]) => target.sessionId)

let harness: ReturnType<typeof createReactHarness>
beforeEach(() => { harness = createReactHarness(); bridge.openChatResource.mockClear(); summaries.rows.clear() })
afterEach(() => { harness.cleanup(); clearOwnedAgentResources('me') })

describe('a chat file clicked on a session page', () => {
  it('opens in that page even while the chat itself is on screen: its own panel leaves the ask to the page', async () => {
    const shownInChat = vi.fn()
    function GroupOnScreen() { return useChatOpener(GROUP, shownInChat).overlay }
    await harness.render(createElement('div', null, createElement(GroupOnScreen), createElement(OwnedAgentResourcesHost, { ownerId: 'me' })))
    await clickOnPage('session-a', 'clip')
    expect(openedOn()).toEqual(['session-a'])
    expect(shownInChat).not.toHaveBeenCalled()
    // Asked in the chat (no page): the chat's own panel opens it, as before.
    act(() => { void askChatFile(GROUP, { itemId: 'plain', opener: video('plain') }).catch(() => {}) })
    await settle()
    expect(shownInChat).toHaveBeenCalledOnce()
  })

  it('opens in the session page the click was on, also after another page opened the same chat', async () => {
    await harness.render(createElement(OwnedAgentResourcesHost, { ownerId: 'me' }))
    await clickOnPage('session-a', 'one')
    await clickOnPage('session-b', 'two')
    await clickOnPage('session-a', 'three')
    expect(openedOn()).toEqual(['session-a', 'session-b', 'session-a'])
  })

  it('a group resource tab restored with its session page finds its host and opens', async () => {
    summaries.rows.set(GROUP, { peerUserId: null })
    await harness.render(createElement(OwnedAgentResourcesHost, { ownerId: 'me' }))
    act(() => { window.dispatchEvent(new CustomEvent(OWNED_AGENT_RESOURCE_HOST_REQUEST, { detail: { ownerId: 'me', chatId: GROUP, projectId: 'project', sessionId: 'session-r' } })) })
    expect(ownedAgentResourceHost('me', GROUP)).toMatchObject({ sessionId: 'session-r' })
    act(() => { void askChatFile(GROUP, { itemId: 'restored', opener: video('restored'), asked: page('session-r') }).catch(() => {}) })
    await settle()
    expect(openedOn()).toEqual(['session-r'])
    expect(panelTabsOf(GROUP).map(tab => tab.item.itemId)).toContain('restored')
  })
})
