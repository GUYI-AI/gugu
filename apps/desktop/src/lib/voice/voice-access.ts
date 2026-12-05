import type { VoiceConnection, VoiceSocket } from './realtime-transcription'
import { getRendererSession } from '@/lib/sessionPublication'

export class VoiceAccessError extends Error {
  constructor(readonly reason: string, readonly retryable = false) { super('Voice access failed') }
}
export interface VoiceAccess {
  connect(): Promise<VoiceConnection>
  dispose(): void
}
export type VoiceAccessInvoke = (body: Record<string, unknown>) => Promise<Record<string, unknown>>
interface Ticket { session_id: string; token: string; ws_url: string; expires_at: string; renew_at: string }

function readTimes(result: { expires_at?: unknown; renew_at?: unknown }) {
  const { expires_at, renew_at } = result
  if (typeof expires_at !== 'string' || typeof renew_at !== 'string'
    || !Number.isFinite(Date.parse(expires_at)) || !Number.isFinite(Date.parse(renew_at))
    || Date.parse(renew_at) >= Date.parse(expires_at)) throw new VoiceAccessError('internal')
  if (Date.parse(expires_at) <= Date.now()) throw new VoiceAccessError('session_ended', true)
  return { expires_at, renew_at }
}

function readTicket(result: Record<string, unknown>, sessionId: string) {
  const ticket = result as unknown as Ticket
  if (ticket.session_id !== sessionId || typeof ticket.token !== 'string' || !ticket.token
    || typeof ticket.ws_url !== 'string') throw new VoiceAccessError('internal')
  readTimes(ticket)
  const url = new URL(ticket.ws_url)
  if (url.protocol !== 'wss:' || url.username || url.password || url.hash || !url.pathname.endsWith('/v1/realtime')
    || url.search !== '?model=gpt-4o-transcribe') throw new VoiceAccessError('internal')
  return { ticket, url }
}

/** One recording owns its tickets. A lost issue response retries the same UUID, never an Agent's ticket. */
export function createVoiceAccess(invoke: VoiceAccessInvoke, socketFactory: (url: string, protocols: string[]) => VoiceSocket = (url, protocols) => new WebSocket(url, protocols)): VoiceAccess {
  let sessionId = crypto.randomUUID()
  let released = false
  let attemptedIssue = false
  let held: { ticket: Ticket; socket: VoiceSocket; timer?: ReturnType<typeof setTimeout> } | undefined
  const request = (action: string, id: string) => invoke({ action, purpose: 'voice_transcription', session_id: id })
  const release = (current = held) => {
    if (!current || current !== held) return
    held = undefined
    attemptedIssue = false
    clearTimeout(current.timer)
    sessionId = crypto.randomUUID()
    // The service revokes on logout/expiry too. A failed release never leaves a live client connection.
    void request('revoke', current.ticket.session_id).catch(() => {})
  }
  const renew = (current: NonNullable<typeof held>, retryAfter?: number) => {
    const delay = Math.max(1000, retryAfter ?? Date.parse(current.ticket.renew_at) - Date.now())
    current.timer = setTimeout(async () => {
      if (held !== current || released) return
      if (Date.parse(current.ticket.expires_at) <= Date.now()) { current.socket.close(); release(current); return }
      try {
        const result = await request('renew', current.ticket.session_id)
        if (held !== current || released) return
        if (result.spend_blocked) throw new VoiceAccessError('credits_exhausted')
        Object.assign(current.ticket, readTimes(result))
        renew(current)
      } catch (error) {
        if (held === current) {
          // An ended ticket stays ended (revoked, logged out, or past its price terms): renewing it again only repeats the error.
          if (error instanceof VoiceAccessError && error.retryable && error.reason !== 'session_ended'
            && Date.parse(current.ticket.expires_at) > Date.now()) {
            renew(current, Math.min(5000, Date.parse(current.ticket.expires_at) - Date.now()))
            return
          }
          // Closing causes the transcription client to reconnect with a newly issued ticket; unfinished audio remains local.
          // If that issue fails because the account signed out, the recording ends there.
          current.socket.close(); release()
        }
      }
    }, delay)
  }
  return {
    async connect() {
      if (released) throw new DOMException('Cancelled', 'AbortError')
      let result: Record<string, unknown>
      attemptedIssue = true
      try { result = await request('issue', sessionId) }
      catch (error) {
        if (error instanceof VoiceAccessError && error.reason === 'session_ended') sessionId = crypto.randomUUID()
        throw error
      }
      if (released) {
        void request('revoke', sessionId).catch(() => {})
        throw new DOMException('Cancelled', 'AbortError')
      }
      if (result.spend_blocked) {
        void request('revoke', sessionId).catch(() => {})
        attemptedIssue = false
        throw new VoiceAccessError('credits_exhausted')
      }
      try {
        const { ticket, url } = readTicket(result, sessionId)
        const socket = socketFactory(url.href, ['realtime', `openai-insecure-api-key.${ticket.token}`])
        const current = { ticket, socket }; held = current
        renew(current)
        return { socket, release: () => release(current) }
      } catch (error) {
        void request('revoke', sessionId).catch(() => {})
        attemptedIssue = false
        sessionId = crypto.randomUUID()
        throw error instanceof VoiceAccessError ? error : new VoiceAccessError('internal')
      }
    },
    dispose() {
      released = true
      if (attemptedIssue && !held) void request('revoke', sessionId).catch(() => {})
      held?.socket.close(); release()
    },
  }
}

/** Use the same account-published JWT and public project headers as other renderer data calls. */
export function createGatewayVoiceAccess(): VoiceAccess {
  const userId = getRendererSession()?.user.id
  return createVoiceAccess(async body => {
    const [{ getSupabaseUrl, getSupabaseAnonKey }, { getRendererAccessToken }] = await Promise.all([
      import('@gugu/core/cloud/config'), import('@/lib/sessionPublication'),
    ])
    const token = getRendererAccessToken()
    if (!token || !userId || getRendererSession()?.user.id !== userId) throw new VoiceAccessError('signed_out')
    let response: Response
    try {
      response = await fetch(`${getSupabaseUrl().replace(/\/$/, '')}/functions/v1/model-access`, {
        method: 'POST', cache: 'no-store', signal: AbortSignal.timeout(15000),
        headers: { 'Content-Type': 'application/json', apikey: getSupabaseAnonKey(), Authorization: `Bearer ${token}` },
        body: JSON.stringify(body),
      })
    } catch { throw new VoiceAccessError('gateway_unreachable', true) }
    const payload = await response.json().catch(() => ({})) as Record<string, unknown>
    if (!response.ok) {
      const reason = typeof payload.reason === 'string' ? payload.reason : 'internal'
      throw new VoiceAccessError(reason, ['gateway_busy', 'gateway_unreachable', 'internal', 'session_ended'].includes(reason))
    }
    return payload
  })
}
