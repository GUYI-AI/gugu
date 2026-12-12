import { beforeEach, describe, expect, it, vi } from 'vitest'
import { listAgents } from '@gugu/core'
import { createTestLocalAgent, isolatedGuguEnv } from '../../../support/deviceRuntimeHarness'
import { openOwnerDirectChatForAgent } from '../../../../apps/desktop/electron/sessionpage/emdash-agent-provisioning'

// The private chat is opened (open_dm) and an Agent born outside a chat gets its folder mounted there
// (identity.mount_group_folder) before the chat is remembered on the roster (owner 12-04).
const cloud = vi.hoisted(() => ({ chat: vi.fn(), identity: vi.fn() }))
vi.mock('../../../../apps/desktop/electron/supabase', () => ({
  makeChatClient: () => ({ rpc: cloud.chat }),
  makeIdentityClient: () => ({ rpc: cloud.identity }),
}))

const AGENT = 'agent-1'
const DM = 'dm-chat-1'
const remembered = async (env: NodeJS.ProcessEnv) =>
  (await listAgents(env, { includeGuests: true })).find((agent) => agent.gugu_user_id === AGENT)?.cache?.sessionpage_direct_chat_id ?? null

beforeEach(() => {
  cloud.chat.mockReset().mockImplementation(async (fn: string) => fn === 'open_dm' ? { data: DM, error: null } : { data: null, error: { message: `unexpected ${fn}` } })
  cloud.identity.mockReset().mockResolvedValue({ data: true, error: null })
})

describe('an Agent born outside a chat has its folder on its private chat', () => {
  it('mounts the folder on the private chat, then remembers the chat', async () => {
    const env = await isolatedGuguEnv('gugu-private-folder-')
    await createTestLocalAgent(env, { gugu_user_id: AGENT })
    await expect(openOwnerDirectChatForAgent(AGENT, 'token', env, { deviceId: 'device-1', path: '/work/notes' })).resolves.toBe(DM)
    expect(cloud.identity).toHaveBeenCalledExactlyOnceWith('mount_group_folder', { p_device_id: 'device-1', p_chat_id: DM, p_path: '/work/notes' })
    expect(await remembered(env)).toBe(DM)
  })

  it('a failed mount fails the call and remembers nothing, so the next ask mounts again', async () => {
    const env = await isolatedGuguEnv('gugu-private-folder-fail-')
    await createTestLocalAgent(env, { gugu_user_id: AGENT })
    cloud.identity.mockResolvedValueOnce({ data: null, error: { message: 'Group membership required' } })
    await expect(openOwnerDirectChatForAgent(AGENT, 'token', env, { deviceId: 'device-1', path: '/work/notes' })).rejects.toThrow('mount_group_folder: Group membership required')
    expect(await remembered(env)).toBeNull()
    await expect(openOwnerDirectChatForAgent(AGENT, 'token', env, { deviceId: 'device-1', path: '/work/notes' })).resolves.toBe(DM)
    expect(cloud.identity).toHaveBeenCalledTimes(2)
    expect(await remembered(env)).toBe(DM)
  })

  it('one living in a chat (no folder given) opens its private chat and mounts nothing', async () => {
    const env = await isolatedGuguEnv('gugu-private-folder-none-')
    await createTestLocalAgent(env, { gugu_user_id: AGENT })
    await expect(openOwnerDirectChatForAgent(AGENT, 'token', env, null)).resolves.toBe(DM)
    expect(cloud.identity).not.toHaveBeenCalled()
  })
})
