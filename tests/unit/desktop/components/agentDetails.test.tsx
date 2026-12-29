// @vitest-environment jsdom
import { act } from 'react'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { AgentDetailsHost } from '../../../../apps/desktop/src/components/AgentDetailsHost'
import { createInstructionsNav, type InstructionsNav } from '../../../../apps/desktop/src/components/agentsettings/instructionsNav'
import { link } from '../../../../apps/desktop/src/lib/connection/link'
import { bindRosters } from '../../../../apps/desktop/src/lib/rosterChanges'
import type { Roster } from '../../../../apps/desktop/src/lib/sync/listAnswers'
import { UI_EVENTS } from '../../../../apps/desktop/src/lib/uiEvents'
import type { ContactsContextValue } from '../../../../apps/desktop/src/store/contactsContext'
import {
  clearAgentDisplayStatusOverrides,
  setAgentDisplayStatusOverride,
} from '../../../support/agentDisplayStatusTestDouble'
import { freshLink } from '../../../support/freshLink'
import { clickElement, contact, contactWithProfile, createReactHarness, renderWithAppProviders, waitForCondition } from '../../../support/testHarness'

/** My agent's 详情 as the shell draws it: a page on a phone, and on desktop the way in beside its conversation. */
const stubs = vi.hoisted(() => ({
  mobile: true,
  read: vi.fn(),
  archive: vi.fn(),
  openBeside: vi.fn(),
  setListenMode: vi.fn(async () => {}),
  removeMember: vi.fn(async (_chatId: string, _userId: string) => {}),
  nav: null as InstructionsNav | null,
  ask: vi.fn((_name: string, _props: { onSuccess: () => void; onClose: () => void }) => {}),
}))
vi.mock('../../../../apps/desktop/src/session/renderer/lib/modal/modal-provider', async (original) => ({ ...await original<object>(), showModal: stubs.ask }))
vi.mock('../../../../apps/desktop/src/hooks/useMobileShell', () => ({ useMobileShell: () => stubs.mobile }))
vi.mock('../../../../apps/desktop/src/hooks/useAgentDisplayStatus', () => import('../../../support/agentDisplayStatusTestDouble'))
vi.mock('../../../../apps/desktop/src/lib/ownedAgentConversation', async (original) => ({ ...await original<object>(), openOwnedAgentDetails: stubs.openBeside }))
vi.mock('../../../../apps/desktop/src/lib/archiveOwnedAgent', async (original) => ({ ...await original<object>(), confirmOwnedAgentArchive: stubs.archive }))
vi.mock('../../../../apps/desktop/src/lib/confirmDanger', () => ({ confirmDanger: async () => true }))
vi.mock('../../../../apps/desktop/src/lib/identityReadAdapter', async (original) => ({ ...await original<object>(), readRequiredDisplayIdentities: stubs.read }))
vi.mock('../../../../apps/desktop/src/lib/imRepository', async (original) => ({ ...await original<object>(), openedImRepository: async () => ({ putIdentities: async () => undefined }) }))
vi.mock('../../../../apps/desktop/src/lib/chat', async (original) => {
  const module = await original<typeof import('../../../../apps/desktop/src/lib/chat')>()
  return { ...module, chatService: { ...module.chatService, setAgentListenMode: stubs.setListenMode, removeGroupMember: stubs.removeMember } }
})
vi.mock('../../../../apps/desktop/src/components/agentsettings/AgentInstructionsPane', () => ({
  AgentInstructionsPane: ({ nav }: { nav: InstructionsNav }) => { stubs.nav = nav; return <div data-testid="instructions-stub" /> },
}))

const who = { id: 'agent-1', display_name: 'Helper', type: 'agent', owner_user_id: 'owner-1' } as const
const agent = contactWithProfile({ ...who, bio: 'Reads the tests' })
const group = (id: string, name: string) => ({ id, kind: 'group' as const, name, avatar_url: null, is_muted: false })
const desk = group('desk', 'Desk')
const lab = group('lab', 'Lab')
const room = (chatId: string, listenMode: 'active' | 'passive'): Roster => ({ chat_id: chatId, v: 1, seats: [
  { user_id: 'owner-1', type: 'human', role: null, listen_mode: null, joined_seq: 0, last_read_seq: 0 },
  { user_id: who.id, type: 'agent', role: null, listen_mode: listenMode, joined_seq: 0, last_read_seq: 0 },
] })
const rooms = new Map([[desk.id, room(desk.id, 'active')], [lab.id, room(lab.id, 'passive')]])

let harness: ReturnType<typeof createReactHarness>
let unbind: () => void
beforeEach(() => {
  freshLink()
  harness = createReactHarness()
  stubs.mobile = true
  stubs.read.mockReset().mockResolvedValue([agent])
  stubs.archive.mockReset()
  stubs.openBeside.mockReset()
  stubs.setListenMode.mockClear()
  stubs.removeMember.mockClear()
  stubs.ask.mockClear()
  stubs.nav = null
  unbind = bindRosters('owner-1', {
    get: (id: string) => rooms.get(id), failed: () => false,
    look: () => () => {}, read: () => new Promise<never>(() => {}), stop: () => {},
  })
})
afterEach(() => { harness.cleanup(); clearAgentDisplayStatusOverrides(); unbind() })

const show = (contacts: Partial<ContactsContextValue> = { contacts: [agent] }, toast = vi.fn()) =>
  renderWithAppProviders(harness, <AgentDetailsHost />, { auth: { id: 'owner-1' }, contacts, toast })
const open = () => act(async () => { window.dispatchEvent(new CustomEvent(UI_EVENTS.openAgentDetails, { detail: { agentUserId: who.id } })) })
const find = (testId: string) => document.body.querySelector<HTMLButtonElement>(`[data-testid="${testId}"]`)
const press = (testId: string) => clickElement(find(testId)!)
const sheet = () => find('agent-details-sheet')
const alert = () => sheet()!.querySelector('[role="alert"]')
const drawn = () => !!find('agent-details')
const rows = () => [...find('agent-groups')!.children] as HTMLElement[]

it('on desktop the details open beside its conversation, not over the shell', async () => {
  stubs.mobile = false
  await show()
  await open()
  expect(stubs.openBeside).toHaveBeenCalledExactlyOnceWith(who.id, expect.any(Function))
  expect(sheet()).toBeNull()
})

it('on desktop an agent with no conversation to open still shows its details', async () => {
  stubs.mobile = false
  stubs.openBeside.mockImplementationOnce((_id: string, missing: () => void) => missing())
  await show()
  await open()
  await waitForCondition(drawn, 'the details should be drawn on their own')
  expect(sheet()!.textContent).toContain('Reads the tests')
})

it('its identity is held and its profile is not: the page is there at once, and fills when the profile comes', async () => {
  stubs.read.mockReturnValue(new Promise(() => {}))
  const chat = { identitiesById: { [who.id]: contact(who) } } as never
  await renderWithAppProviders(harness, <AgentDetailsHost />, { auth: { id: 'owner-1' }, chat, contacts: {} })
  await open()
  expect(sheet()!.querySelector('[data-unknown]')).not.toBeNull()
  expect(sheet()!.querySelector('textarea, input')).toBeNull()
  await waitForCondition(() => stubs.read.mock.calls.length > 0, 'the agent should be read')
  expect(stubs.read.mock.calls).toEqual([[[who.id]]])
  await show()
  await waitForCondition(drawn, 'the details should follow the profile')
  expect(sheet()!.textContent).toContain('Reads the tests')
})

it('the read fails: said on the page, and read again by the retry or when the link is back', async () => {
  stubs.read.mockRejectedValueOnce(new Error('boom'))
  await show({})
  await open()
  await waitForCondition(() => !!alert(), 'the failure should be said')
  // A phone's block: its retry is a round button, so the sentence leaves the asking to it.
  expect(alert()!.textContent).toBe('无法读取该智能体的资料')
  await clickElement(alert()!.querySelector('button')!)
  await waitForCondition(() => stubs.read.mock.calls.length === 2, 'the retry should read again')
  link.os(false)
  link.os(true)
})

it('closes once the agent is removed', async () => {
  setAgentDisplayStatusOverride(who.id, 'removed')
  await show()
  await open()
  await waitForCondition(() => !sheet(), 'a removed agent has no details')
})

it('archiving closes the page; dismissing the choice keeps it', async () => {
  const removeOwnedAgent = vi.fn(async () => {})
  await show({ contacts: [agent], removeOwnedAgent })
  await open()
  await waitForCondition(drawn, 'the details should be drawn')
  stubs.archive.mockResolvedValueOnce(false)
  await press('agent-details-more')
  await press('agent-details-archive')
  expect(stubs.archive).toHaveBeenLastCalledWith(who.id, 'Helper', removeOwnedAgent)
  expect(sheet()).not.toBeNull()
  stubs.archive.mockResolvedValueOnce('common.details')
  await press('agent-details-more')
  await press('agent-details-archive')
  await waitForCondition(() => !sheet(), 'an archived agent leaves its details')
})

it('指令 opens as a page of its own and returns to the details', async () => {
  await show()
  await open()
  await waitForCondition(drawn, 'the details should be drawn')
  await press('agent-details-instructions')
  expect(find('instructions-stub')).not.toBeNull()
  await clickElement(sheet()!.querySelector<HTMLButtonElement>('button[aria-label="返回"]')!)
  expect(drawn()).toBe(true)
})

/** An editor whose text the machine refused. */
const refused = { pending: () => true, settle: async () => false }
const asked = (times: number) => waitForCondition(() => stubs.ask.mock.calls.length === times, 'the unsaved text should be asked about')
const answer = (drop: boolean) => act(async () => { const [, props] = stubs.ask.mock.lastCall!; if (drop) props.onSuccess(); else props.onClose() })

it('指令 that could not be saved is asked about before back, Escape or a click outside drops it', async () => {
  stubs.mobile = false
  stubs.openBeside.mockImplementationOnce((_id: string, missing: () => void) => missing())
  await show()
  await open()
  await waitForCondition(drawn, 'the details should be drawn')
  await press('agent-details-instructions')
  stubs.nav!.editors.own = refused

  await act(async () => { document.activeElement!.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true })) })
  await asked(1)
  await answer(false)
  expect(find('instructions-stub')).not.toBeNull()

  const backdrop = document.body.querySelector<HTMLElement>('.gg-sheet-backdrop')!
  await act(async () => { for (const type of ['pointerdown', 'mousedown', 'pointerup', 'mouseup', 'click']) backdrop.dispatchEvent(new MouseEvent(type, { bubbles: true })) })
  await asked(2)
  await answer(false)
  expect(find('instructions-stub')).not.toBeNull()

  await clickElement(sheet()!.querySelector<HTMLButtonElement>('button[aria-label="返回"]')!)
  await asked(3)
  await answer(true)
  await waitForCondition(drawn, 'dropping the text goes back to the details')
})

it('each 指令 page keeps its own unsaved text: another one that is saved does not clear it', async () => {
  const first = createInstructionsNav(), second = createInstructionsNav()
  first.editors.own = refused
  second.editors.own = { pending: () => false, settle: async () => true }
  expect(second.mayLeave((key) => key)).toBe(true)
  expect(stubs.ask).not.toHaveBeenCalled()
  const may = first.mayLeave((key) => key)
  await asked(1)
  await answer(false)
  expect(await may).toBe(false)
})

it('has no group to open when it is in none', async () => {
  await show({ contacts: [agent], groupChats: [] })
  await open()
  await waitForCondition(drawn, 'the details should be drawn')
  expect(find('agent-details-groups')!.textContent).toContain('暂无')
  expect(find('agent-details-groups')!.disabled).toBe(true)
})

it('重试 reads my group list again when that is what could not be read', async () => {
  const refreshChats = vi.fn(async () => {})
  await renderWithAppProviders(harness, <AgentDetailsHost />, {
    auth: { id: 'owner-1' }, contacts: { contacts: [agent], groupChats: [desk], groupChatsStatus: 'error' }, chat: { refreshChats },
  })
  await open()
  await waitForCondition(drawn, 'the details should be drawn')
  await press('agent-details-groups')
  const retry = [...find('agent-groups')!.querySelectorAll('button')].find((button) => button.getAttribute('aria-label')?.endsWith('重试'))
  await clickElement(retry!)
  expect(refreshChats).toHaveBeenCalledOnce()
})

it('管理 changes only those not listening that way yet, and keeps chosen what did not leave', async () => {
  const toast = vi.fn()
  await show({ contacts: [agent], groupChats: [desk, lab] }, toast)
  await open()
  await waitForCondition(drawn, 'the details should be drawn')
  expect(find('agent-details-groups')!.textContent).toContain('2 个')
  await press('agent-details-groups')
  await press('agent-groups-manage')
  expect(find('agent-groups-remove')!.disabled).toBe(true)
  for (const row of rows()) await clickElement(row.matches('[role="checkbox"]') ? row : row.querySelector<HTMLElement>('[role="checkbox"]')!)
  await press('agent-groups-listen')
  expect(stubs.setListenMode.mock.calls).toEqual([[lab.id, who.id, 'active']])

  await press('agent-groups-manage')
  await press('agent-groups-manage')
  for (const row of rows()) await clickElement(row.matches('[role="checkbox"]') ? row : row.querySelector<HTMLElement>('[role="checkbox"]')!)
  stubs.removeMember.mockImplementation(async (chatId: string) => { if (chatId === lab.id) throw new Error('no') })
  await press('agent-groups-remove')
  await waitForCondition(() => toast.mock.calls.length > 0, 'the group that did not let it go should be said')
  expect(stubs.removeMember.mock.calls.map(([chatId]) => chatId)).toEqual([desk.id, lab.id])
  expect(find('agent-groups-bar')!.textContent).toContain('已选 1 个')
})
