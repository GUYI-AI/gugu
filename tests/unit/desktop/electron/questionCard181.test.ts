// gugu-dev#181 ⑨:agent 问自群里的那一句(session_ask_user 带的 source_link 指向群里一条),问题卡以这个 agent 的身份进那个群、
// 引用那一条;消息 id 就是问题自己的 uuid(重放收敛到同一条)。私聊不发(它的对话页已经在画这道题)。
// 别的「等人点头」(权限请求等)发同一种卡,但卡上不带任何内容:命令、路径、选项文字都不进群。
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { setSessionHostCopy, type SessionHostCopy } from '../../../../apps/desktop/electron/session/main/core/host-copy'
import { parseComposerCard } from '../../../../packages/core/src/shared/ui/agentCardModels'

const kinds = new Map<string, string>()
const writes: Array<Record<string, unknown>> = []
const remember = vi.fn((_card: unknown) => true)
let writeError: { message: string } | null = null

vi.mock('../../../../apps/desktop/electron/supabase', () => ({
  makeChatClient: () => ({
    from: () => {
      const filters: Record<string, string> = {}
      const query = {
        select: () => query,
        eq: (column: string, value: string) => { filters[column] = value; return query },
        maybeSingle: async () => ({ data: kinds.has(filters.id ?? '') ? { kind: kinds.get(filters.id ?? '') } : null, error: null }),
      }
      return query
    },
    rpc: async (name: string, args: Record<string, unknown>) => {
      if (name !== 'send_message_idempotent') throw new Error(`unexpected rpc ${name}`)
      expect(remember).toHaveBeenLastCalledWith({ chatId: args.p_chat_id, messageId: args.p_message_id, ownerUserId: 'owner-1' })
      writes.push(args)
      return { error: writeError }
    },
  }),
}))

const { postAskCard } = await import('../../../../apps/desktop/electron/sessionpage/question-card')
setSessionHostCopy({ askCard: 'A request is waiting for the owner' } as SessionHostCopy)

const GROUP = '11111111-1111-4111-8111-111111111111'
const DM = '22222222-2222-4222-8222-222222222222'
const SOURCE = '33333333-3333-4333-8333-333333333333'
const QUESTION = '44444444-4444-4444-8444-444444444444'
type Asked = Array<{ question: string; header?: string; multi_select?: boolean; options: Array<{ label: string; description?: string }> }>
const settlementQuestions = (questions: Asked) => questions.map(({ multi_select, options, ...question }) => ({
  ...question, multiSelect: multi_select === true,
  options: options.map(({ label, ...option }) => ({ optionId: label, name: label, ...option })),
}))
const post = (input: { itemId: string; questions?: Asked; sourceLink?: string }, currentSource?: string, agentUserId: string | null = 'agent-7') => postAskCard({
  auth: { accessToken: 'token', userId: 'owner-1' },
  caller: { agentUserId, deviceId: 'device-1', deviceLabel: 'Mac Studio', sessionId: 'session-1' },
  ask: { sessionId: 'session-1', projectId: 'project-1', itemId: input.itemId,
    ...(input.questions ? { questions: settlementQuestions(input.questions) } : {}),
    ...(input.sourceLink ? { sourceLink: input.sourceLink } : {}) },
  currentSource: async () => currentSource,
  remember,
})
const ask = (chatId: string, questions: Asked, agentUserId: string | null = 'agent-7') => post(
  { itemId: `agent-question:${QUESTION}`, questions, sourceLink: `gugu-chat://${chatId}/${SOURCE}` }, undefined, agentUserId)
const one = [{ question: '要把初始化提前吗？', options: [{ label: '提前' }, { label: '先不动' }] }]

beforeEach(() => {
  kinds.clear(); kinds.set(GROUP, 'group'); kinds.set(DM, 'dm')
  writes.length = 0
  writeError = null
  remember.mockClear()
  remember.mockReturnValue(true)
})

describe('a question asked from a group goes into that group (gugu-dev#181 ⑨)', () => {
  it('as the agent, quoting the message it was asked from, under the question\'s own id', async () => {
    await ask(GROUP, one)
    expect(writes).toHaveLength(1)
    expect(writes[0]).toMatchObject({
      p_message_id: QUESTION, p_chat_id: GROUP, p_sender_user_id: 'agent-7', p_to_user_ids: [],
      p_content_type: 'card', p_reply_to_message_id: SOURCE,
    })
    expect(parseComposerCard(writes[0]!.p_content as string)).toEqual({
      v: 1, type: 'question', text: '要把初始化提前吗？', options: ['提前', '先不动'], ownerUserId: 'owner-1',
      questions: [{ question: one[0].question, multiSelect: false, options: one[0].options.map(option => ({ optionId: option.label, name: option.label })) }],
      questionId: `agent-question:${QUESTION}`, sessionId: 'session-1', projectId: 'project-1', deviceId: 'device-1', machineLabel: 'Mac Studio',
    })
  })

  it('retains legacy options for compatibility when several questions or multi-select require the full flow', async () => {
    await ask(GROUP, [...one, { question: '再问一道', options: [{ label: 'a' }, { label: 'b' }] }])
    await ask(GROUP, [{ ...one[0], multi_select: true }])
    expect(writes.map((write) => parseComposerCard(write.p_content as string))).toMatchObject([{ options: [] }, { options: [] }])
  })

  it.each(['dm'])('a %s chat gets no duplicate card', async kind => {
    kinds.set(DM, kind)
    await ask(DM, one)
    expect(writes).toHaveLength(0)
    expect(remember).not.toHaveBeenCalled()
  })

  it.each(['group', 'topic'])('publishes every question, header and option description in a %s', async kind => {
    kinds.set(GROUP, kind)
    await ask(GROUP, [
      { ...one[0], header: '展示方式', options: [{ label: '聊天', description: '留在当前聊天回答' }] },
      { question: '覆盖哪里？', header: '范围', multi_select: true, options: [{ label: '群聊' }, { label: '话题', description: '跟随当前话题' }] },
      { question: '补充要求？', options: [] },
    ])
    expect(parseComposerCard(writes[0].p_content as string)).toMatchObject({
      v: 1, text: one[0].question, options: [], questions: [
        { question: one[0].question, header: '展示方式', multiSelect: false, options: [{ optionId: '聊天', name: '聊天', description: '留在当前聊天回答' }] },
        { question: '覆盖哪里？', header: '范围', multiSelect: true, options: [{ optionId: '群聊', name: '群聊' }, { optionId: '话题', name: '话题', description: '跟随当前话题' }] },
        { question: '补充要求？', multiSelect: false, options: [] },
      ],
    })
    expect(writes[0].p_content).toMatch(/^\{"v":1,"type":"question","text":/)
  })

  it('a card that cannot be posted fails aloud', async () => {
    writeError = { message: 'denied' }
    await expect(ask(GROUP, one)).rejects.toThrow('write failed: denied')
    await expect(ask(GROUP, one, null)).rejects.toThrow('no 咕咕 identity')
  })
})

describe('any other Ask raised while working on a group message goes there without its content', () => {
  const link = `gugu-chat://${GROUP}/${SOURCE}`

  it('names the Ask and nothing of what it asks', async () => {
    await post({ itemId: 'request-9' }, link)
    const card = parseComposerCard(writes[0]!.p_content as string)
    expect(card).toEqual({
      v: 1, type: 'question', text: 'A request is waiting for the owner', options: [], ownerUserId: 'owner-1',
      questionId: `agent-question:${writes[0]!.p_message_id}`, itemId: 'request-9',
      sessionId: 'session-1', projectId: 'project-1', deviceId: 'device-1', machineLabel: 'Mac Studio',
    })
    expect(writes[0]).toMatchObject({ p_chat_id: GROUP, p_reply_to_message_id: SOURCE, p_to_user_ids: [] })
  })

  it('keeps a question private when the agent did not choose the message it is asked from', async () => {
    await post({ itemId: 'agent-question:harness:k', questions: one }, link)
    expect(writes[0]!.p_content).not.toContain(one[0]!.question)
    expect(writes[0]!.p_content).not.toContain('提前')
  })

  // Its item id is the card's question id: the card still has to say that it carries no words.
  it('marks a private card of a question under its own id as one', async () => {
    await post({ itemId: `agent-question:${QUESTION}`, questions: one }, link)
    expect(parseComposerCard(writes[0]!.p_content as string)).toMatchObject({
      questionId: `agent-question:${QUESTION}`, itemId: `agent-question:${QUESTION}`,
    })
  })

  it('posts nothing without a source message, or once the Ask has ended', async () => {
    await post({ itemId: 'request-9' })
    remember.mockReturnValueOnce(false)
    await post({ itemId: 'request-9' }, link)
    expect(writes).toHaveLength(0)
  })
})
