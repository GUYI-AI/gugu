// @vitest-environment jsdom
// The phone's empty list: who is shown the examples there, and what a press leaves for the New Agent page.
import { act } from 'react'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
// The task workspace's stores import each other in a cycle that only resolves when app-state loads first (as in the app).
import '@renderer/lib/stores/app-state'
import { chat, clickElement, createNode, createReactHarness, deferred, renderWithAppProviders } from '../../support/testHarness'
import { until } from '../../support/awaitCondition'

const state = vi.hoisted(() => ({ ever: vi.fn<() => Promise<boolean>>(), retirement: null as null | { endsOn: Date; stopped: boolean } }))
vi.mock('../../../apps/desktop/src/lib/devices/phoneAgentsOffered', async original => ({ ...await original<object>(), usePhoneAgentRetirement: () => state.retirement }))
vi.mock('../../../apps/desktop/src/lib/identityReadAdapter', async original => ({ ...await original<object>(), readEverOwnedAgent: state.ever, readOwnedDisplayIdentities: async () => [] }))
vi.mock('../../../apps/desktop/src/store/auth', async original => ({ ...await original<object>(), useAuth: () => ({ user: { id: 'me' } }) }))
vi.mock('../../../apps/desktop/src/platform', () => import('../../support/capacitorPlatformTestDouble'))
vi.mock('../../../apps/desktop/src/hooks/useAgentDisplayStatus', () => import('../../support/agentDisplayStatusTestDouble'))
vi.mock('../../../apps/desktop/src/store/devicesContext', () => ({ useDevicesStore: () => ({ devices: [] }) }))
vi.mock('../../../apps/desktop/src/mobile/local-agent/usePhoneAgentSwitch', () => ({ usePhoneAgentSwitch: () => ({ deviceId: 'phone-1' }) }))
vi.mock('@renderer/lib/ipc', () => ({ events: { on: vi.fn() }, rpc: {}, onMachineEvent: () => () => undefined }))

const { ChatListPanel } = await import('../../../apps/desktop/src/components/ChatListPanel')
const { composerDrafts } = await import('@renderer/features/sessions/composer-drafts')
const { mobileCreationDraftKey } = await import('../../../apps/desktop/src/mobile/agent-watch/create-session-draft')
const { publishRendererSession } = await import('../../../apps/desktop/src/lib/sessionPublication')
const { queryClient } = await import('../../../apps/desktop/src/lib/replica')
const { setLocalePreference } = await import('../../../apps/desktop/src/i18n')

const KEY = mobileCreationDraftKey('me')
const draft = () => composerDrafts.forKey(KEY)
const open = vi.fn()
let h: ReturnType<typeof createReactHarness>
const signIn = (days: number) => publishRendererSession('SIGNED_IN', { user: { id: 'me', created_at: new Date(Date.now() - days * 24 * 3600_000).toISOString() } } as never)
const render = (list: Record<string, unknown> = {}) => renderWithAppProviders(h, createNode(ChatListPanel, { mobile: true, onOpenSessionCreate: open }), { chat: { chats: [], chatsRead: true, ...list }, contacts: {} })
const cards = () => [...h.container.querySelectorAll<HTMLButtonElement>('[data-testid=phone-first-screen] button')]
const text = () => h.container.textContent ?? ''
const face = () => cards().length ? 'cards' : text().includes('暂无对话') ? 'usual' : text().includes('加载中') ? 'loading' : 'other'

beforeEach(() => {
  setLocalePreference('zh-CN')
  h = createReactHarness(); open.mockReset(); state.ever.mockReset().mockResolvedValue(false)
  state.retirement = null
  signIn(1)
})
afterEach(() => { h.cleanup(); composerDrafts.discard(KEY); publishRendererSession('SIGNED_OUT', null); queryClient.clear() })

it('a new account: the three examples', async () => {
  await render()
  await until('the cards', () => cards().length === 3)
  expect(cards().map(card => card.textContent)).toEqual(['分析一张销售表', '做一个个人主页', '对比三款扫地机'])
  expect(text()).not.toContain('暂无对话')
})

it('phone agents retiring: no examples, which would start on this phone', async () => {
  state.retirement = { endsOn: new Date(2027, 0, 30), stopped: false }
  await render()
  await until('the usual empty list', () => face() === 'usual')
  expect(cards()).toHaveLength(0)
})

it.each([['not begun', {}], ['under way', { loadingChats: true }]])('the list read %s: loading, neither the cards nor "no chats"', async (_how, list) => {
  await render({ chatsRead: false, ...list })
  await act(async () => { await new Promise(resolve => setTimeout(resolve, 20)) })
  expect(face()).toBe('loading')
})

it('not yet known whether there ever was an agent: loading, then the answer', async () => {
  const answer = deferred<boolean>()
  state.ever.mockReturnValue(answer.promise)
  await render()
  expect(face()).toBe('loading')
  await act(async () => { answer.resolve(true); await answer.promise })
  await until('the usual face', () => face() === 'usual')
})

it('had an agent, all archived or removed: the usual face', async () => {
  state.ever.mockResolvedValue(true)
  await render()
  await until('the usual face', () => face() === 'usual')
})

it('that read failed, or 31 days old: the usual face', async () => {
  state.ever.mockRejectedValue(Object.assign(new Error('refused'), { status: 400 }))
  await render()
  await until('the usual face', () => face() === 'usual')
  signIn(31)
  await render({ chatsRead: true })
  expect(face()).toBe('usual')
})

it('the list could not be read: that failure, not the cards', async () => {
  await render({ chatsRead: false, chatsLoadFailed: true })
  expect(face()).toBe('other')
  expect(h.container.querySelector('[role=alert], button')).not.toBeNull()
})

it('a conversation that is hidden is still one: no cards', async () => {
  await render({ chats: [chat({ id: 'hidden', kind: 'group', hidden: true, name: 'Old' })] })
  expect(face()).toBe('usual')
  expect(state.ever).not.toHaveBeenCalled()
})

it('a press leaves the words, the data and this phone for the New Agent page, and opens it unsent; another press replaces them', async () => {
  await render()
  await until('the cards', () => cards().length === 3)
  await clickElement(cards()[0]!)
  expect(open).toHaveBeenCalledTimes(1)
  expect(draft().prompt).toMatch(/^看附件里的销售表/)
  expect(draft().pending.map(({ file }) => file?.name)).toEqual(['示例销售表.csv'])
  expect(draft().folderSelection).toEqual({ deviceId: 'phone-1', folder: null })
  expect(draft().handoff?.sendWhenReady).toBe(false)
  // Back without sending: they are still offered, and the page's own copy of the file does not count as the person's.
  await act(async () => { draft().setPending(draft().pending.map(entry => ({ ...entry, chip: { ...entry.chip, id: 'again' } }))) })
  await clickElement(cards()[1]!)
  expect(draft().prompt).toMatch(/^做一个个人主页/)
  expect(draft().pending).toEqual([])
})

it.each([
  ['words', () => draft().setPrompt('自己写的')],
  ['a file', () => draft().setPending([{ file: new File(['x'], 'mine.txt'), chip: { id: 'mine', name: 'mine.txt', kind: 'file' } }])],
])('the box holds the person\'s own %s: no cards, and it is left as it is', async (_what, write) => {
  write()
  const before = [draft().prompt, draft().pending]
  await render()
  await until('the usual face', () => face() === 'usual')
  expect([draft().prompt, draft().pending]).toEqual(before)
})

it('creating from the plus menu opens an empty page while the cards are drawn', async () => {
  await render()
  await until('the cards', () => cards().length === 3)
  await clickElement(h.container.querySelector<HTMLElement>('[data-testid="chat-list-plus-button"]')!)
  const createAgent = () => document.querySelector<HTMLElement>('[data-testid="phone-plus-menu"] [data-testid="mobile-session-create-action"]')
  await until('the new agent menu item', () => !!createAgent())
  expect(createAgent()!.textContent).toContain('新建智能体')
  await clickElement(createAgent()!)
  expect(open).toHaveBeenCalledTimes(1)
  expect([draft().prompt, draft().pending]).toEqual(['', []])
})
