import { describe, expect, it } from 'vitest'

// session_spawn's chat_id is read the way message tools read it (resolveChatIdInput): a public_id reaches the spawn (and
// so the birth-chat admission, session-birth-identity.ts) as the chat's UUID, and one that names no chat fails at the tool. Before, the raw "229808" went to add_group_agent,
// which answered not_a_group, and the child ran outside its group. The chat must also be a group the owner is in
// (resolveOwnerGroupOf): a UUID of another group, or of no chat, used to spawn an agent that then joined nothing.

const { SESSION_TOOL_DEFS } = await import('../../../../apps/desktop/electron/mcp/gugu-session-tool')
const { registerSessionpageTools, withResolvedChatId } = await import('../../../../apps/desktop/electron/mcp/sessionpage-tool-registrar')
// @ts-expect-error — the injected MCP server is untyped .mjs; the runtime import works.
const { resolveOwnerGroupOf, RpcHttpError } = await import('../../../../apps/desktop/electron/mcp/gugu-im-server.mjs')

const GROUP = '33333333-3333-4333-8333-333333333333'
const OTHER_GROUP = '44444444-4444-4444-8444-444444444444'
const context = { agentId: '11111111-1111-4111-8111-111111111111', supabaseUrl: '', anonKey: '', getAccessToken: async () => 'token' }
const restGet = async (path: string) => { throw new Error(`unexpected read ${path}`) }
const restRpc = async (name: string, body: Record<string, unknown>) => {
  if (name === 'chat_facts') {
    if (body.p_chat_id === '229808') return [{ id: GROUP, kind: 'group', public_id: 229808 }]
    // The database refuses a number no chat has (GCR01), in the words a chat the caller is not in gets.
    throw new RpcHttpError(400, { detail: 'You cannot read this chat: it does not exist, or you are not a member of it. — chat_not_readable' })
  }
  if (name !== 'list_owner_groups_as') throw new Error(`unexpected rpc ${name}`)
  return [{ chat_id: GROUP, public_id: 229808, name: 'Team', member_count: 2, joined: true, agent_join_needs_approval: false }]
}

/** session_spawn as the host wires it: the chat_id boundary, then the spawn the child is created with (session-orchestration). */
async function spawn(args: Record<string, unknown>) {
  const dispatched: Array<Record<string, unknown>> = []
  const dispatch = withResolvedChatId(async (action) => {
    const spawned = action as Record<string, unknown>
    dispatched.push(spawned)
    return { session_id: 'f531076b-76ad-4186-b6b0-e5f0d8963dba' }
  }, {
    chat: async () => { throw new Error('a spawn resolves its chat as an owner group') },
    ownerGroup: (chatId) => resolveOwnerGroupOf(context, chatId, { restGet, restRpc }),
  })
  let run: ((args: unknown, extra: { signal: AbortSignal }) => Promise<unknown>) | undefined
  registerSessionpageTools({ registerTool: (_name: string, _options: unknown, handler: typeof run) => { run = handler } } as never,
    [SESSION_TOOL_DEFS.find((def) => def.name === 'session_spawn')!], dispatch, () => 'unavailable', (async (work: Promise<unknown>) => work) as never)
  return { result: run!(args, { signal: new AbortController().signal }), dispatched }
}

describe('session_spawn chat_id', () => {
  // A child lives in its tree's group (spawnTreeHome): omitted, the host decides it; "not_in_any_chat" is App-only.
  it('an omitted chat_id reaches the host as none', async () => {
    const { result, dispatched } = await spawn({ prompt: 'go' })
    await result
    expect(dispatched).toEqual([{ action: 'spawn', prompt: 'go' }])
  })

  it('"not_in_any_chat" fails at the tool, saying what to pass instead', async () => {
    const { result, dispatched } = await spawn({ prompt: 'go', chat_id: 'not_in_any_chat' })
    const answer = await result as { isError?: boolean; content: { text: string }[] }
    expect(answer.isError).toBe(true)
    expect(answer.content[0]!.text).toContain('Omit chat_id for that group, or pass parent_session_id: null with a group\'s chat_id')
    expect(dispatched).toEqual([])
  })

  it('a public_id reaches the spawn as the chat\'s UUID', async () => {
    const { result, dispatched } = await spawn({ prompt: 'go', chat_id: '229808' })
    await result
    expect(dispatched).toEqual([expect.objectContaining({ chat_id: GROUP })])
  })

  // The live run: an agent told to pass the number "as a string" sent it with its quotes; that went to the join unchanged.
  it.each([['"229808"', 'a quoted public_id'], ['chat-229808', 'an opaque value']])('%s (%s) fails at the tool instead of reaching the join', async (chatId) => {
    const { result, dispatched } = await spawn({ prompt: 'go', chat_id: chatId })
    const answer = await result as { isError?: boolean; content: { text: string }[] }
    expect(answer.isError).toBe(true)
    expect(answer.content[0]!.text).toContain(`chat_id ${chatId} names no conversation`)
    expect(dispatched).toEqual([])
  })

  it('a public_id that names no chat fails at the tool: nothing is spawned or joined', async () => {
    const { result, dispatched } = await spawn({ prompt: 'go', chat_id: '999999' })
    const answer = await result as { isError?: boolean; content: { text: string }[] }
    expect(answer.isError).toBe(true)
    expect(answer.content[0]!.text).toContain('You cannot read this chat: it does not exist, or you are not a member of it.')
    expect(dispatched).toEqual([])
  })

  it.each([[OTHER_GROUP, 'a group the owner is not in'], ['55555555-5555-4555-8555-555555555555', 'no chat at all']])('%s (%s) fails at the tool before any agent is created', async (chatId) => {
    const { result, dispatched } = await spawn({ prompt: 'go', chat_id: chatId })
    const answer = await result as { isError?: boolean; content: { text: string }[] }
    expect(answer.isError).toBe(true)
    expect(answer.content[0]!.text).toContain(`chat_id ${chatId} is not a group your owner is in`)
    expect(dispatched).toEqual([])
  })
})
