import { beforeEach, expect, it, vi } from 'vitest'

const admin = vi.hoisted(() => ({ checkInvitePolicy: vi.fn(), info: vi.fn(async (_chatId: string) => ({ name: 'Trip' })) }))
vi.mock('@/lib/groups/groupAdmin', () => ({ currentGroupAdmin: async () => admin }))
vi.mock('@/lib/chatSummariesBridge', () => ({ readChatSummary: (id: string) => (id === 'topic' ? { sourceChatId: 'group' } : undefined) }))

const { confirmInvite, confirmNewAgent, shownInviteQuestion } = await import('@/lib/groups/inviteConfirm')
const ask = { answer: 'confirm', ownAgents: [], othersAgents: false } as const
beforeEach(() => vi.clearAllMocks())

it('asks nothing where the database allows, and leaves the addition unconfirmed', async () => {
  admin.checkInvitePolicy.mockResolvedValue({ answer: 'allow' })
  await expect(confirmInvite('group', ['a'], 'add')).resolves.toEqual({ confirmed: false })
  expect(shownInviteQuestion()).toBeNull()
})

it.each([[true, { confirmed: true }], [false, null]])('waits for the person: agreed %s', async (agreed, result) => {
  admin.checkInvitePolicy.mockResolvedValue({ ...ask, othersAgents: true })
  const go = confirmInvite('topic', ['a'], 'add')
  await vi.waitFor(() => expect(shownInviteQuestion()?.groupName).toBe('Trip'))
  expect(admin.info).toHaveBeenCalledWith('group')
  shownInviteQuestion()!.settle(agreed)
  await expect(go).resolves.toEqual(result)
  expect(shownInviteQuestion()).toBeNull()
})

it('a new agent that starts sandboxed is asked about only for the agents already there', async () => {
  admin.checkInvitePolicy.mockResolvedValue(ask)
  await expect(confirmNewAgent('group', true)).resolves.toEqual({ confirmed: false })
  expect(admin.checkInvitePolicy).toHaveBeenCalledWith('group', ['agent'])
  expect(shownInviteQuestion()).toBeNull()
})

it('a refusal stops the addition', async () => {
  admin.checkInvitePolicy.mockResolvedValue({ answer: 'refuse' })
  await expect(confirmInvite('group', ['a'], 'add')).rejects.toThrow('invite_refused_agent_to_agent')
})
