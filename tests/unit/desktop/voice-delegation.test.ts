import { createRequestActivity } from '@gugu/session-core/acp'
import { SessionCell } from '@gugu/session-runtime/acp-agents'
import { noopLogger } from '@gugu/session-shared/logger'
import { expect, it, vi } from 'vitest'
import { FakeAcpAgent } from '../../../packages/session-runtime/src/acp-agents/acp-test-support'
import { RealtimeTask } from '../../../apps/desktop/src/session/renderer/features/sessions/voice-call/realtime-task'

it('uses the live SessionCell turn for both permission lookup and voice cancellation', async () => {
  const agent = new FakeAcpAgent()
  const pending = Promise.withResolvers<{ stopReason: string }>()
  agent.prompt = vi.fn().mockImplementation(() => pending.promise)
  const boundary = createRequestActivity(agent, ({ event }) => cell.push(event))
  const cell = new SessionCell({
    sessionId: 'conv-1', projectId: 'project', providerId: 'claude', acpSessionId: 'session',
    agent: boundary.agent, logger: noopLogger, resolveAttachment: vi.fn(), mergeEnvelopes: texts => texts.join(''),
  })
  const push = cell.push.bind(cell)
  cell.push = (event, submitted) => { boundary.observe('session'); push(event, submitted) }
  cell.applySessionReady()
  const result = vi.fn()
  let running: ReturnType<typeof cell.prompt> | undefined
  const task = new RealtimeTask({
    voiceCallId: 'test',
    translate: key => key, result, onDelegated: vi.fn(),
    submit: async (text, clientMessageId) => { running = cell.prompt({ text, clientMessageId }) },
    needsPermission: id => id === cell.sessionState.activeTurnId,
    cancel: async (_, turnId) => {
      expect(turnId).toBe(cell.sessionState.activeTurnId)
      await cell.cancel(turnId)
      return { message: 'requested' }
    },
  })
  await task.call('start', 'delegate_task', { task: 'voice task' })
  await new Promise(resolve => setTimeout(resolve, 0))
  expect(agent.prompt).toHaveBeenCalledOnce()
  const active = cell.history().active!
  expect(active.items).toContainEqual(expect.objectContaining({
    role: 'user', text: 'voice task', _meta: expect.objectContaining({ guguVoiceDelegation: true }),
  }))
  expect(vi.mocked(agent.prompt).mock.calls[0][0].prompt).toContainEqual(
    expect.objectContaining({ text: expect.stringContaining('Voice delegation:') }))
  expect(active.id).toBe(`conv-1:${active.referenceId}`)
  task.observeTranscript([], active)
  await task.call('status', 'task_status', {})
  expect(result).toHaveBeenCalledWith('status', 'voice.call.task.approval')
  await task.call('stop', 'cancel_task', {})
  expect(agent.cancel).toHaveBeenCalledOnce()
  pending.resolve({ stopReason: 'cancelled' })
  await running
  expect(cell.sessionState.lastStopReason).toBe('cancelled')
})
