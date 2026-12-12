import { dataClient } from '@/lib/supabase'
import { createTeamApi, type TeamRequest, type TeamTransport } from '../../session/shared/team/api'
import { TeamApiError } from '../../session/shared/team/errors'
import { getSupabaseAnonKey, getSupabaseUrl } from '@gugu/core/cloud/config'
import { anySignal } from '@gugu/core/shared/anySignal'
import { createGuguSupabaseClient } from '@gugu/core/cloud/supabase'
import { authBoundedFetch } from '@/lib/authBoundedFetch'
import { currentAuthSessionSignal } from '@/lib/authSessionLoss'
import { getRendererAccessToken, getRendererSession } from '@/lib/sessionPublication'

let capClient: ReturnType<typeof createGuguSupabaseClient> | undefined

function capInvocation({ body, capActor, signal }: TeamRequest) {
  const boundary = currentAuthSessionSignal()
  const session = getRendererSession()
  const metadata = session?.user.app_metadata
  if (!capActor || capActor.role === 'member' || boundary.aborted || !session?.access_token
    || session.user.id !== capActor.member_identity_id || metadata?.gugu_team_id !== capActor.team_id
    || metadata.gugu_member_id !== capActor.member_id || metadata.gugu_account_kind !== 'team_member') {
    throw new TeamApiError('cap_actor_changed')
  }
  capClient ??= createGuguSupabaseClient({
    accessToken: async () => getRendererAccessToken(),
    wrapFetch: next => (input, init) => authBoundedFetch(input, init, next, 'once'),
  })
  // Keep the originally authorized principal/epoch even if the SDK fetch starts after a switch.
  return capClient.functions.invoke('team-billing', { method: 'POST', body: { action: 'set_caps', ...body },
    headers: { Authorization: `Bearer ${session.access_token}` }, signal: anySignal([boundary, signal, AbortSignal.timeout(30_000)]) })
}

const PUBLIC_ACTIONS = new Set(['email_challenge', 'email_verify', 'create', 'sign_in', 'accept_invitation', 'invitation_info', 'google_sign_in'])

function invokeSignedTeamRequest(request: TeamRequest) {
  const { endpoint, action, method, body, signal, authorization, capActor } = request
  if (capActor) {
    if (endpoint !== 'team-billing' || action !== 'set_caps' || method !== 'POST') throw new TeamApiError('invalid_request')
    return capInvocation(request)
  }
  const query = new URLSearchParams({ action })
  if (method === 'GET') for (const [key, value] of Object.entries(body ?? {})) {
    if (value !== undefined) query.set(key, String(value))
  }
  const name = method === 'GET' ? `${endpoint}?${query}` : endpoint
  return dataClient.functions.invoke(name, {
    method, signal: anySignal([signal, AbortSignal.timeout(30_000)]),
    ...(method === 'POST' ? { body: { action, ...body } } : {}),
    ...(authorization ? { headers: { Authorization: authorization } } : {}),
  })
}

/** Existing regional data client publishes the actor token; no second auth refresh loop. */
export const teamHttpTransport: TeamTransport = async request => {
  const { endpoint, action, body, signal, authorization } = request
  // Proof/anonymous auth is isolated from the signed-in data client's 401 recovery and session boundary.
  if (endpoint === 'team-accounts' && PUBLIC_ACTIONS.has(action)) {
    const response = await fetch(`${getSupabaseUrl()}/functions/v1/team-accounts`, {
      method: 'POST', headers: { apikey: getSupabaseAnonKey(), 'Content-Type': 'application/json',
        Authorization: authorization ?? `Bearer ${getSupabaseAnonKey()}` },
      body: JSON.stringify({ action, ...body }), signal: anySignal([signal, AbortSignal.timeout(15_000)]),
    })
    try { return { ...await response.json(), status: response.status } }
    catch { throw new TeamApiError('dependency_unavailable') }
  }
  const { data, error }: { data: unknown; error: Error | null } = await invokeSignedTeamRequest(request)
  if (!error) return data
  const response = (error as { context?: Response }).context
  if (response && typeof response.json === 'function') {
    try { return { ...await response.json(), status: response.status } }
    catch { /* Transport diagnostics are not display copy. */ }
  }
  if (signal?.aborted) throw new DOMException('Aborted', 'AbortError')
  throw new TeamApiError('dependency_unavailable')
}

export const teamApi = createTeamApi(teamHttpTransport)
