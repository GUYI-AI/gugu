// @vitest-environment jsdom
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { groupAvatarColors } from '@gugu/core/shared/ui/groupAvatar'
import { TOUR_GROUP_CREATED } from '../../../../apps/desktop/src/lib/productTourTask'
import { CreateGroupChatSheet } from '../../../../apps/desktop/src/components/CreateGroupChatModal'
import { InviteConfirmHost } from '../../../../apps/desktop/src/components/InviteConfirmHost'
import { pressSystemBack } from '../../../support/systemBack'
import { clickElement, contact, createReactHarness, renderWithAppProviders, typeInto } from '../../../support/testHarness'

vi.mock('../../../../apps/desktop/src/lib/chat', () => import('../../../support/contactsChatServiceTestDouble'))
vi.mock('../../../../apps/desktop/src/hooks/useAgentDisplayStatus', () => import('../../../support/agentDisplayStatusTestDouble'))
const policy = vi.hoisted(() => ({ check: vi.fn() }))
vi.mock('../../../../apps/desktop/src/lib/groups/groupAdmin', () => ({ currentGroupAdmin: async () => ({ checkInvitePolicy: policy.check }) }))
const mode = vi.hoisted(() => ({ mobile: false }))
vi.mock('../../../../apps/desktop/src/hooks/useMobileShell', async (original) => ({
  ...await original<typeof import('../../../../apps/desktop/src/hooks/useMobileShell')>(),
  useMobileShell: () => mode.mobile,
}))


const id = '6f1c2b0e-5a4d-4c3b-8a29-1d0e9f8c7b6a'
const providers = { auth: { id: 'owner-1' }, contacts: { contacts: [contact({ id: 'alice', display_name: 'Alice' })], groupChats: [] } }
let h: ReturnType<typeof createReactHarness>
beforeEach(() => {
  mode.mobile = false
  policy.check.mockReset().mockResolvedValue({ answer: 'allow' })
  h = createReactHarness()
  vi.spyOn(crypto, 'randomUUID').mockReturnValue(id)
})
afterEach(() => { h.cleanup(); vi.restoreAllMocks() })
const q = <T extends HTMLElement = HTMLButtonElement>(testId: string) => document.querySelector<T>(`[data-testid="${testId}"]`)!
const alice = () => vi.waitFor(() => document.querySelector<HTMLElement>('[data-contact-option="alice"]')!)

it('names the group first, keeps the picks across back, and creates a group of one under the id its face was drawn from', async () => {
  const create = vi.fn().mockResolvedValue(id), created = vi.fn()
  await renderWithAppProviders(h, <CreateGroupChatSheet open onClose={vi.fn()} onCreated={created} />, { ...providers, chat: { chats: [], createGroupChat: create } })
  const name = () => q<HTMLInputElement>('create-group-name')
  expect(q('create-group-next').disabled).toBe(true)
  await typeInto(name(), '   ')
  expect(q('create-group-next').disabled).toBe(true)
  await typeInto(name(), '杭州出行')
  expect(q('create-group-next').disabled).toBe(false)
  expect(q('create-group-modal').querySelector('[data-group-face]')!.innerHTML).toContain(`stroke="${groupAvatarColors(id, 'light').strokeColor}"`)

  await clickElement(q('create-group-next'))
  await clickElement(await alice())
  expect(q('member-picker-back').hasAttribute('data-phone-page-back')).toBe(false)
  await clickElement(q('member-picker-back'))
  expect(name().value).toBe('杭州出行')
  await clickElement(q('create-group-next'))
  expect((await alice()).getAttribute('aria-selected')).toBe('true')

  await clickElement(await alice())
  expect(document.querySelector('[data-testid="create-group-skip"]')).toBeNull()
  const confirm = document.querySelector<HTMLButtonElement>('[data-picker-confirm]')!
  expect(confirm.disabled).toBe(false)
  await clickElement(confirm)
  expect(create).toHaveBeenCalledExactlyOnceWith('杭州出行', [], null, id, false)
  expect(created).toHaveBeenCalledExactlyOnceWith(id)
})

it('passes selected members when creating a group', async () => {
  const create = vi.fn().mockResolvedValue(id)
  await renderWithAppProviders(h, <CreateGroupChatSheet open onClose={vi.fn()} onCreated={vi.fn()} />, { ...providers, chat: { chats: [], createGroupChat: create } })
  await typeInto(q<HTMLInputElement>('create-group-name'), 'Trip')
  await clickElement(q('create-group-next'))
  const confirm = () => document.querySelector<HTMLButtonElement>('[data-picker-confirm]')!
  expect(confirm().textContent).toBe('新建群聊')
  await alice()
  expect(confirm().disabled).toBe(false)
  await clickElement(await alice())
  await clickElement(confirm())
  expect(create).toHaveBeenCalledExactlyOnceWith('Trip', ['alice'], null, id, false)
})

it('advances the guide only after the real create request succeeds, never on failure', async () => {
  const create = vi.fn().mockRejectedValueOnce(new Error('creation failed')).mockResolvedValueOnce(id)
  const created = vi.fn(), announced = vi.fn()
  window.addEventListener(TOUR_GROUP_CREATED, announced)
  try {
    await renderWithAppProviders(h, <CreateGroupChatSheet open onClose={vi.fn()} onCreated={created} />, { ...providers, chat: { chats: [], createGroupChat: create } })
    await typeInto(q<HTMLInputElement>('create-group-name'), 'Real group')
    await clickElement(q('create-group-next'))
    await clickElement(document.querySelector<HTMLButtonElement>('[data-picker-confirm]')!)
    expect(created).not.toHaveBeenCalled()
    expect(announced).not.toHaveBeenCalled()
    await clickElement(document.querySelector<HTMLButtonElement>('[data-picker-confirm]')!)
    expect(created).toHaveBeenCalledExactlyOnceWith(id)
    expect(announced).toHaveBeenCalledOnce()
    expect((announced.mock.calls[0][0] as CustomEvent).detail).toEqual({ chatId: id })
  } finally { window.removeEventListener(TOUR_GROUP_CREATED, announced) }
})

it('requires a nonblank phone group name and preserves picks when returning from the member picker', async () => {
  mode.mobile = true
  const create = vi.fn().mockResolvedValue(id), created = vi.fn()
  await renderWithAppProviders(h, <CreateGroupChatSheet open onClose={vi.fn()} onCreated={created} />, {
    ...providers, chat: { chats: [], createGroupChat: create },
  })
  const name = () => q<HTMLInputElement>('create-group-name')
  expect(name().value).toBe('')
  expect(q('create-group-next').disabled).toBe(true)
  await typeInto(name(), '  ')
  expect(q('create-group-next').disabled).toBe(true)
  await typeInto(name(), ' 手机测试群 ')
  await clickElement(q('create-group-next'))
  expect(q('member-picker-back').hasAttribute('data-phone-page-back')).toBe(true)
  const picker = q('member-picker')
  expect(picker.querySelector('[data-picker-source][aria-checked="true"]')).not.toBeNull()
  const option = await alice()
  expect(option.querySelector('.gg-list-row-meta > span[aria-hidden="true"]')).not.toBeNull()
  await clickElement(option)
  await clickElement(q('member-picker-back'))
  expect(name().value).toBe(' 手机测试群 ')
  expect(create).not.toHaveBeenCalled()
  // Android Back from the picker is that same ‹: the name step again, not the whole sheet closed.
  await clickElement(q('create-group-next'))
  expect(await pressSystemBack()).toBe(true)
  expect(name().value).toBe(' 手机测试群 ')
  await clickElement(q('create-group-next'))
  expect((await alice()).getAttribute('aria-selected')).toBe('true')
  await clickElement(document.querySelector<HTMLButtonElement>('[data-picker-confirm]')!)
  expect(create).toHaveBeenCalledExactlyOnceWith('手机测试群', ['alice'], null, id, false)
  expect(created).toHaveBeenCalledExactlyOnceWith(id)
})

it('creates nothing until the sandbox rule is agreed to, and keeps the picks when it is not', async () => {
  policy.check.mockResolvedValue({ answer: 'confirm', ownAgents: [{ id: 'a', name: '周报助手' }], othersAgents: false })
  const create = vi.fn().mockResolvedValue(id)
  await renderWithAppProviders(h, <><CreateGroupChatSheet open onClose={vi.fn()} onCreated={vi.fn()} /><InviteConfirmHost /></>, { ...providers, chat: { chats: [], createGroupChat: create } })
  await typeInto(q<HTMLInputElement>('create-group-name'), 'Trip')
  await clickElement(q('create-group-next'))
  await clickElement(await alice())
  const confirm = () => document.querySelector<HTMLButtonElement>('[data-picker-confirm]')!
  await clickElement(confirm())
  const asked = () => vi.waitFor(() => { if (!q('invite-confirm')) throw new Error('not asked'); return q('invite-confirm') })
  expect((await asked()).textContent).toContain('创建后，群里的人都能让它做事。')
  expect(policy.check).toHaveBeenCalledExactlyOnceWith(null, ['alice'])
  expect(create).not.toHaveBeenCalled()

  await clickElement(q('invite-confirm').querySelector('.gg-askbox-buttons button')!)
  await vi.waitFor(() => expect(confirm().disabled).toBe(false))
  expect(create).not.toHaveBeenCalled()
  expect((await alice()).getAttribute('aria-selected')).toBe('true')

  await clickElement(confirm())
  await asked()
  await clickElement(q('invite-confirm-go'))
  await vi.waitFor(() => expect(create).toHaveBeenCalledExactlyOnceWith('Trip', ['alice'], null, id, true))
})
