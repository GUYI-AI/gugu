import { fetchInChunks } from '@gugu/core/shared/inChunks'
import { makeIdentityClient } from '../supabase'
import { SESSION_PRIVATE_AGENT_ERROR } from '../../src/session/shared/lib/ipc/shell-port'

/** The canonical identity fields shared by every session-page name surface. */
interface SessionpageCanonicalAgentIdentity {
  id: string
  gugu_number: number | null
  display_name: string
  session_archived_at?: string | null
}

interface IdentityRow { id?: unknown; display_name?: unknown; gugu_number?: number | null; session_archived_at?: string | null }

/**
 * Contacts, chat and session peers read names from the cloud identity table.
 * The local roster only binds the conversation to an agent: its startup name can precede cloud numbering.
 */
export async function loadSessionpageCanonicalAgentIdentities(
  auth: { accessToken: string; userId: string },
  agentUserIds: readonly string[],
  reportPrivate = false,
): Promise<SessionpageCanonicalAgentIdentity[]> {
  const ids = [...new Set(agentUserIds.map((id) => id.trim()).filter(Boolean))]
  // 按块带 id 查(fetchInChunks,@@@1666):本机会话上百个时整张列表拼进一条 URL 撞网关上限,session_peers 整个 502。
  // ❌ 改成按主人整表取:那会撞 PostgREST 每次响应的行数上限,agent 身份多的账号会静默少行。每块只取要的那些行,
  // 可见域照旧由 RLS 与 owner 过滤定。
  const client = makeIdentityClient(auth.accessToken)
  const rows = await fetchInChunks<string, IdentityRow>(ids, async (chunk) => {
    const { data, error } = await client
      // identity.users, not the live directory: an archived session keeps its identity and still resolves to it.
      .from('users')
      .select('id,gugu_number,display_name,session_archived_at')
      .is('removed_at', null)
      .eq('type', 'agent')
      .eq('owner_user_id', auth.userId)
      .in('id', chunk)
    if (error) throw new Error(`session-page canonical identity lookup failed: ${error.message}`)
    return Array.isArray(data) ? data : []
  })
  // Only a targeted drop needs a refusal reason; a filtered row must not break the full roster.
  const missing = reportPrivate ? ids.filter(id => !rows.some(row => row?.id === id)) : []
  const privateAgents = await fetchInChunks(missing, async (chunk) => {
    const { data, error } = await client.from('active_users').select('id')
      .eq('type', 'agent').neq('owner_user_id', auth.userId).eq('agent_public', false).in('id', chunk)
    if (error) throw new Error(`session-page identity visibility lookup failed: ${error.message}`)
    return Array.isArray(data) ? data : []
  })
  if (privateAgents.length) throw new Error(SESSION_PRIVATE_AGENT_ERROR)
  const seen = new Set<string>()
  return rows.map(row => {
    const id = typeof row?.id === 'string' ? row.id.trim() : ''
    const displayName = typeof row?.display_name === 'string' ? row.display_name.trim() : ''
    if (!id || !displayName) throw new Error('session-page canonical identity lookup returned an incomplete identity')
    if (seen.has(id)) throw new Error(`session-page canonical identity lookup returned duplicate identity ${id}`)
    seen.add(id)
    const guguNumber = row.gugu_number
    if (guguNumber !== null && !Number.isInteger(guguNumber)) {
      throw new Error(`session-page canonical identity lookup returned invalid gugu_number for ${id}`)
    }
    const archivedAt = row.session_archived_at
    return { id, gugu_number: guguNumber ?? null, display_name: displayName,
      ...(archivedAt != null ? { session_archived_at: archivedAt } : {}) }
  })
}
