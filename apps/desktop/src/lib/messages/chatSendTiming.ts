import { rendererLogger } from '../log'

interface SendAttempt {
  dispatch: number
  headers?: number
  drained?: number
  upstreamMs?: number
  proxyMs?: number
}

export interface ChatSendTiming {
  round: number
  submit: number
  enqueue?: number
  prepare?: number
  deliver?: number
  entered?: number
  http?: number
  last?: SendAttempt
  renewedMs?: number
  response?: number
  echo?: number
  ack?: number
}

let serial = 0
export const chatSendTimings = new Map<string, ChatSendTiming>()
export function startChatSendTiming(clientId: string, submit = performance.now()): void {
  chatSendTimings.set(clientId, { round: ++serial, submit })
}

const ms = (a?: number, b?: number) => a === undefined || b === undefined || b < a ? null : Math.round(b - a)

export function sendTiming(path: string, init?: RequestInit): ChatSendTiming | undefined {
  if (path !== '/rest/v1/rpc/send_message_with_overlays' || typeof init?.body !== 'string') return
  try {
    const t = chatSendTimings.get(JSON.parse(init.body).p_message_id)
    if (t) t.entered ??= performance.now()
    return t
  } catch { return undefined } // Diagnostics must not change request validation.
}

// Missing or CORS-hidden fields stay unknown. Do not retain headers or log their raw values.
function latency(response: Response, key: string): number | undefined {
  const raw = response.headers.get(key)
  return raw && /^[0-9]{1,6}$/.test(raw) ? Number(raw) : undefined
}

// One request can be sent twice after a refusal. A later outbox attempt can also start before
// an abandoned transport settles. Each callback writes only to the attempt it started.
export function startSendAttempt(t?: ChatSendTiming): SendAttempt | undefined {
  if (!t) return
  const dispatch = performance.now()
  t.http ??= dispatch
  t.last = { dispatch }
  return t.last
}

export function noteSendHeaders(attempt: SendAttempt | undefined, response: Response): void {
  if (!attempt) return
  attempt.headers = performance.now()
  attempt.upstreamMs = latency(response, 'x-kong-upstream-latency')
  attempt.proxyMs = latency(response, 'x-kong-proxy-latency')
}

export function noteSendBody(attempt?: SendAttempt): void {
  if (attempt) attempt.drained = performance.now()
}

export function noteSendRenewal(t: ChatSendTiming | undefined, start: number): void {
  if (t) t.renewedMs = Math.round(performance.now() - start)
}

export function finishChatSendTiming(clientId: string, acked = false): void {
  const t = chatSendTimings.get(clientId)
  if (!t) return
  const end = performance.now()
  if (acked) t.ack = end
  const last = t.last
  const fields = { clientId, submitToEnqueueMs: ms(t.submit, t.enqueue), enqueueToHttpMs: ms(t.enqueue, t.http),
    httpToResponseMs: ms(t.http, t.response), responseToAckMs: ms(t.response, t.ack), totalMs: ms(t.submit, end),
    round: t.round, enqueueToPrepareMs: ms(t.enqueue, t.prepare), prepareToDeliverMs: ms(t.prepare, t.deliver),
    deliverToRestMs: ms(t.deliver, t.entered), restToHttpMs: ms(t.entered, t.http),
    firstToLastDispatchMs: ms(t.http, last?.dispatch), renewalMs: t.renewedMs ?? null,
    dispatchToHeadersMs: ms(last?.dispatch, last?.headers), headersToBodyMs: ms(last?.headers, last?.drained),
    bodyToResponseMs: ms(last?.drained, t.response), kongUpstreamMs: last?.upstreamMs ?? null, kongProxyMs: last?.proxyMs ?? null,
    submitToSelfEchoMs: ms(t.submit, t.echo) }
  chatSendTimings.delete(clientId)
  rendererLogger('chat/outbox')[end - t.submit > 2000 ? 'warn' : 'info'](fields, 'message send timing')
}

// A mounted indicator can outlive the outbox entry. This measures React commits, not pixels.
export function sendingCommitted(messageId: string) {
  const t = chatSendTimings.get(messageId)
  if (!t) return
  const shown = performance.now()
  return (id: string) => {
    if (id !== messageId) return
    const off = performance.now()
    rendererLogger('chat/outbox').info({ round: t.round, submitToSendingCommitMs: ms(t.submit, shown),
      sendingCommitSpanMs: ms(shown, off), ackToStatusOffMs: ms(t.ack, off) }, 'message sending indicator removed')
  }
}
