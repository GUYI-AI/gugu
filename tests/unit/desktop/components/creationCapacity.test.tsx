// @vitest-environment jsdom
import { act } from 'react'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import '@/i18n/registerContactsCatalog'
import { GroupCapacity } from '@/components/chat/GroupCapacity'
import { AgentCapacity, GroupWarning } from '@/components/usage/AgentCapacity'
import { useHomeLimitKeys } from '@/components/usage/useHomeLimitKeys'
import { CreateGroupChatSheet } from '@/components/CreateGroupChatModal'
import { dismissNotice, persistentNotices } from '@/lib/notices'
import { followRendererSession } from '@/lib/replica'
import { SurfaceShown } from '@/lib/retainedSurface'
import { UI_EVENTS } from '@/lib/uiEvents'
import { resourceUsage, type ResourceItem } from '@/lib/usage/resources'
import { useAgentLimit } from '@/lib/usage/useLimitItems'
import { useGroupCreation } from '@/store/useGroupCreation'
import { clickElement, contact, createReactHarness, renderWithAppProviders, typeInto } from '../../../support/testHarness'

import { registerLocaleNamespace } from '@/i18n/runtime'
registerLocaleNamespace('resourceOffer', { 'zh-CN': { label: '团队版' }, 'en-US': { label: 'team plan' } })

const fixture = vi.hoisted(() => ({ rpc: vi.fn(), mobile: false, billing: true, confirm: vi.fn(), create: vi.fn() }))
vi.mock('@gugu/edition/renderer', async original => {
  const { edition } = await original<typeof import('@gugu/edition/renderer')>()
  const isManaged = (user: { accountKind?: string } | null | undefined) => user?.accountKind === 'organization'
  return { edition: { ...edition, account: { ...edition.account, isManaged } } }
})
vi.mock('@/hooks/useMobileShell', () => ({ useMobileShell: () => fixture.mobile, readMobileShell: () => fixture.mobile }))
vi.mock('@/hooks/useAgentDisplayStatus', () => import('../../../support/agentDisplayStatusTestDouble'))
vi.mock('@/lib/installationCapabilities', async original => ({ ...await original<object>(), useCapability: () => fixture.billing }))
vi.mock('@/lib/supabase', async original => ({ ...await original<object>(), chatDb: {
  rpc: (name: string, args: unknown) => name === 'resource_usage' ? fixture.rpc(name, args) : Promise.resolve({ data: [], error: null }),
} }))
vi.mock('@/lib/appLinks', async original => ({ ...await original<object>(), canPurchaseHere: () => true }))
vi.mock('@/lib/archiveOwnedAgent', async original => ({ ...await original<object>(), confirmOwnedAgentsArchive: fixture.confirm }))
vi.mock('@/lib/chat', async () => {
  const original = await import('../../../support/contactsChatServiceTestDouble')
  return { chatService: { ...original.chatService, createGroupChat: fixture.create } }
})
vi.mock('@/lib/groups/inviteConfirm', async original => ({ ...await original<object>(), confirmInvite: async () => ({ confirmed: false }) }))

const agent = { key: 'agent_total', label: 'Agents', used: 12, reserved: 0, limit: 15, unit: 'count',
  shared: false, overage: 0, resets_at: null, warning: false, message: null, observe_only: false } satisfies ResourceItem
const group = { ...agent, key: 'groups_per_user', label: 'Groups', used: 17, limit: 17 }
const answer = (item: ResourceItem) => ({ error: null, data: {
  group_id: null, evaluated_at: '2033-02-03T12:00:00Z', expires_at: null, items: [item],
  upgrade: { groups_label: 'Sample', groups_per_user: 37 },
} })
let view: ReturnType<typeof createReactHarness>
const testId = (id: string) => document.querySelector<HTMLButtonElement>(`[data-testid="${id}"]`)!
const warning = () => persistentNotices.read().find(row => row.testId === 'agent-limit-warning' && !row.deferred)
const providers = { auth: { id: 'owner' }, contacts: { contacts: [
  contact({ id: 'mine', type: 'agent', owner_user_id: 'owner', display_name: 'My agent' }),
  contact({ id: 'theirs', type: 'agent', owner_user_id: 'another' }),
] } }

function Composer() {
  const limit = useAgentLimit(true, true)
  return <><AgentCapacity limit={limit} /><input disabled={limit.full} /></>
}

beforeEach(() => {
  fixture.rpc.mockReset()
  fixture.create.mockReset()
  fixture.confirm.mockReset()
  fixture.mobile = false
  fixture.billing = true
  vi.spyOn(document, 'visibilityState', 'get').mockReturnValue('visible')
  view = createReactHarness()
})
afterEach(() => {
  view.cleanup()
  dismissNotice('resource-agent-near')
  dismissNotice('resource-group-near')
  followRendererSession('SIGNED_OUT', null)
})

it.each([[false, 'subscriptions'], [true, 'account']] as const)('claims only the visible home warning and opens the limits without replaying it (phone: %s)', async (mobile, section) => {
  fixture.mobile = mobile
  fixture.rpc.mockResolvedValueOnce(answer({ ...agent, warning: true })).mockResolvedValue(answer(agent))
  const home = (shown: boolean) => renderWithAppProviders(view, <SurfaceShown shown={shown}><Composer /></SurfaceShown>, providers)
  await home(false)
  expect(fixture.rpc).not.toHaveBeenCalled()
  await home(true)
  expect(fixture.rpc).toHaveBeenCalledWith('resource_usage', { p_group: null, p_scope: 'all', p_claim: true, p_keys: ['agent_total'] })
  expect(warning()?.title).toContain('智能体快到上限了（12/15）')
  expect(warning()?.action?.label).toBe('查看上限')
  const open = vi.fn()
  window.addEventListener(UI_EVENTS.openSettings, open)
  try {
    await act(async () => warning()!.action!.onClick())
    expect(open.mock.calls[0]![0].detail.section).toBe(section)
    expect(warning()).toBeUndefined()
    await act(async () => resourceUsage.refresh(null))
    expect(warning()).toBeUndefined()
  } finally { window.removeEventListener(UI_EVENTS.openSettings, open) }
})

it('warns without a button where there is no billing and so no limits section', async () => {
  fixture.billing = false
  fixture.rpc.mockResolvedValue(answer({ ...agent, warning: true }))
  await renderWithAppProviders(view, <Composer />, providers)
  expect(warning()?.title).toContain('智能体快到上限了（12/15）')
  expect(warning()?.action).toBeUndefined()
})

it('offers the team plan on desktop when the digital employee limit is reached', async () => {
  fixture.rpc.mockResolvedValue(answer({ ...agent, used: 15 }))
  await renderWithAppProviders(view, <Composer />, providers)
  const notice = testId('agent-capacity')
  expect(notice.textContent).toBe('智能体已到上限（15/15）。归档不用的，或了解团队版。')
  expect(notice.querySelector('a')?.textContent).toBe('了解团队版')
  expect(notice.textContent).not.toContain('Sample')
})

it('archives only own agents, keeps a cancellation and waits for an actual free slot after overage', async () => {
  fixture.mobile = true
  fixture.rpc.mockResolvedValueOnce(answer({ ...agent, used: 16 })).mockResolvedValueOnce(answer({ ...agent, used: 15 }))
    .mockResolvedValue(answer({ ...agent, used: 14 }))
  fixture.confirm.mockResolvedValueOnce(null).mockResolvedValue({ archived: [{ id: 'mine' }], failed: [] })
  await renderWithAppProviders(view, <Composer />, providers)
  expect(testId('agent-capacity').textContent).toContain('智能体 16 个，上限 15 个。已有的照常用，暂时不能新建。')
  expect(view.container.querySelector('a')).toBeNull()
  await clickElement(testId('open-agent-archive'))
  expect(document.querySelectorAll('[data-testid="archive-one"]')).toHaveLength(1)
  expect(testId('archive-inactive')).toBeNull()
  await clickElement(testId('archive-one'))
  expect(fixture.confirm).toHaveBeenCalledWith([{ id: 'mine', name: 'My agent' }], expect.any(Function))
  expect(fixture.rpc).toHaveBeenCalledTimes(1)
  await clickElement(testId('archive-one'))
  expect(view.container.querySelector('input')!.disabled).toBe(true)
  expect(view.container.textContent).toContain('15/15')
  await act(async () => resourceUsage.refresh(null))
  expect(view.container.querySelector('input')!.disabled).toBe(false)
  expect(view.container.textContent).toContain('14/15')
})

it.each([false, true])('blocks Next and Enter, offering only supported group actions (phone %s)', async mobile => {
  fixture.mobile = mobile
  fixture.rpc.mockResolvedValue(answer(group))
  const close = vi.fn()
  const sheet = (open: boolean) => renderWithAppProviders(view,
    <CreateGroupChatSheet open={open} onClose={close} onCreated={vi.fn()} />, providers)
  await sheet(false)
  expect(fixture.rpc).not.toHaveBeenCalled()
  await sheet(true)
  expect(fixture.rpc).toHaveBeenCalledWith('resource_usage', expect.objectContaining({ p_claim: true, p_keys: ['groups_per_user'] }))
  const name = document.querySelector<HTMLInputElement>('[data-testid="create-group-name"]')!
  await typeInto(name, 'Draft')
  expect(testId('create-group-next').disabled).toBe(true)
  await act(async () => { name.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true })) })
  expect(testId('member-picker')).toBeNull()
  expect(testId('group-creation-limit').textContent).toContain('17/17')
  expect(!!testId('upgrade-groups')).toBe(!mobile)
  const open = vi.fn()
  window.addEventListener(UI_EVENTS.openSettings, open)
  try {
    if (mobile) {
      expect(testId('group-creation-limit').querySelector('a')).toBeNull()
      await clickElement(testId('manage-groups'))
      expect(open).not.toHaveBeenCalled()
    } else {
      expect(testId('group-creation-limit').textContent).toContain('37')
      await clickElement(testId('upgrade-groups'))
      expect(open.mock.calls[0]![0].detail.section).toBe('subscriptions')
    }
    expect(close).toHaveBeenCalledOnce()
  } finally { window.removeEventListener(UI_EVENTS.openSettings, open) }
})

it('keeps existing groups available and omits an upgrade without room for another group', async () => {
  fixture.rpc.mockResolvedValue(answer({ ...group, used: 38 }))
  await renderWithAppProviders(view, <CreateGroupChatSheet open onClose={vi.fn()} onCreated={vi.fn()} />, providers)
  const notice = testId('group-creation-limit')
  expect(notice.textContent).toContain('我是群主的群 38 个，上限 17 个。已有的照常用，暂时不能新建。')
  expect(notice.querySelector('a')?.textContent).toBe('了解团队版')
  expect(testId('upgrade-groups')).toBeNull()
})

it.each([[false, 'subscriptions'], [true, 'account']] as const)('warns at home that their groups are nearly used up, with the way to the limits (phone: %s)', async (mobile, section) => {
  fixture.mobile = mobile
  fixture.rpc.mockResolvedValue(answer({ ...group, used: 14, limit: 17, warning: true }))
  await renderWithAppProviders(view, <GroupWarning />, providers)
  expect(fixture.rpc).toHaveBeenCalledWith('resource_usage', { p_group: null, p_scope: 'all', p_claim: true, p_keys: ['agent_total', 'groups_per_user'] })
  const card = () => persistentNotices.read().find(row => row.testId === 'group-limit-warning' && !row.deferred)
  expect(card()?.title).toBe('我是群主的群快到上限了（14/17）。解散不用的就能腾出来。')
  expect(card()?.action?.label).toBe('查看上限')
  const open = vi.fn()
  window.addEventListener(UI_EVENTS.openSettings, open)
  try {
    await act(async () => card()!.action!.onClick())
    expect(open.mock.calls[0]![0].detail.section).toBe(section)
    expect(card()).toBeUndefined()
  } finally { window.removeEventListener(UI_EVENTS.openSettings, open) }
})

function Home() {
  const limit = useAgentLimit(true, true, useHomeLimitKeys())
  return <><GroupWarning /><AgentCapacity limit={limit} /></>
}

it.each([
  ['a person\'s own account reads both home meters at once', undefined, [['agent_total', 'groups_per_user']]],
  ['an organization account reads each home meter by itself', 'organization', [['agent_total'], ['groups_per_user']]],
] as const)('%s', async (_, accountKind, asked) => {
  fixture.rpc.mockResolvedValue(answer(agent))
  await renderWithAppProviders(view, <Home />, { ...providers, auth: { id: 'owner', accountKind } })
  expect(fixture.rpc.mock.calls.map(call => (call[1] as { p_keys: string[] }).p_keys).sort()).toEqual(asked)
})

it.each([
  ['groups', 'group-limit-warning', { ...group, used: 14, limit: 17, warning: true }, <GroupWarning key="groups" />],
  ['agents', 'agent-limit-warning', { ...agent, warning: true }, <Composer key="agents" />],
] as const)('sends an organization account to its team usage page for its own %s', async (_, id, item, surface) => {
  fixture.billing = false
  fixture.rpc.mockResolvedValue(answer(item))
  await renderWithAppProviders(view, surface, { ...providers, auth: { id: 'owner', accountKind: 'organization' } })
  const card = persistentNotices.read().find(row => row.testId === id && !row.deferred)
  expect(card?.action?.label).toBe('查看用量')
  const settings = vi.fn(), organization = vi.fn()
  window.addEventListener(UI_EVENTS.openSettings, settings)
  window.addEventListener(UI_EVENTS.openOrganization, organization)
  try {
    await act(async () => card!.action!.onClick())
    expect(organization.mock.calls[0]![0].detail.section).toBe('usage')
    expect(settings).not.toHaveBeenCalled()
  } finally {
    window.removeEventListener(UI_EVENTS.openSettings, settings)
    window.removeEventListener(UI_EVENTS.openOrganization, organization)
  }
})

const members = { ...agent, key: 'group_members', used: 200, limit: 200, action: 'Plan advice.', message: 'Server sentence.' }

it.each([
  ['its owner', true, false, members.action, '群已满（200/200）。移除成员后再添加；Pro 和 Max 的群不限人数，升级会员。'],
  ['its owner on a phone', true, true, members.action, '群已满（200/200）。移除成员后再添加。'],
  ['anybody else', false, false, members.action, 'Server sentence.'],
  ['its owner under the group’s own number', true, false, null, 'Server sentence.'],
])('tells %s how a full group can grow', async (_, owner, mobile, action, sentence) => {
  fixture.mobile = mobile
  const { data } = answer({ ...members, action })
  fixture.rpc.mockResolvedValue({ error: null, data: { ...data, group_id: 'room' } })
  await renderWithAppProviders(view, <GroupCapacity chatId="room" owner={owner} />, providers)
  expect(testId('group-capacity').textContent).toBe(sentence)
  const upgrade = testId('upgrade-group-members')
  expect(!!upgrade).toBe(sentence.includes('升级会员'))
  if (!upgrade) return
  const open = vi.fn()
  window.addEventListener(UI_EVENTS.openSettings, open)
  try {
    await clickElement(upgrade)
    expect(open.mock.calls[0]![0].detail.section).toBe('subscriptions')
  } finally { window.removeEventListener(UI_EVENTS.openSettings, open) }
})

it('preserves the refusal if capacity changes during the group picker', async () => {
  const denial = '我是群主的群已到上限（17/17）。请解散不用的群。'
  fixture.rpc.mockResolvedValueOnce(answer({ ...group, warning: true, used: 14 })).mockResolvedValue(answer({ ...group, message: denial }))
  const create = vi.fn().mockRejectedValue(new Error(denial))
  await renderWithAppProviders(view, <CreateGroupChatSheet open onClose={vi.fn()} onCreated={vi.fn()} />,
    { ...providers, contacts: { contacts: [] }, chat: { createGroupChat: create } })
  await typeInto(document.querySelector<HTMLInputElement>('[data-testid="create-group-name"]')!, 'Draft')
  expect(testId('group-creation-limit').textContent).toContain('还能建 3 个')
  await clickElement(testId('create-group-next'))
  const submit = () => document.querySelector<HTMLButtonElement>('[data-picker-confirm]')!
  await clickElement(submit())
  expect(testId('group-creation-limit').textContent).toContain(denial)
  expect(submit().disabled).toBe(true)
  expect(create).toHaveBeenCalledOnce()
})

it('opens a committed group exactly once and reports the invitation refusal', async () => {
  const denied = '群成员已到上限（23/23）。请联系群管理员调整人数或腾出名额。'
  fixture.create.mockResolvedValue({ chat_id: 'made', invitations: [], invitation_errors: [{ error: denied }, { error: 'unknown' }] })
  const opened = vi.fn(), toast = vi.fn()
  let create!: ReturnType<typeof useGroupCreation>
  function Harness() {
    create = useGroupCreation({ userId: 'owner', opened, toast })
    return null
  }
  await view.render(<Harness />)
  await expect(create('Draft', ['a', 'b'])).resolves.toBe('made')
  expect(opened).toHaveBeenCalledOnce()
  expect(fixture.create).toHaveBeenCalledOnce()
  expect(toast).toHaveBeenCalledWith(expect.stringContaining('群已创建'), 'error', denied)
})
