import { createAgentRuntimeStatePublisher } from '../../../packages/core/src/cloud/deviceRuntimeSweep.ts'

export function recordPhoneToolStart(agent, name) {
  agent.lastActionAt = new Date().toISOString()
  agent.recentActions = [name, ...(agent.recentActions ?? [])].slice(0, 5)
}

export function createPhoneAgentReporter(write, label) {
  const publish = createAgentRuntimeStatePublisher()
  const report = (agent, { final = false } = {}) => publish(() => agent.removedIdentity || agent.ownershipError ? null : ({
    agentUserId: agent.agentUserId,
    activityStatus: agent.status === 'working' ? 'running' : 'idle', agentStatus: agent.status,
    agentStatusDetail: agent.status === 'working' ? 'running' : agent.status === 'needs_user' ? 'question' : agent.status === 'error' ? null : 'plain',
    runtimeKind: 'gugu', runtimeLabel: label(),
    recentActions: agent.recentActions ?? [], lastActionAt: agent.lastActionAt ?? null,
  }), state => write(state, final), final)
  return Object.assign(report, { beginRemoval: publish.beginRemoval })
}
