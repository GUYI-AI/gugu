import { createAgentRuntimeStatePublisher } from '../../../packages/core/src/cloud/deviceRuntimeSweep.ts'

export function recordPhoneToolStart(agent, name) {
  agent.lastActionAt = new Date().toISOString()
  agent.recentActions = [name, ...(agent.recentActions ?? [])].slice(0, 5)
}

export function createPhoneAgentReporter(write, label) {
  const publish = createAgentRuntimeStatePublisher()
  const report = agent => publish(() => agent.removedIdentity || agent.ownershipError ? null : ({
    agentUserId: agent.agentUserId,
    activityStatus: agent.status === 'working' ? 'running' : 'idle', agentStatus: agent.status,
    agentStatusDetail: agent.status === 'working' ? 'running' : agent.status === 'needs_user' ? 'question' : agent.status === 'error' ? null : 'plain',
    runtimeKind: 'gugu', runtimeLabel: label(),
    recentActions: agent.recentActions ?? [], lastActionAt: agent.lastActionAt ?? null,
  }), write)
  return Object.assign(report, { beginRemoval: publish.beginRemoval })
}
