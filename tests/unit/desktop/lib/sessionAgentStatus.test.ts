import { describe, expect, it, vi } from 'vitest'
import type { AgentStatusView } from '@gugu/core/shared/agentStatus'
import { presentAgentStatus, type AgentReachability } from '@gugu/core/shared/agentStatusPresentation'

// The agent's shared presence: reachability × reading, no unread axis (the chat side does not bold).
const presence = vi.hoisted(() => ({ reading: null as AgentStatusView | null, reachability: 'online' as AgentReachability | undefined }))
vi.mock('@/lib/agentPresenceMobx', () => ({
  observedAgentPresence: () => ({ reading: presence.reading, presentation: presentAgentStatus({ reading: presence.reading, reachability: presence.reachability }) }),
}))

const { sessionStatusLook: sessionStatusLook } = await import('@/lib/agents/sessionAgentStatus')
const row = (unseen: boolean) => sessionStatusLook({ agentUserId: 'agent-1', reading: null, unseen, hostOnline: true })

/** NOTIFY-N15: a task row of an identified agent is bold when its turn is done and the task is unseen. */
describe('sessionStatusLook for an agent row', () => {
  it('done and unseen: the presence reading, emphasised', () => {
    presence.reading = { status: 'idle', detail: 'done' }
    expect(row(true)).toMatchObject({ tone: 'done', emphasis: true })
  })
  it('done and seen: the presence word, not emphasised', () => {
    presence.reading = { status: 'idle', detail: 'done' }
    expect(row(false)).toMatchObject({ tone: 'online', emphasis: false })
  })
  it('stopped (idle, not done) stays plain even when unseen; reachability is kept', () => {
    presence.reading = { status: 'idle', detail: 'plain' }
    expect(row(true)).toMatchObject({ tone: 'online', emphasis: false })
    presence.reachability = undefined
    expect(row(true)).toMatchObject({ tone: 'idle', emphasis: false })
    presence.reachability = 'online'
  })
  it('unread never overrides what presence says first', () => {
    presence.reading = { status: 'idle', detail: 'done' }
    presence.reachability = 'offline'
    expect(row(true)).toMatchObject({ tone: 'offline', emphasis: false })
    presence.reachability = 'online'
    presence.reading = { status: 'working', detail: 'running' }
    expect(row(true)).toMatchObject({ tone: 'running', emphasis: false })
  })
})
