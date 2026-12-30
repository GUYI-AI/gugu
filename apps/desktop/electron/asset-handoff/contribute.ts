import { capabilityOffered } from '@gugu/core/cloud/optionalServices'
import { readCachedDeviceId } from '@gugu/core/cloud/deviceRuntime'
import type { Contribution, ContributionResult } from '../../shared/asset-handoff'
import { readAgentHandoffRecords } from '../sessionpage/agent-handoff-records'
import { personalSources, sameOwner, type ReadAuth } from './authority'

/** Invoked only on the account process's inherited control pipe after native confirmation.
 * No record contents go to a renderer, the desktop parent, an app, a device RPC or logs. */
export async function contribute(request: Contribution, readAuth: ReadAuth): Promise<ContributionResult> {
  try {
    if (request.action !== 'return') return 'failed'
    const { accountId, agentId, operationId, memberRevision, agentRevision, deviceId } = request
    const current = await personalSources(readAuth, owner => readCachedDeviceId(process.env, owner))
    if (!sameOwner(request, current.owner) || !current.agents.some(agent =>
      agent.id === agentId && agent.revision === agentRevision)) return 'stale'
    const selected = await readAgentHandoffRecords(accountId, agentId)
    if (!selected.ok) return selected.reason
    if (!await capabilityOffered(current.memberCapability) || !await capabilityOffered('managed_host')) return 'failed'
    const { data, error } = await current.client.rpc('team_asset_contribute', {
      p_input: {
        operation_id: operationId, agent_id: agentId, device_id: deviceId, member_revision: memberRevision,
        agent_revision: agentRevision, action: 'return', confirmed: true, records: selected.records,
      },
    })
    return !error && data?.id === operationId && data?.state === 'done' ? 'done' : 'failed'
  } catch { return 'failed' }
}
