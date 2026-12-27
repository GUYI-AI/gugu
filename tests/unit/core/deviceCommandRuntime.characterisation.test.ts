import { describe, expect, test, vi } from 'vitest'
import {
  agentInboxDepsFromBridge,
  handleAgentCreateDeviceCommand,
  handleAgentDeliverDeviceCommand,
  type AgentRuntimeBridge,
} from '@gugu/core/local/agent/deviceCommandRuntime'
import {
  createTestLocalAgent,
  isolatedGuguEnv,
  TEST_AGENT_USER_ID,
  testAgentCreatePayload,
  testAgentDeliverPayload,
} from '../../support/deviceRuntimeHarness'

const OWNER = 'f481d172-6b15-4b6f-8da3-62d4fe9e3d8b'
const DEVICE = 'fixture-device'
const CHAT = '6aeee9d5-7030-4c83-9dc1-ce0f7c879a14'
const FIRST_MESSAGE = '2600f960-1c77-4f70-9729-34c6897cb312'

function runtimeBridge(): AgentRuntimeBridge {
  return { create: vi.fn(), stop: vi.fn() }
}

function creationFixture() {
  const events: string[] = []
  const startAgentSession = vi.fn<NonNullable<AgentRuntimeBridge['startAgentSession']>>()
    .mockImplementation(async () => {
      events.push('provision')
      return {
        guguAgentUserId: TEST_AGENT_USER_ID,
        chatId: 'fixture-chat',
        created: true,
        sessionId: 'fixture-session',
        projectId: 'fixture-project',
      }
    })
  const reportRuntimeState = vi.fn(async () => { events.push('report') })
  const options: NonNullable<Parameters<typeof handleAgentCreateDeviceCommand>[1]> = {
    ownerUserId: OWNER,
    deviceId: DEVICE,
    runtimeBridge: { ...runtimeBridge(), startAgentSession },
    onAgentCreateStage: (stage) => events.push(stage),
    reportRuntimeState,
  }
  return { events, startAgentSession, reportRuntimeState, options }
}

describe('device command runtime', () => {
  test('installs before creating a session and queues the first task without storing a first message', async () => {
    const { events, options, startAgentSession, reportRuntimeState } = creationFixture()
    const ensureAgentInstalled = vi.fn(async () => { events.push('install') })
    const payload = testAgentCreatePayload({
      first_task: 'Write a fixture summary',
      model: 'fixture-model',
      child_harness: 'codex',
    })

    await expect(handleAgentCreateDeviceCommand(payload, {
      ...options,
      runtimeBridge: { ...runtimeBridge(), startAgentSession, ensureAgentInstalled },
    })).resolves.toEqual({
      gugu_user_id: TEST_AGENT_USER_ID,
      chat_id: 'fixture-chat',
      agent_type: 'codex',
      project_path: payload.project_path,
      created: true,
    })

    const provisioned = startAgentSession.mock.calls[0]?.[0]
    expect(provisioned).toMatchObject({
      ownerUserId: OWNER,
      deviceId: DEVICE,
      initialText: undefined,
      initialMessageId: undefined,
      initialPrompt: expect.stringContaining('Write a fixture summary'),
      model: 'fixture-model',
      childHarness: 'codex',
    })
    expect(ensureAgentInstalled).toHaveBeenCalledWith('codex', provisioned?.signal)
    expect(reportRuntimeState).toHaveBeenCalledWith(expect.objectContaining({
      agentUserId: TEST_AGENT_USER_ID,
      activityStatus: 'idle',
      runtimeKind: 'gugu',
    }))
    expect(events).toEqual([
      'received', 'installing-agent', 'install', 'starting-session',
      'provision', 'session-started', 'report', 'runtime-state-reported',
    ])
  })

  test('rejects competing startup inputs after entering startup and reports idle', async () => {
    const { events, options, startAgentSession } = creationFixture()
    await expect(handleAgentCreateDeviceCommand(testAgentCreatePayload({
      first_task: 'fixture task',
      initial_prompt: 'fixture message',
      initial_message_id: FIRST_MESSAGE,
    }), options)).rejects.toThrow('agent.create first_task and initial_prompt are mutually exclusive: one agent.create carries one startup input')

    expect(startAgentSession).not.toHaveBeenCalled()
    expect(events).toEqual(['received', 'starting-session', 'failed', 'report'])
  })

  test('awaits first-message sender lookup before provisioning and preserves its identifiers', async () => {
    const { events, options, startAgentSession } = creationFixture()
    const resolveGuguIds = vi.fn(async () => {
      events.push('sender lookup')
      return new Map([[OWNER, { displayName: 'Fixture owner', guguNumber: 23 }]])
    })
    await handleAgentCreateDeviceCommand(testAgentCreatePayload({
      greeting_chat_id: CHAT,
      initial_prompt: 'fixture first message',
      initial_message_id: FIRST_MESSAGE,
      initial_chat_public_id: '101',
      initial_chat_kind: 'dm',
    }), { ...options, accessToken: 'fixture-token', resolveGuguIds })

    expect(resolveGuguIds).toHaveBeenCalledWith([OWNER], 'fixture-token')
    expect(startAgentSession).toHaveBeenCalledWith(expect.objectContaining({
      initialText: 'fixture first message',
      initialPrompt: expect.stringContaining('Fixture owner'),
      initialMessageId: FIRST_MESSAGE,
      initialChatPublicId: 101,
      initialChatKind: 'dm',
    }))
    expect(events).toEqual([
      'received', 'starting-session', 'sender lookup', 'provision',
      'session-started', 'report', 'runtime-state-reported',
    ])
  })

  test('forwards an already aborted parent signal to provisioning', async () => {
    const { events, options, startAgentSession } = creationFixture()
    const controller = new AbortController()
    const reason = new Error('fixture parent stopped')
    controller.abort(reason)
    startAgentSession.mockImplementationOnce(async ({ signal }) => {
      signal.throwIfAborted()
      throw new Error('expected the parent abort')
    })

    await expect(handleAgentCreateDeviceCommand(testAgentCreatePayload(), {
      ...options, signal: controller.signal,
    })).rejects.toBe(reason)
    expect(events).toEqual(['received', 'starting-session', 'failed', 'report'])
  })

  test('skips an archived agent before an App check or an inbox pull', async () => {
    const env = await isolatedGuguEnv('gugu-device-command-archive-')
    await createTestLocalAgent(env)
    const injectAgentInbox = vi.fn()
    const pullInbox = vi.fn()
    const sessionArchival = vi.fn(async () => ({
      sessionId: 'fixture-session',
      archivedAt: '2026-01-01T00:00:00.000Z',
      revision: 1,
      intervals: [],
    }))
    await expect(handleAgentDeliverDeviceCommand(testAgentDeliverPayload({ source: 'fixture-app' }), {
      ownerUserId: OWNER,
      accessToken: 'fixture-token',
      runtimeBridge: { ...runtimeBridge(), injectAgentInbox, sessionArchival },
      pullInbox,
    }, env)).resolves.toEqual({ delivered: false, held: false, skipped: true, reason: 'agent_archived' })

    expect(sessionArchival).toHaveBeenCalledWith(TEST_AGENT_USER_ID)
    expect(pullInbox).not.toHaveBeenCalled()
    expect(injectAgentInbox).not.toHaveBeenCalled()
  })

  // The reason is what the server records the wait from (chat.message_agent_waits); the chat gets no row.
  test('fails a delivery for an agent nobody here holds as undelivered and writes nothing into the chat', async () => {
    const env = await isolatedGuguEnv('gugu-device-command-unheld-')
    const postDisclosure = vi.fn(async () => {})
    await expect(handleAgentDeliverDeviceCommand(testAgentDeliverPayload(), {
      ownerUserId: OWNER,
      accessToken: 'fixture-token',
      runtimeBridge: { ...runtimeBridge(), injectAgentInbox: vi.fn() },
      readerDeps: { postDisclosure },
    }, env)).rejects.toMatchObject({ reason: 'undelivered' })

    expect(postDisclosure).not.toHaveBeenCalled()
  })

  test('forwards bridge inbox operations and applies injected overrides last', async () => {
    const wakeAgentSession = vi.fn()
    const markDeliveredRead = vi.fn()
    const markRead = vi.fn()
    const deps = agentInboxDepsFromBridge({
      accessToken: 'fixture-token',
      ownerUserId: OWNER,
      runtimeBridge: {
        ...runtimeBridge(),
        injectAgentInbox: vi.fn(),
        wakeAgentSession,
      },
      markDeliveredRead,
      overrides: { markRead },
    })

    expect(deps.wake?.(TEST_AGENT_USER_ID)).toBeUndefined()
    expect(wakeAgentSession).toHaveBeenCalledWith(TEST_AGENT_USER_ID)
    expect(deps.markRead).toBe(markRead)
    expect(markDeliveredRead).not.toHaveBeenCalled()
  })
})
