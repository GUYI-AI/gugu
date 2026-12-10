import { MEMBER_ACTIVITY_RPC, MEMBER_ACTIVITY_UNAVAILABLE, MEMBER_HEARTBEAT_RPC } from './foregroundActivity'
import { dataClient } from '@/lib/supabase'
import { createTeamApi, type TeamTransport } from './api'
import { TeamApiError } from './errors'
import { getSupabaseAnonKey, getSupabaseUrl } from '@gugu/core/cloud/config'
import { anySignal } from '@gugu/core/shared/anySignal'

const PUBLIC_ACTIONS = new Set(['email_challenge', 'email_verify', 'create', 'sign_in', 'accept_invitation', 'invitation_info', 'google_sign_in'])

/** Existing regional data client publishes the actor token; no second auth refresh loop. */
const teamHttpTransport: TeamTransport = async ({ endpoint, action, method, body, signal, authorization }) => {
  // Proof/anonymous auth is isolated from the signed-in data client's 401 recovery and session boundary.
  if (endpoint === 'team-accounts' && PUBLIC_ACTIONS.has(action)) {
    const response = await fetch(`${getSupabaseUrl()}/functions/v1/team-accounts`, {
      method: 'POST', headers: { apikey: getSupabaseAnonKey(), 'Content-Type': 'application/json',
        Authorization: authorization ?? `Bearer ${getSupabaseAnonKey()}` },
      body: JSON.stringify({ action, ...body }), signal: anySignal([...(signal ? [signal] : []), AbortSignal.timeout(15_000)]),
    })
    try { return { ...await response.json(), status: response.status } }
    catch { throw new TeamApiError('dependency_unavailable') }
  }
  const query = new URLSearchParams({ action })
  if (method === 'GET') for (const [key, value] of Object.entries(body ?? {})) {
    if (value !== undefined) query.set(key, String(value))
  }
  const name = method === 'GET' ? `${endpoint}?${query}` : endpoint
  const { data, error }: { data: unknown; error: Error | null } = await dataClient.functions.invoke(name, {
    method, signal: anySignal([...(signal ? [signal] : []), AbortSignal.timeout(30_000)]),
    ...(method === 'POST' ? { body: { action, ...body } } : {}),
    ...(authorization ? { headers: { Authorization: authorization } } : {}),
  })
  if (!error) return data
  const response = (error as { context?: Response }).context
  if (response && typeof response.json === 'function') {
    try { return { ...await response.json(), status: response.status } }
    catch { /* Transport diagnostics are not display copy. */ }
  }
  if (signal?.aborted) throw new DOMException('Aborted', 'AbortError')
  throw new TeamApiError('dependency_unavailable')
}

export const teamApi = createTeamApi(teamHttpTransport, async (name, args, signal) => {
  // Keep the foreground endpoints and their argument keys visible to the release contract reader.
  const request = name === MEMBER_HEARTBEAT_RPC ? dataClient.rpc('team_member_record_foreground_heartbeat', {})
    : name === MEMBER_ACTIVITY_RPC ? dataClient.rpc('team_member_foreground_activity', { p_member_ids: args.p_member_ids })
      : dataClient.rpc(name, args)
  const { data, error } = await request.abortSignal(anySignal([...(signal ? [signal] : []), AbortSignal.timeout(30_000)]))
  if (!error) return data
  if (signal?.aborted) throw new DOMException('Aborted', 'AbortError')
  if (error.code === 'PGRST202' && (name === MEMBER_ACTIVITY_RPC || name === MEMBER_HEARTBEAT_RPC)) throw new TeamApiError(MEMBER_ACTIVITY_UNAVAILABLE)
  const status = /^PT[45]\d\d$/.test(error.code) ? Number(error.code.slice(2)) : undefined
  throw new TeamApiError(status ? error.hint || error.message : error.code === '42501' ? 'not_authorized' : 'dependency_unavailable', status)
})
