import { egress } from '../shared/egress'
import { getSupabaseAnonKey, getSupabaseUrl } from './config'
import type { SessionArchiveInterval } from '../shared/sessionArchival'

export interface AgentSessionArchivalOperation {
  operationId: string
  revision: number
  archivedAt: string | null
  intervals: SessionArchiveInterval[]
}

async function request(path: string, token: string, init: RequestInit = {}): Promise<unknown> {
  const response = await egress.fetch(`${getSupabaseUrl()}/rest/v1/${path}`, {
    ...init, timeoutMs: 12_000,
    headers: { apikey: getSupabaseAnonKey(), Authorization: `Bearer ${token}`,
      'Content-Type': 'application/json', 'Content-Profile': 'identity', 'Accept-Profile': 'identity' },
  })
  const body = await response.json() as { code?: string; message?: string }
  if (!response.ok) throw Object.assign(new Error(body.message || `Session archival request failed (${response.status})`), { code: body.code })
  return body
}

export async function agentSessionArchivalRevision(agentUserId: string, token: string): Promise<number> {
  const rows = await request(`users?id=eq.${encodeURIComponent(agentUserId)}&select=session_lifecycle_revision`, token) as Array<{ session_lifecycle_revision: number }>
  const revision = rows[0]?.session_lifecycle_revision
  if (!Number.isSafeInteger(revision) || revision < 0) throw new Error('Agent session archival revision is unavailable')
  return revision
}

export interface CloudArchiveInterval extends SessionArchiveInterval { agentUserId: string }

/** These agents' open archive intervals, and the named ones however they stand now (closed = restored elsewhere). */
export async function agentSessionArchiveIntervals(agentUserIds: readonly string[], intervalIds: readonly string[], token: string): Promise<CloudArchiveInterval[]> {
  const rows: CloudArchiveInterval[] = []
  const read = async (column: string, values: readonly string[], filter: string) => {
    // Chunked so a long id list does not outgrow one URL.
    for (let at = 0; at < values.length; at += 100) {
      const list = values.slice(at, at + 100).map(encodeURIComponent).join(',')
      const page = await request(`agent_session_archive_intervals?${column}=in.(${list})${filter}&select=agent_user_id,id,archived_at,restored_at`, token) as
        Array<{ agent_user_id: string; id: string; archived_at: string; restored_at: string | null }>
      rows.push(...page.map((row) => ({ agentUserId: row.agent_user_id, id: row.id, archivedAt: row.archived_at, restoredAt: row.restored_at })))
    }
  }
  await read('agent_user_id', agentUserIds, '&restored_at=is.null')
  await read('id', intervalIds, '')
  return rows
}

type LiveArchiveEndpoint = { id: string; edge: 'archived_at' | 'restored_at' }

export function agentSessionArchivalRpcArgs(agentUserId: string, deviceId: string, operation: AgentSessionArchivalOperation, live?: LiveArchiveEndpoint) {
  return {
    p_agent_user_id: agentUserId, p_device_id: deviceId, p_operation_id: operation.operationId,
    p_revision: operation.revision, p_archived_at: operation.archivedAt,
    p_intervals: operation.intervals.map((interval) => ({ id: interval.id, archived_at: interval.archivedAt, restored_at: interval.restoredAt,
      ...(live?.id === interval.id ? { db_time: live.edge } : {}) })),
  }
}

export async function syncAgentSessionArchival(agentUserId: string, deviceId: string, token: string, operation: AgentSessionArchivalOperation, live?: LiveArchiveEndpoint): Promise<void> {
  const receipt = await request('rpc/set_agent_session_archival', token, { method: 'POST', body: JSON.stringify(agentSessionArchivalRpcArgs(agentUserId, deviceId, operation, live)) }) as { agent_user_id?: string; operation_id?: string; revision?: number }
  if (receipt.agent_user_id !== agentUserId || receipt.operation_id !== operation.operationId || receipt.revision !== operation.revision) {
    throw new Error('Agent session archival receipt does not match the persisted operation')
  }
}

/** An online detach is one transaction. Never fall back to archive_user on unsupported servers. */
export async function detachAgentSession(agentUserId: string, deviceId: string, token: string, operation: AgentSessionArchivalOperation, live: 'archived_at'): Promise<void> {
  const edge = operation.intervals[0]
  if (!edge || edge.restoredAt !== null || !edge.archivedAt || edge.archivedAt !== operation.archivedAt || operation.intervals.length !== 1) {
    throw new Error('Expected one open agent archive interval')
  }
  const args = agentSessionArchivalRpcArgs(agentUserId, deviceId, operation, { id: edge.id, edge: live })
  const receipt = await request('rpc/archive_agent_detached', token, { method: 'POST', body: JSON.stringify(args) }) as {
    agent_user_id?: string; operation_id?: string; revision?: number; archived_at?: string
  } | null
  if (receipt?.agent_user_id !== agentUserId || receipt.operation_id !== operation.operationId || receipt.revision !== operation.revision
    || typeof receipt.archived_at !== 'string' || !Number.isFinite(Date.parse(receipt.archived_at))) {
    throw new Error('Detached archive receipt does not match this operation')
  }
}
