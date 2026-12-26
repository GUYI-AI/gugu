import { randomUUID } from 'node:crypto'
import { loginSessionIdFromSupabaseAccessToken, requireRuntimeAuth, type RuntimeAuth, type RuntimeAuthProvider } from '@gugu/core'
import { platformModelsEnabled } from '@gugu/core/cloud/optionalServices'
import { edition } from '@gugu/edition/main'
import { invokeAccountToolsTicket, invokeToolModelCatalog } from '../model-access'

/**
 * The account tools ticket (gugu-dev#2548): one gateway ticket per login that every Agent on it, on any harness and in
 * any chat, reaches images, videos, transcription and web search with. The chat model an Agent runs on stays its
 * session's own; nothing here depends on a session.
 *
 * Issued on the first tool call, renewed on a later call once past `renew_at`, issued again when the login changed or
 * the service ended it. The service binds it to the login (the access token's auth session) and revokes it at logout,
 * so a ticket held from an earlier login, even of the same person, is never used again.
 */
export type AccountToolsTicket = {
  /** The ticket id: model-access calls that act on this ticket's gateway token (a video job) name it as session_id. */
  id: string
  /** The login it was issued to: the access token's auth session id. */
  login: string
  token: string
  relayUrl: string
  /** Route → the models this ticket may call on it. */
  callableRoutes: Readonly<Record<string, readonly string[]>>
  /** The model every Agent on this login searches with, and one search's estimated price (CNY). */
  search: { model: string; price_cny: number | null } | null
  /** Set when the account cannot spend now: the gateway's own words for it. */
  spendBlocked: string | undefined
  expiresAt: number
  renewAt: number
}

const ENDED = new Set(['session_ended', 'signed_out', 'ticket_signed_out', 'session_not_found', 'not_found'])

let held: AccountToolsTicket | null = null
let pending: Promise<AccountToolsTicket> | null = null

/** Listed for every signed-in session where the official model service is configured; what a plan sells is said at the call. */
export function accountToolsAvailable(): boolean {
  return platformModelsEnabled()
}

/**
 * The ticket that replaces one the service ended before `renew_at` (a price change, a stop on a team account): the call
 * that found out is sent again on it, once. Why the account may not have one any more is the issue's own refusal.
 */
export async function replaceAccountToolsTicket(auth: RuntimeAuth, ended: { id: string }, signal: AbortSignal): Promise<AccountToolsTicket> {
  if (held?.id === ended.id) held = null
  return accountToolsTicket(auth, signal)
}

/** The live ticket for this login, issued or renewed as needed. Concurrent callers share one request. */
export async function accountToolsTicket(auth: RuntimeAuth, signal: AbortSignal): Promise<AccountToolsTicket> {
  const login = loginSessionIdFromSupabaseAccessToken(auth.accessToken)
  if (!login) throw new Error('the 咕咕 sign-in names no login session')
  const now = Date.now()
  if (held && held.login === login && now < held.renewAt) return held
  // A spent allowance is said in the edition's words, the same ones chat uses, not the service's.
  pending ??= obtain(auth, login, signal).catch((error: unknown) => {
    const stop = edition.funding.stop(error)
    throw stop ? new Error(stop.message()) : error
  }).finally(() => { pending = null })
  return pending
}

async function obtain(auth: RuntimeAuth, login: string, signal: AbortSignal): Promise<AccountToolsTicket> {
  const current = held
  if (current && current.login === login && Date.now() < current.expiresAt) {
    try {
      held = read(await invokeAccountToolsTicket(auth, { action: 'renew', session_id: current.id }, signal), current)
      return held
    } catch (error) {
      if (!ENDED.has(String((error as { reason?: unknown }).reason))) throw error
    }
  }
  held = null
  const id = randomUUID()
  held = read(await invokeAccountToolsTicket(auth, { action: 'issue', session_id: id }, signal), { id, login })
  return held
}

function read(result: Record<string, unknown>, base: Pick<AccountToolsTicket, 'id' | 'login'> & Partial<AccountToolsTicket>): AccountToolsTicket {
  const expiresAt = Date.parse(String(result.expires_at))
  const renewAt = Date.parse(String(result.renew_at))
  const token = typeof result.token === 'string' && result.token ? result.token : base.token
  const relayUrl = typeof result.relay_url === 'string' ? result.relay_url : base.relayUrl
  const routes = result.callable_routes
  if (result.session_id !== base.id || !token || !relayUrl || !Number.isFinite(expiresAt) || !Number.isFinite(renewAt)
    || !routes || typeof routes !== 'object') {
    throw new Error('The account tools ticket answer is malformed')
  }
  const search = result.search as { model?: unknown; price_cny?: unknown } | null | undefined
  const blocked = result.spend_blocked as { message?: unknown } | undefined
  return {
    id: base.id, login: base.login, token, relayUrl: relayUrl.replace(/\/$/, ''),
    callableRoutes: routes as Record<string, string[]>,
    search: typeof search?.model === 'string'
      ? { model: search.model, price_cny: typeof search.price_cny === 'number' ? search.price_cny : null } : null,
    spendBlocked: typeof blocked?.message === 'string' ? blocked.message : undefined,
    expiresAt, renewAt,
  }
}

/**
 * `session_list_models` for output modalities other than text: the catalog's models that make them, as model-access
 * lists them for this person (catalog order, usable first), each with what it makes, one call's price and whether their
 * plan reaches it. For each kind asked, the first row they can call is its default: the rule generate_image and
 * generate_video apply when no model is named.
 */
export async function listAccountToolModels(authProvider: RuntimeAuthProvider | null, modalities: readonly string[]): Promise<{
  models: Record<string, unknown>[]; max_price_cny: number | null
}> {
  if (!authProvider) throw new Error('this machine is not signed in to 咕咕')
  const auth = await requireRuntimeAuth(authProvider, `${modalities.join(', ')} model list`)
  const catalog = await invokeToolModelCatalog(auth, modalities, AbortSignal.timeout(30_000))
  if (!Array.isArray(catalog.models)) throw new Error('model catalog response is malformed')
  const rows = (catalog.models as Record<string, unknown>[]).filter(row => row.enabled === true && typeof row.id === 'string')
  const makes = (row: Record<string, unknown>) => Array.isArray(row.output_modalities) ? row.output_modalities as string[] : []
  const defaults = new Set(modalities.flatMap(modality => {
    const usable = rows.find(row => makes(row).includes(modality) && row.requires_membership !== true)
    return usable ? [usable] : []
  }))
  return {
    models: rows.map(row => {
      const pricing = row.pricing as { price_cny?: unknown; price_basis?: unknown } | undefined
      return {
        id: row.id, name: typeof row.display_name === 'string' ? row.display_name : row.id,
        output_modalities: makes(row),
        price_cny: typeof pricing?.price_cny === 'number' ? pricing.price_cny : null,
        ...(pricing?.price_basis ? { price_basis: pricing.price_basis } : {}),
        ...(row.requires_membership === true ? { requires_membership: true } : {}),
        ...(defaults.has(row) ? { default: true } : {}),
      }
    }),
    max_price_cny: typeof catalog.max_price_cny === 'number' ? catalog.max_price_cny : null,
  }
}

/** Test seam: forget the held ticket. */
export function resetAccountToolsTicketForTest(): void {
  held = null
  pending = null
}
