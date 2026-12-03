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

/** One recording owns its tickets. A lost issue response retries the same UUID, never an Agent's ticket. */
export function createVoiceAccess(invoke: VoiceAccessInvoke, socketFactory: (url: string, protocols: string[]) => VoiceSocket = (url, protocols) => new WebSocket(url, protocols)): VoiceAccess {
  let sessionId = crypto.randomUUID()
  let released = false
  let issuing = false
  let held: { ticket: Ticket; socket: VoiceSocket; timer?: ReturnType<typeof setTimeout> } | undefined
  const request = (action: string, id: string) => invoke({ action, purpose: 'voice_transcription', session_id: id })
  const release = (current = held) => {
    if (!current || current !== held) return
    held = undefined
    clearTimeout(current.timer)
    sessionId = crypto.randomUUID()
    // The service revokes on logout/expiry too. A failed release never leaves a live client connection.
    void request('revoke', current.ticket.session_id).catch(() => {})
  }
  const renew = (current: NonNullable<typeof held>) => {
    const delay = Math.max(1000, Date.parse(current.ticket.renew_at) - Date.now())
    current.timer = setTimeout(async () => {
      if (held !== current || released) return
      try {
        const result = await request('renew', current.ticket.session_id)
        if (held !== current || released) return
        if (result.spend_blocked) throw new VoiceAccessError('credits_exhausted')
        if (typeof result.expires_at !== 'string' || typeof result.renew_at !== 'string'
          || !Number.isFinite(Date.parse(result.renew_at)) || Date.parse(result.expires_at) <= Date.now()
          || Date.parse(result.renew_at) >= Date.parse(result.expires_at)) throw new VoiceAccessError('internal')
        current.ticket.expires_at = result.expires_at; current.ticket.renew_at = result.renew_at
        renew(current)
      } catch {
        if (held === current) {
          // Closing causes the transcription client to reconnect with a newly issued ticket; unfinished audio remains local.
          current.socket.close(); release()
        }
      }
    }, delay)
  }
  return {
    async connect() {
      if (released) throw new DOMException('Cancelled', 'AbortError')
      let result: Record<string, unknown>
      issuing = true
      try { result = await request('issue', sessionId) }
      catch (error) {
        if (error instanceof VoiceAccessError && error.reason === 'session_ended') sessionId = crypto.randomUUID()
        throw error
      } finally { issuing = false }
      const ticket = result as unknown as Ticket
      if (released) {
        void request('revoke', sessionId).catch(() => {})
        throw new DOMException('Cancelled', 'AbortError')
      }
      if (result.spend_blocked) {
        void request('revoke', sessionId).catch(() => {})
        throw new VoiceAccessError('credits_exhausted')
      }
      try {
        if (ticket.session_id !== sessionId || typeof ticket.token !== 'string' || !ticket.token
        || typeof ticket.ws_url !== 'string' || !Number.isFinite(Date.parse(ticket.expires_at))
        || !Number.isFinite(Date.parse(ticket.renew_at))) throw new VoiceAccessError('internal')
        if (Date.parse(ticket.expires_at) <= Date.now()) throw new VoiceAccessError('session_ended', true)
        if (Date.parse(ticket.renew_at) >= Date.parse(ticket.expires_at)) throw new VoiceAccessError('internal')
        const url = new URL(ticket.ws_url)
        if (url.protocol !== 'wss:' || url.username || url.password || url.hash || !url.pathname.endsWith('/v1/realtime')
        || url.search !== '?model=gpt-4o-transcribe') throw new VoiceAccessError('internal')
        const socket = socketFactory(url.href, ['realtime', `openai-insecure-api-key.${ticket.token}`])
        const current = { ticket, socket }; held = current
        renew(current)
        return { socket, release: () => release(current) }
      } catch (error) {
        void request('revoke', sessionId).catch(() => {})
        sessionId = crypto.randomUUID()
        throw error instanceof VoiceAccessError ? error : new VoiceAccessError('internal')
      }
    },
    dispose() {
      released = true
      if (issuing) void request('revoke', sessionId).catch(() => {})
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
