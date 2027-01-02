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

it('a new agent that starts sandboxed is nothing to ask about, whoever is in the group', async () => {
  await expect(confirmNewAgent('group', true)).resolves.toEqual({ confirmed: false })
  expect(admin.checkInvitePolicy).not.toHaveBeenCalled()
  expect(shownInviteQuestion()).toBeNull()
})

const no = Object.assign(new Error('agent_archived'), { code: '42501' })

it('one person who cannot be added leaves the others to be asked about and added', async () => {
  admin.checkInvitePolicy.mockImplementation(async (_chatId: string, ids: readonly string[]) => {
    if (ids.includes('gone')) throw no
    return { ...ask, othersAgents: true }
  })
  const go = confirmInvite('group', ['a', 'gone'], 'add')
  await vi.waitFor(() => expect(shownInviteQuestion()).not.toBeNull())
  expect(admin.checkInvitePolicy).toHaveBeenLastCalledWith('group', ['a'])
  shownInviteQuestion()!.settle(true)
  await expect(go).resolves.toEqual({ confirmed: true })
})

it('where nobody picked can be added, the additions themselves say why', async () => {
  admin.checkInvitePolicy.mockRejectedValue(no)
  await expect(confirmInvite('group', ['gone'], 'add')).resolves.toEqual({ confirmed: false })
  await expect(confirmNewAgent('group')).rejects.toThrow('agent_archived')
})

it('a person the question could not be asked about is not added along with the confirmed others', async () => {
  admin.checkInvitePolicy.mockImplementation(async (_chatId: string, ids: readonly string[]) => {
    if (ids.length > 1) throw no
    if (ids[0] === 'unreached') throw new Error('Failed to fetch')
    return { ...ask, othersAgents: true }
  })
  await expect(confirmInvite('group', ['a', 'unreached'], 'add')).rejects.toThrow('Failed to fetch')
  expect(shownInviteQuestion()).toBeNull()
})

it.each([
  [{ answer: 'allow' }, true, { confirmed: false }],
  [{ ...ask, othersAgents: true }, true, { confirmed: true }],
  [{ answer: 'allow' }, false, null],
] as const)('a dropped agent gets one named confirmation, with the policy warning only when required (%o)', async (policy, agreed, expected) => {
  admin.checkInvitePolicy.mockResolvedValue(policy)
  const go = confirmInvite('group', ['a'], 'add', 'Alice')
  await vi.waitFor(() => expect(shownInviteQuestion()).toMatchObject({ ...policy, groupName: 'Trip', droppedAgent: 'Alice' }))
  shownInviteQuestion()!.settle(agreed)
  await expect(go).resolves.toEqual(expected)
  expect(shownInviteQuestion()).toBeNull()
})
