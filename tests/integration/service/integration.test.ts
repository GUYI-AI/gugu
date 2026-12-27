/**
 * Service-Layer Integration Tests
 *
 * Runs against the real Supabase project using pre-seeded test users supplied
 * through ALICE_EMAIL / ALICE_PASSWORD. Each run re-logs in and exercises every
 * service layer end-to-end.
 *
 * All supabase clients share the jsdom localStorage, so the session
 * stored by authService.login propagates to service-specific Supabase clients.
 */

import { describe, it, expect, beforeAll, afterAll } from 'vitest'
import { authService, hydrateIdentityAuthUser } from '../../../apps/desktop/src/lib/auth'
import { chatDb, identityDb, supabase } from '../../../apps/desktop/src/lib/supabase'
import { publishRendererSession } from '../../../apps/desktop/src/lib/sessionPublication'
import { chatService } from '../../../apps/desktop/src/lib/chat'
import { readMyList, readRosters, type Roster } from '../../../apps/desktop/src/lib/sync/listAnswers'
import { rosterSnapshot } from '../../../apps/desktop/src/lib/rosterSnapshot'
import { contactsService } from '../../../apps/desktop/src/lib/contacts'
import { DEFAULT_AGENT_TYPE } from '@gugu/core/agentTypes'
import type { ChatKind } from '@gugu/core/shared/types/chat'
import { activateDbEnv } from '../../../scripts/build/build-env-preflight.mts'

const CHAT_KINDS: ChatKind[] = ['dm', 'group']

async function rosterOf(chatId: string): Promise<Roster> {
  const { data, error } = await chatDb.rpc('list_rosters', { p_chat_ids: [chatId] })
  if (error) throw error
  const room = readRosters(data).rooms.find((answered) => answered.chat_id === chatId)
  if (!room) throw new Error(`list_rosters did not answer ${chatId}`)
  return room
}

// The group flows need agents of the signed-in user, made straight through the database RPC.
async function createOwnedAgent(displayName: string, deviceId: string): Promise<{ id: string }> {
  const { data, error } = await identityDb.rpc('create_owned_agent', {
    p_display_name: displayName,
    p_avatar: null,
    p_agent_type: DEFAULT_AGENT_TYPE,
    p_device_id: deviceId,
    p_local_path: null,
    p_prompt_path: null,
    p_inherit_memory: true,
  })
  if (error) throw new Error(error.message)
  const row = (data as { id: string }[] | null)?.[0]
  if (!row) throw new Error('Agent was not created')
  return { id: row.id }
}

// @@@1170-P3a 产品登录改 OTP-only(authService.login 已删),但测试账号(admin:create-account 建)仍带
// 密码,test setup 直接走 supabase.auth.signInWithPassword API(测试基建,非产品面)登入 ALICE/BOB。
async function loginWithPassword(email: string, password: string): Promise<{ success: boolean; userId?: string; error?: string }> {
  const { data, error } = await supabase.auth.signInWithPassword({ email, password })
  if (error) return { success: false, error: error.message }
  publishRendererSession('SIGNED_IN', data.session)
  return { success: true, userId: data.user?.id }
}

async function currentIdentityUser() {
  const { data, error } = await supabase.auth.getUser()
  if (error) throw error
  if (!data.user) return null
  return hydrateIdentityAuthUser(data.user, AbortSignal.timeout(15_000))
}

// ── Test fixtures ──────────────────────────────────────────────────────────
const TS = Date.now()

activateDbEnv()

function requiredIntegrationEnv(name: string): string {
  const value = process.env[name]?.trim()
  if (!value) throw new Error(`${name} is required for service-layer integration tests`)
  return value
}

const ALICE_EMAIL = requiredIntegrationEnv('ALICE_EMAIL')
const ALICE_PASSWORD = requiredIntegrationEnv('ALICE_PASSWORD')
const ALICE_NICKNAME = requiredIntegrationEnv('ALICE_NICKNAME')

let aliceId = ''

// ── Lifecycle ──────────────────────────────────────────────────────────────

beforeAll(async () => {
  const login = await loginWithPassword(ALICE_EMAIL, ALICE_PASSWORD)
  if (!login.success || !login.userId) {
    throw new Error(
      `beforeAll: failed to login as "${ALICE_EMAIL}" — ${login.error ?? 'unknown error'}`,
    )
  }
  aliceId = login.userId
})

afterAll(async () => {
  try {
    await authService.updateNickname(aliceId, ALICE_NICKNAME)
  } finally {
    await supabase.auth.signOut()
    publishRendererSession('SIGNED_OUT', null)
  }
})

// ── Auth Service ───────────────────────────────────────────────────────────

describe('Auth Service', () => {
  it('login sets aliceId correctly', () => {
    expect(aliceId, 'aliceId should be set after login in beforeAll').toBeTruthy()
    expect(typeof aliceId, 'aliceId should be a string').toBe('string')
  })

  it('getUser returns current user with required fields', async () => {
    const user = await currentIdentityUser()
    expect(user, 'getUser returned null — no active session').not.toBeNull()
    expect(user!.id, 'user.id is empty').toBeTruthy()
    expect(user!.email, 'user.email is empty').toBeTruthy()
    expect(user!.nickname, 'user.nickname is empty').toBeTruthy()
    expect(user!.id, 'user.id does not match login userId').toBe(aliceId)
    expect(user!.email.toLowerCase(), 'user.email mismatch').toBe(ALICE_EMAIL)
  })

  it('updateNickname updates metadata on the auth user', async () => {
    const newNick = `Alice-${TS}`
    const res = await authService.updateNickname(aliceId, newNick)
    expect(res.success, `updateNickname failed: ${res.error}`).toBe(true)

    const user = await currentIdentityUser()
    expect(user!.nickname, 'nickname was not updated').toBe(newNick)
  })

  it('login with wrong password returns failure with error message', async () => {
    const res = await loginWithPassword(ALICE_EMAIL, 'WrongPassword999!')
    expect(res.success, 'login should have failed for wrong password').toBe(false)
    expect(res.error, 'error message is missing on failed login').toBeTruthy()
  })

  it('logout returns success and re-login works', async () => {
    const { error } = await supabase.auth.signOut()
    expect(error, 'logout returned failure').toBeNull()
    publishRendererSession('SIGNED_OUT', null)

    // Re-login for subsequent test groups
    const reLogin = await loginWithPassword(ALICE_EMAIL, ALICE_PASSWORD)
    expect(reLogin.success, `re-login after logout failed: ${reLogin.error}`).toBe(true)
    expect(reLogin.userId, 're-login userId mismatch').toBe(aliceId)
  })
})

// ── Chat Service ───────────────────────────────────────────────────────────

describe('Chat Service', () => {
  // 会话列表的整读(@@@whole-answers):对真库拉一次,逐行过线上格式的校验。
  it('the whole chat list reads to an array (may be empty for new user)', async () => {
    const { data, error } = await chatDb.rpc('my_list', { p_chat_ids: null })
    expect(error, 'my_list failed').toBeNull()
    const { rows } = readMyList(data)
    expect(Array.isArray(rows), 'my_list should answer an array of rows').toBe(true)
    for (const chat of rows) {
      expect(chat.id, 'chat.id is missing').toBeTruthy()
      expect(CHAT_KINDS, `unexpected chat.kind: ${chat.chat.kind}`).toContain(chat.chat.kind)
      expect(typeof chat.calls, 'chat.calls should be a number').toBe('number')
    }
  })

  it('manages an owned agent through the group collaboration flow', async () => {
    const agentName = `E2E Agent ${TS}`
    const peerAgentName = `E2E Peer Agent ${TS}`
    const reserveAgentName = `E2E Reserve Agent ${TS}`
    const groupName = `E2E Agent Group ${TS}`
    const devices = await chatService.listDevices()
    if (devices.length === 0) {
      console.warn('Skipping owned-agent test: no gugu_devices for current user')
      return
    }
    const deviceId = devices[0].device_id
    const agent = await createOwnedAgent(agentName, deviceId)
    const peerAgent = await createOwnedAgent(peerAgentName, deviceId)
    const reserveAgent = await createOwnedAgent(reserveAgentName, deviceId)
    expect(agent.id, 'created agent id is missing').toBeTruthy()
    expect(peerAgent.id, 'created peer agent id is missing').toBeTruthy()
    expect(reserveAgent.id, 'created reserve agent id is missing').toBeTruthy()

    const { chat_id: chatId } = await chatService.createGroupChat(groupName, aliceId, [
      agent.id,
      peerAgent.id,
      reserveAgent.id,
    ])
    expect(chatId, 'created group chat id is missing').toBeTruthy()

    let snapshot = rosterSnapshot((await rosterOf(chatId)).seats)
    let joined = snapshot.agents.find((item) => item.id === agent.id)
    expect(joined, 'agent was not visible in group collab snapshot after group creation').toBeTruthy()
    expect(joined!.role, 'agent should join as member').toBe('member')

    await chatService.setGroupMemberRole(chatId, agent.id, 'admin')
    snapshot = rosterSnapshot((await rosterOf(chatId)).seats)
    joined = snapshot.agents.find((item) => item.id === agent.id)
    expect(joined?.role, 'agent role should update to admin').toBe('admin')

    const messageId = crypto.randomUUID()
    await chatService.sendMessage(chatId, aliceId, `ping ${agentName}`, messageId, 'text', { toUserIds: [agent.id] })
    const messages = await chatService.getMessages(chatId, aliceId, 'other')
    const directed = messages.find((message) => message.id === messageId)
    expect(directed?.to_user_ids, 'directed message should target the agent user id').toEqual([agent.id])

    await chatService.removeGroupMember(chatId, agent.id)
    snapshot = rosterSnapshot((await rosterOf(chatId)).seats)
    expect(snapshot.agents.some((item) => item.id === agent.id), 'agent should be removed from group').toBe(false)

    await chatService.archiveChat(chatId)
  })

  it('creates a group with one invited agent member through the service path', async () => {
    const agentName = `E2E Single Member Agent ${TS}`
    const groupName = `E2E Single Member Group ${TS}`
    const devices = await chatService.listDevices()
    if (devices.length === 0) {
      console.warn('Skipping one-member group test: no gugu_devices for current user')
      return
    }

    const agent = await createOwnedAgent(agentName, devices[0].device_id)
    const { chat_id: chatId } = await chatService.createGroupChat(groupName, aliceId, [agent.id])

    const snapshot = rosterSnapshot((await rosterOf(chatId)).seats)
    expect(snapshot.agents.some((item) => item.id === agent.id), 'agent should join one-invited-member group').toBe(true)

    await chatService.archiveChat(chatId)
  })
})

// ── Contacts Service ───────────────────────────────────────────────────────

describe('Contacts Service', () => {
  it('getFriendIds returns an array (may be empty for new user)', async () => {
    const friends = await contactsService.getFriendIds(aliceId)
    expect(Array.isArray(friends), 'getFriendIds should return an array').toBe(true)
  })

  it('searchUsers with a query returns an array', async () => {
    const results = await contactsService.searchUsers('alice')
    expect(Array.isArray(results), 'searchUsers should return an array').toBe(true)
    // Results should NOT contain the current user
    const selfInResults = results.some((u) => u.id === aliceId)
    expect(selfInResults, 'searchUsers should exclude the current user').toBe(false)
  })

  it('searchUsers with empty string returns empty array', async () => {
    const results = await contactsService.searchUsers('')
    expect(results, 'empty query should return []').toEqual([])
  })
})
