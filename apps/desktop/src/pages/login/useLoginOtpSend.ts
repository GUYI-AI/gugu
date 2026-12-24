import { useEffect, useRef, useState } from 'react'
import { authService } from '../../lib/auth'
import { userVisibleAuthError } from '../../lib/authErrors'
import { loginOtpRequestKey, type LoginOtpIntent } from '../../lib/loginOtpTransport'

type SendingState = { phase: 'idle' | 'sending' | 'sent' | 'failed'; email: string; error?: string; retryAt: number; refused?: boolean; limited?: boolean }
const idle: SendingState = { phase: 'idle', email: '', retryAt: 0 }

type SendResult = { success: boolean; error?: string; retryAfterSeconds?: number; reason?: string }
const requestEmailOtp = (email: string, intent?: LoginOtpIntent): Promise<SendResult> =>
  intent ? authService.requestLoginOtp(email, intent) : authService.requestLoginOtp(email)

/** `request` sends to an address: an email, or the China edition's phone number (`email` in the state is that address). */
export function useLoginOtpSend(request: (address: string, intent?: LoginOtpIntent) => Promise<SendResult> = requestEmailOtp) {
  const [state, setState] = useState(idle)
  const [now, setNow] = useState(Date.now)
  const attempt = useRef(0)
  const flight = useRef<Promise<SendingState | undefined> | null>(null)
  const cooldowns = useRef(new Map<string, SendingState>())
  useEffect(() => () => { attempt.current++ }, [])
  useEffect(() => {
    if (state.retryAt <= Date.now()) return
    const tick = () => setNow(Date.now())
    const timer = setInterval(tick, 1000)
    window.addEventListener('focus', tick)
    return () => { clearInterval(timer); window.removeEventListener('focus', tick) }
  }, [state.retryAt])

  function reset() {
    attempt.current++
    flight.current = null
    setState(idle)
  }
  /** Resolves to how the send settled; nothing when the person has moved on. */
  function send(email: string, intent?: LoginOtpIntent): Promise<SendingState | undefined> {
    if (flight.current) return flight.current
    const requestKey = loginOtpRequestKey(email, intent)
    const previous = cooldowns.current.get(requestKey)
    const retryAt = previous?.retryAt ?? 0
    const started = Date.now()
    if (retryAt > started) {
      setNow(started)
      setState(previous!)
      return Promise.resolve(previous)
    }
    const id = ++attempt.current
    setNow(started)
    setState({ phase: 'sending', email, retryAt: 0 })
    const pending = Promise.resolve().then(() => request(email, intent)).catch((error: unknown): SendResult => ({ success: false, error: userVisibleAuthError(error, 'sendOtp') })).then(result => {
      const finished = Date.now()
      // Keep the established 60-second successful-send cooldown, also across email edits.
      const next = result.success ? finished + 60_000
        : Math.max(cooldowns.current.get(requestKey)?.retryAt ?? 0, finished + (result.retryAfterSeconds ?? 0) * 1000)
      const refused = result.reason === 'signup_refused'
      const limited = !result.success && !!result.retryAfterSeconds
      const settled: SendingState = { phase: result.success ? 'sent' : 'failed', email, error: result.error, retryAt: next, refused, limited }
      cooldowns.current.set(requestKey, settled)
      if (id !== attempt.current) return
      setNow(finished)
      setState(settled)
      return settled
    }).finally(() => { if (id === attempt.current) flight.current = null })
    flight.current = pending
    return pending
  }
  return { ...state, countdown: Math.max(0, Math.ceil((state.retryAt - now) / 1000)), send, reset }
}
