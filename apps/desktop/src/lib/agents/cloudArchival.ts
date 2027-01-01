// An agent's archive is a cloud fact: it can be written while its computer is off or asleep, which never has to wake
// for it. The computer adopts it when it is back (electron/sessionpage/sessionpage-agent-archival).
import type { PostgrestSingleResponse } from '@supabase/supabase-js'
import { agentSessionArchivalRpcArgs, type AgentSessionArchivalOperation } from '@gugu/core/cloud/sessionArchival'
import { archiveTimestamp } from '@gugu/core/shared/sessionArchival'
import { pickAssistant } from '@gugu/core/shared/retiredAssistant'
import { assistantBindingQuery } from '../assistantBindingQuery'
import { getCurrentAuthUserId, identityDb } from '../supabase'

type AgentArchivalRow = { device_id: string | null; removed_at: string | null; session_archived_at: string | null; session_lifecycle_revision: number }

async function readAgent(agentUserId: string): Promise<AgentArchivalRow & { device_id: string }> {
  const owner = await getCurrentAuthUserId()
  const { data: agent, error }: PostgrestSingleResponse<AgentArchivalRow> = await identityDb.from('users')
    .select('device_id,removed_at,session_archived_at,session_lifecycle_revision')
    .eq('id', agentUserId).eq('owner_user_id', owner).eq('type', 'agent').single()
  if (error) throw error
  if (agent.removed_at !== null) throw new Error('This identity has already been removed; it cannot be archived with its identity retained.')
  if (!agent.device_id || !Number.isSafeInteger(agent.session_lifecycle_revision)
    || agent.session_lifecycle_revision < 0 || agent.session_lifecycle_revision >= Number.MAX_SAFE_INTEGER) {
    throw new Error('The agent archival state could not be verified.')
  }
  return { ...agent, device_id: agent.device_id }
}

async function write(agentUserId: string, deviceId: string, operation: AgentSessionArchivalOperation, edge: 'archived_at' | 'restored_at', leaveGroups = false): Promise<void> {
  const args = agentSessionArchivalRpcArgs(agentUserId, deviceId, operation, { id: operation.intervals[0]!.id, edge })
  // The release backend-contract reader needs each name with its keys written out at the call.
  const { data: receipt, error } = leaveGroups
    ? await identityDb.rpc('archive_agent_detached', {
      p_agent_user_id: args.p_agent_user_id, p_device_id: args.p_device_id, p_operation_id: args.p_operation_id,
      p_revision: args.p_revision, p_archived_at: args.p_archived_at, p_intervals: args.p_intervals,
    })
    : await identityDb.rpc('set_agent_session_archival', {
      p_agent_user_id: args.p_agent_user_id, p_device_id: args.p_device_id, p_operation_id: args.p_operation_id,
      p_revision: args.p_revision, p_archived_at: args.p_archived_at, p_intervals: args.p_intervals,
    })
  if (error) throw error
  if (receipt?.agent_user_id !== agentUserId || receipt.operation_id !== operation.operationId || receipt.revision !== operation.revision) {
    throw new Error('The archival receipt does not match the requested operation.')
  }
}

/** `leaveGroups`: also out of groups and contacts, the identity and history kept (the confirmation's checkbox). */
export async function archiveAgentInCloud(agentUserId: string, { leaveGroups }: { leaveGroups: boolean }): Promise<void> {
  const agent = await readAgent(agentUserId)
  if (agent.session_archived_at !== null) {
    archiveTimestamp(agent.session_archived_at)
    return
  }
  const archivedAt = new Date().toISOString()
  // The RPC appends this live interval; historical intervals remain in the cloud unchanged.
  await write(agentUserId, agent.device_id, { operationId: crypto.randomUUID(), revision: agent.session_lifecycle_revision + 1, archivedAt,
    intervals: [{ id: crypto.randomUUID(), archivedAt, restoredAt: null }] }, 'archived_at', leaveGroups)
}

export async function restoreAgentInCloud(agentUserId: string): Promise<void> {
  const agent = await readAgent(agentUserId)
  if (agent.session_archived_at === null) return
  const { data: open, error }: PostgrestSingleResponse<{ id: string; archived_at: string }> = await identityDb.from('agent_session_archive_intervals')
    .select('id,archived_at').eq('agent_user_id', agentUserId).is('restored_at', null).single()
  if (error) throw error
  await write(agentUserId, agent.device_id, { operationId: crypto.randomUUID(), revision: agent.session_lifecycle_revision + 1, archivedAt: null,
    intervals: [{ id: open.id, archivedAt: open.archived_at, restoredAt: new Date().toISOString() }] }, 'restored_at')
}

type ArchivedRow = { id: string; display_name: string; device_id: string | null; session_archived_at: string }
export type CloudArchivedAgent = { agentUserId: string; name: string; deviceId: string; archivedAt: string }

/** My archived agents as the cloud holds them: what can still be listed of a computer that is away. */
export async function listArchivedAgentsInCloud(): Promise<CloudArchivedAgent[]> {
  const owner = await getCurrentAuthUserId()
  const { data: binding, error: bindingError } = await assistantBindingQuery()
  if (bindingError) throw bindingError
  const assistant = pickAssistant(binding)?.agentId
  // All of them: an away computer's rows are filtered from this list. Read by id, so a restore meanwhile shifts no page,
  // until an answer is empty, so a server that gives fewer rows at a time cuts nothing off.
  const data: ArchivedRow[] = []
  for (;;) {
    let page = identityDb.from('users').select('id,display_name,device_id,session_archived_at')
      .eq('owner_user_id', owner).eq('type', 'agent').is('removed_at', null).not('session_archived_at', 'is', null)
      .order('id').limit(1000)
    const last = data.at(-1)
    if (last) page = page.gt('id', last.id)
    const { data: rows, error }: PostgrestSingleResponse<ArchivedRow[]> = await page
    if (error) throw error
    if (!rows.length) break
    data.push(...rows)
  }
  return data.flatMap((agent) => agent.device_id && agent.id !== assistant
    ? [{ agentUserId: agent.id, name: agent.display_name, deviceId: agent.device_id, archivedAt: agent.session_archived_at }] : [])
}
