import { dataClient } from '@gugu/edition-api/lib/supabase'
import { TEAM_RPC_SCHEMA } from '../wire/team-rpc'
import { createTeamApi, type TeamTransport } from '../domain/api'
import { TeamApiError } from '../domain/errors'
import { getSupabaseAnonKey, getSupabaseUrl } from '@gugu/edition-api/core/cloud/config'
import { anySignal } from '@gugu/edition-api/core/shared/anySignal'
import { capabilityOffered } from '@gugu/edition-api/core/cloud/optionalServices'

const PUBLIC_ACTIONS = new Set(['email_challenge', 'email_verify', 'create', 'sign_in', 'accept_invitation', 'invitation_info', 'google_sign_in'])

/** Proof/anonymous auth is isolated from the signed-in data client's 401 recovery and session boundary. */
async function publicTeamAccounts({ action, body, signal, authorization }: Parameters<TeamTransport>[0]): Promise<unknown> {
  const response = await fetch(`${getSupabaseUrl()}/functions/v1/team-accounts`, {
    method: 'POST', headers: { apikey: getSupabaseAnonKey(), 'Content-Type': 'application/json',
      Authorization: authorization ?? `Bearer ${getSupabaseAnonKey()}` },
    body: JSON.stringify({ action, ...body }), signal: anySignal([...(signal ? [signal] : []), AbortSignal.timeout(15_000)]),
  })
  try { return { ...await response.json(), status: response.status } }
  catch { throw new TeamApiError('dependency_unavailable') }
}

/** A refused function call: its own answer when it has one, else the transport failure. */
async function refusedAnswer(error: Error, signal: AbortSignal | undefined): Promise<unknown> {
  const response = (error as { context?: Response }).context
  if (response && typeof response.json === 'function') {
    try { return { ...await response.json(), status: response.status } }
    catch { /* Transport diagnostics are not display copy. */ }
  }
  if (signal?.aborted) throw new DOMException('Aborted', 'AbortError')
  throw new TeamApiError('dependency_unavailable')
}

/** Existing regional data client publishes the actor token; no second auth refresh loop. */
const teamHttpTransport: TeamTransport = async (request) => {
  const { endpoint, action, method, body, signal, authorization } = request
  // Team accounts and team billing run only where the installation offers team organization.
  if (!await capabilityOffered('team_org')) throw new TeamApiError(endpoint === 'team-billing' ? 'billing_unavailable' : 'team_unavailable')
  if (endpoint === 'team-accounts' && PUBLIC_ACTIONS.has(action)) return await publicTeamAccounts(request)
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
  return error ? await refusedAnswer(error, signal) : data
}

export const teamApi = createTeamApi(teamHttpTransport, async (name, args, signal) => {
  if (!await capabilityOffered('team_org')) throw new TeamApiError('team_unavailable')
  const { data, error } = await dataClient.schema(TEAM_RPC_SCHEMA).rpc(name, args)
    .abortSignal(anySignal([...(signal ? [signal] : []), AbortSignal.timeout(30_000)]))
  if (!error) return data
  if (signal?.aborted) throw new DOMException('Aborted', 'AbortError')
  const status = /^PT[45]\d\d$/.test(error.code) ? Number(error.code.slice(2)) : undefined
  throw new TeamApiError(status ? error.hint || error.message : error.code === '42501' ? 'not_authorized' : 'dependency_unavailable', status)
})
