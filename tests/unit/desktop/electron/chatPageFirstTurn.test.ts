// The chat-page first turn lands as the owner's message to the agent, under the session's one first-turn id. Every later
// start of a turn not taken yet lands it again (@@@first-turn-lands-once).
import { beforeEach, describe, expect, it, vi } from 'vitest'

const writes: Array<Record<string, unknown>> = []
const marks: Array<Record<string, unknown>> = []

vi.mock('../../../../apps/desktop/electron/supabase', () => ({
  makeIdentityClient: () => ({ rpc: async (_name: string, args: Record<string, unknown>) => { marks.push(args); return { error: null } } }),
  makeChatClient: () => ({
    from: () => {
      let id = ''
      const query = {
        select: () => query,
        eq: (_column: string, value: string) => { id = value; return query },
        maybeSingle: async () => ({ data: writes.some((write) => write.p_message_id === id) ? { id } : null, error: null }),
      }
      return query
    },
    rpc: async (_name: string, args: Record<string, unknown>) => { writes.push(args); return { error: null } },
  }),
}))

const { createLandChatPageFirstTurn } = await import('../../../../apps/desktop/electron/sessionpage-pty-start')

const land = createLandChatPageFirstTurn({
  getSessionpageAuth: async () => ({ accessToken: 'token', refreshToken: 'refresh', userId: 'owner-1' }),
  localDeviceId: async () => 'device-1',
  privateFolderOf: async () => null,
  getLocalDeviceSelfSnapshot: async () => null,
  envelopeSenderIdentities: async () => new Map(),
})
const turn = (text: string) => land({
  sessionId: 'session-1', guguAgentUserId: 'agent-7', knownChatId: 'chat-1', messageId: 'message-1', text,
  projectId: 'project-1', cwd: '/work/project',
})

beforeEach(() => { writes.length = 0; marks.length = 0 })

describe('chat-page first turn', () => {
  it('writes the owner\'s message once, whatever the queued words say on a later start', async () => {
    await turn('看看')
    const again = await turn('改过的排队文字')
    expect(writes).toHaveLength(1)
    expect(writes[0]).toMatchObject({ p_message_id: 'message-1', p_chat_id: 'chat-1', p_content: '看看', p_to_user_ids: ['agent-7'] })
    expect(marks).toHaveLength(2)
    expect(again.chatId).toBe('chat-1')
  })
})
