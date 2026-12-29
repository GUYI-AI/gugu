// gugu-dev#181「派任务」:派出去的任务首句落成那个对话里的一张Agent 卡(宿主以主人身份写、不叫醒人),
// agent 拿到的第一轮按落点不同:群 = 这个群的投递信封(回群、引用卡);还没进群 = 信封里多一句「回在你自己的会话里」;
// 和人的私聊 = 原话(agent 进不去私聊)。项目群与普通群同一套:卡在群里、agent 的座位不动、不开话题。
// 群里的首轮总带派活说明(卡不点名,不说就是一条没 @ 它的群消息)。群规不由首轮带:agent 用 message_rules 自己读,首轮不另读群规。
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { parseComposerCard } from '../../../../packages/core/src/shared/ui/agentCardModels'
import { readFileLinkLines, withFileLinkLines } from '../../../../packages/core/src/shared/ui/fileLinkLines'
import { IMPLICIT_SESSION_HOME_PROJECT_ID } from '../../../../packages/core/src/shared/sessionProject'
import { renderFirstTurn } from '../../../../packages/core/src/local/agent/firstTurnRender'

const roster = [{ name: 'Claude 7', gugu_user_id: 'agent-7', agent_type: 'claude-code', path: '', prompt: '', created_at: 0 }]
const LOOK = 'https://storage.test/avatars/agent-look/v1/agent-7.json'
const chats = new Map<string, { kind: string; public_id: number | null; name: string | null; members: string[]; rules?: string }>()
const writes: Array<Record<string, unknown>> = []
const awaited: string[] = []
const rpcs: Array<{ name: string; args: Record<string, unknown> }> = []
const factReads: Array<Record<string, unknown>> = []
const pendingRequests = new Set<string>()
const factsHidden = new Set<string>()
let writeFailure: { message: string } | null = null
let readFailure: { message: string } | null = null

vi.mock('@gugu/core', () => ({ listAgents: vi.fn(async () => roster) }))
vi.mock('../../../../apps/desktop/electron/sessionpage/emdash-agent-provisioning', () => ({
  awaitSessionpageCloudIdentity: vi.fn(async (agentUserId: string) => { awaited.push(agentUserId) }),
}))
vi.mock('../../../../apps/desktop/electron/supabase', () => ({
  makeIdentityClient: () => ({
    from: (table: string) => {
      const filters: Record<string, string> = {}
      const query = {
        select: () => query,
        eq: (column: string, value: string) => { filters[column] = value; return query },
        maybeSingle: async () => ({ data: table === 'users' && filters.id === 'agent-7' ? { avatar: LOOK } : null, error: null }),
      }
      return query
    },
  }),
  makeChatClient: () => ({
    from(table: string) {
      const filters: Record<string, string> = {}
      const query = {
        select: () => query,
        eq: (column: string, value: string) => { filters[column] = value; return query },
        maybeSingle: async () => {
          if (table === 'messages') {
            const written = writes.some((write) => write.p_message_id === filters.id)
            return { data: written ? { id: filters.id } : null, error: readFailure }
          }
          if (table === 'chats') {
            const chat = chats.get(filters.id ?? '')
            return { data: chat ? { id: filters.id, kind: chat.kind, public_id: chat.public_id, name: chat.name } : null, error: null }
          }
          if (table === 'group_join_requests') {
            return { data: pendingRequests.has(filters.chat_id ?? '') ? { status: 'pending' } : null, error: null }
          }
          const chat = chats.get(filters.chat_id ?? '')
          return { data: chat?.members.includes(filters.user_id ?? '') ? { user_id: filters.user_id } : null, error: null }
        },
      }
      return query
    },
    rpc: async (name: string, args: Record<string, unknown>) => {
      if (name === 'send_message_idempotent') {
        writes.push(args)
        return { error: writeFailure }
      }
      if (name === 'chat_facts') {
        // As the RPC does: the room as its agent sees it, no row for a room the agent cannot see.
        factReads.push(args)
        const chat = chats.get(args.p_chat_id as string)
        const visible = chat?.members.includes(args.p_as_user_id as string) && !factsHidden.has(args.p_chat_id as string)
        return { data: visible ? [{ kind: chat!.kind, source_chat_id: null, group_prompt: chat!.rules ?? null }] : [], error: null }
      }
      rpcs.push({ name, args })
      throw new Error(`unexpected rpc ${name}`)
    },
  }),
}))

const { landAgentCardFirstTurn, agentCardDispatch, AGENT_CARD_NOT_MEMBER_HINT } = await import('../../../../apps/desktop/electron/sessionpage/agent-card-first-turn')
const FOLDER = { projectId: 'project-1', cwd: '/home/junjie/code/proj' }
const CARD_DISPATCH = agentCardDispatch(FOLDER)
const CARD = 'msg:00000000-0000-4000-8000-000000000004'

function land(chatId: string, text = '  登录页闪一下，看看为什么  ', folder = FOLDER) {
  return landAgentCardFirstTurn({
    auth: { accessToken: 'token', userId: 'owner-1' },
    sessionId: 'session-1',
    ...folder,
    agentUserId: 'agent-7',
    chatId,
    messageId: '00000000-0000-4000-8000-000000000004',
    text,
    deviceId: 'device-1',
    machineLabel: 'Mac Studio',
    senderIdentities: new Map([['owner-1', { guguNumber: 1001, displayName: '主人' }]]),
    timestamp: '2026-10-22 20:00',
    env: {},
  })
}

beforeEach(() => {
  chats.clear()
  writes.length = 0
  awaited.length = 0
  rpcs.length = 0
  factReads.length = 0
  pendingRequests.clear()
  factsHidden.clear()
  writeFailure = null
  readFailure = null
  roster[0]!.name = 'Claude 7'
})

describe('Agent card first turn (gugu-dev#181)', () => {
  it('writes the owner\'s card once the identity settled, names nobody, and hands the agent the group envelope', async () => {
    chats.set('00000000-0000-4000-8000-000000000001', { kind: 'group', public_id: 4242, name: '官网', members: ['owner-1', 'agent-7'] })
    const turn = await land('00000000-0000-4000-8000-000000000001')
    expect(awaited).toEqual(['agent-7'])
    expect(writes).toHaveLength(1)
    const write = writes[0]!
    expect(write).toMatchObject({ p_message_id: '00000000-0000-4000-8000-000000000004', p_chat_id: '00000000-0000-4000-8000-000000000001', p_sender_user_id: 'owner-1', p_to_user_ids: [], p_content_type: 'card' })
    expect(parseComposerCard(write.p_content as string)).toEqual({
      v: 1, type: 'task', text: '登录页闪一下，看看为什么', agentUserId: 'agent-7', agentName: 'Claude 7',
      // Who took it, as everyone who sees the card draws it (80e: a colleague could not look the agent up yet).
      agentType: 'claude-code', agentAvatar: LOOK,
      sessionId: 'session-1', projectId: 'project-1', deviceId: 'device-1', machineLabel: 'Mac Studio',
    })
    const rendered = renderFirstTurn('登录页闪一下，看看为什么', turn.render)
    expect(rendered.origin).toBe('communication')
    expect(turn.chatId).toBe('00000000-0000-4000-8000-000000000001')
    expect(rendered.text).toContain(CARD)
    expect(rendered.text).toContain('登录页闪一下，看看为什么')
    // The card names nobody, so the envelope itself says it is the agent's task and where the answer goes.
    expect(rendered.text).toContain(`<message_context><![CDATA[${CARD_DISPATCH}\n在本群回复并引用这张卡（reply_to_message_id = ${CARD}）。]]></message_context>`)
    expect(rendered.text).not.toContain(AGENT_CARD_NOT_MEMBER_HINT)
    // The rules are not carried by this turn: no rules read, none carried.
    expect(rendered.text).not.toContain('<group_rules')
    expect(rendered.text).not.toContain('rules="')
    expect(factReads).toEqual([])
    // A group (project group or not) keeps the agent's seat as it is and opens no topic.
    expect(rpcs).toEqual([])
  })

  it.each([
    ['/home/junjie/code/proj', 'proj'],
    ['C:\\Users\\junjie\\我的 项目\\', '我的 项目'],
    ['/', '/'],
  ])('tells the agent the folder picked beside the words, by name only: %s', async (cwd, name) => {
    const chatId = '00000000-0000-4000-8000-000000000001'
    chats.set(chatId, { kind: 'group', public_id: 258264, name: '文件组', members: ['owner-1', 'agent-7'] })
    const words = '读这个文件夹里的 s3.csv，在末尾加一行「合计」和总销售额并保存。然后把合计数用一句话发到这个群里，并把改好的文件也发到群里。'
    const { text } = renderFirstTurn(words, (await land(chatId, words, { projectId: 'project-1', cwd })).render)
    expect(text).toContain(`<message_context><![CDATA[这是一张Agent 卡：发卡的人在这个群里新建了你，本机文件夹选的是 ${name}，就是你现在的工作目录（不是群文件夹），卡上的话就是交给你的第一件活。它等同于 @ 你，必须回应；做不了也要回一句说明。
在本群回复并引用这张卡（reply_to_message_id = ${CARD}）。]]></message_context>`)
    expect(text).not.toContain('junjie')
  })

  it('says nothing of a folder when none was picked (the app-owned task workspace)', async () => {
    const chatId = '00000000-0000-4000-8000-000000000001'
    chats.set(chatId, { kind: 'group', public_id: 258264, name: '文件组', members: ['owner-1', 'agent-7'] })
    const { text } = renderFirstTurn('看看', (await land(chatId, '看看', { projectId: IMPLICIT_SESSION_HOME_PROJECT_ID, cwd: '/home/junjie/gugu/tasks' })).render)
    expect(text).toContain('在这个群里新建了你，卡上的话就是交给你的第一件活。')
    expect(text).not.toContain('文件夹')
  })

  it('a group with rules: the first turn carries none of them; the inbox notice does', async () => {
    chats.set('00000000-0000-4000-8000-000000000006', { kind: 'group', public_id: 9, name: '有规矩的群', members: ['owner-1', 'agent-7'], rules: '只在被 @ 时发言。' })
    const rendered = renderFirstTurn('登录页闪一下，看看为什么', (await land('00000000-0000-4000-8000-000000000006')).render)
    expect(rendered.text).toContain(CARD_DISPATCH)
    expect(rendered.text).not.toContain('只在被 @ 时发言')
    expect(factReads).toEqual([])
  })

  it('an agent not in the group yet (approval pending) is told to answer in its own session', async () => {
    chats.set('00000000-0000-4000-8000-000000000002', { kind: 'group', public_id: 7, name: '别人的群', members: ['owner-1'] })
    pendingRequests.add('00000000-0000-4000-8000-000000000002')
    const turn = await land('00000000-0000-4000-8000-000000000002')
    expect(writes).toHaveLength(1)
    const rendered = renderFirstTurn('登录页闪一下，看看为什么', turn.render)
    expect(rendered.origin).toBe('communication')
    expect(rendered.text).toContain(`<message_context><![CDATA[${CARD_DISPATCH}\n${AGENT_CARD_NOT_MEMBER_HINT}你的入群申请正在等待群管理员同意。]]></message_context>`)
    // It cannot post there and cannot see the room yet: no reply instruction.
    expect(rendered.text).not.toContain('reply_to_message_id =')
    expect(factReads).toEqual([])
  })

  it('a full group without a pending request never claims that approval will let the agent in', async () => {
    chats.set('00000000-0000-4000-8000-000000000005', { kind: 'group', public_id: 8, name: 'Full group', members: ['owner-1'] })
    const turn = await land('00000000-0000-4000-8000-000000000005')
    const rendered = renderFirstTurn('登录页闪一下，看看为什么', turn.render)
    expect(rendered.origin).toBe('communication')
    expect(rendered.text).toContain(AGENT_CARD_NOT_MEMBER_HINT)
    expect(rendered.text).not.toContain('等待群管理员同意')
    expect(rendered.text).not.toContain('要等群主同意')
  })

  it('in a direct chat with a person the card stays there and the agent gets the plain words', async () => {
    chats.set('00000000-0000-4000-8000-000000000003', { kind: 'dm', public_id: null, name: null, members: ['owner-1', 'friend-1'] })
    const turn = await land('00000000-0000-4000-8000-000000000003')
    expect(writes).toHaveLength(1)
    expect(turn).toEqual({ chatId: '00000000-0000-4000-8000-000000000003', render: { kind: 'plain' } })
    expect(renderFirstTurn('登录页闪一下，看看为什么', turn.render)).toEqual({ text: '登录页闪一下，看看为什么', origin: 'manual' })
  })

  it('fails loud when the chat is not visible to the owner, before writing anything', async () => {
    await expect(land('missing')).rejects.toThrow(/not visible/)
    expect(writes).toHaveLength(0)
  })

  it('publishes the words with their linked files as the card shows them', async () => {
    const chatId = '00000000-0000-4000-8000-000000000003'
    chats.set(chatId, { kind: 'dm', public_id: null, name: null, members: ['owner-1', 'friend-1'] })
    const files = [{ itemId: '83f78a54-dd2e-464e-a3f2-63830653f64c', name: 'preview.png' }, { itemId: 'b1f6e0c2-5a3e-4a1d-9c0e-2f4b7c9d8e11', name: 'notes.txt' }]
    await land(chatId, withFileLinkLines('Read the attached files', files))
    expect(readFileLinkLines(parseComposerCard(writes[0]?.p_content as string)!.text)).toEqual({ text: 'Read the attached files', files, lines: files })
  })

  it('a later start of the same first turn writes no second card, whatever has changed since', async () => {
    const chatId = '00000000-0000-4000-8000-000000000001'
    chats.set(chatId, { kind: 'group', public_id: 4242, name: '官网', members: ['owner-1', 'agent-7'] })
    const first = await land(chatId)
    roster[0]!.name = 'Login flicker'
    const again = await land(chatId, '改过的排队文字')
    expect(writes).toHaveLength(1)
    expect(again).toEqual(first)
  })

  it('does not write a card it could not look for', async () => {
    const chatId = '00000000-0000-4000-8000-000000000001'
    chats.set(chatId, { kind: 'group', public_id: 4242, name: '官网', members: ['owner-1', 'agent-7'] })
    readFailure = { message: 'read failed' }
    await expect(land(chatId)).rejects.toThrow('First turn of session-1: read message 00000000-0000-4000-8000-000000000004: read failed')
    expect(writes).toHaveLength(0)
  })

  it('surfaces a rejected card write', async () => {
    const chatId = '00000000-0000-4000-8000-000000000006'
    chats.set(chatId, { kind: 'group', public_id: 9, name: 'Rules', members: ['owner-1', 'agent-7'], rules: 'Stay on topic.' })
    writeFailure = { message: 'write rejected' }
    await expect(land(chatId)).rejects.toThrow('Agent card for session-1: write failed: write rejected')
    expect(writes).toHaveLength(1)
  })
})
