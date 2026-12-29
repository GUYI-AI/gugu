// One open of a cached timeline. A subscription id is used only in memory. Durations on
// the host and the reader use their own monotonic clocks, never each other's timestamps.
import type { HostWsServerMessage } from './host-ws-protocol'

export type FrameReceipt = {
  first: number
  joined: number
  unpackStart: number
  ready: number
  packed: boolean
}

type Reply = { frame?: FrameReceipt; hostMs: number | null }
const pending = new Map<string, TimelineSyncTiming>()
let serial = 0

export const timingActive = () => pending.size > 0

export class TimelineSyncTiming {
  readonly round = ++serial
  readonly called = performance.now()
  sent?: number
  shown?: number
  applied?: number
  reply?: Reply
  push?: Reply

  constructor(readonly subscription: string) {
    pending.set(subscription, this)
  }

  stop() {
    if (pending.get(this.subscription) === this) pending.delete(this.subscription)
  }

  finish(source: 'current' | 'delta' | 'reset' | 'after', entered: number) {
    this.stop()
    this.applied = performance.now()
    const result = source === 'current' ? this.reply : source === 'after' ? undefined : this.push
    const frame = result?.frame
    return {
      round: this.round, source, hostMs: result?.hostMs ?? null,
      callToSendMs: this.sent === undefined ? null : this.sent - this.called,
      sendToFirstPieceMs: !frame || this.sent === undefined ? null : frame.first - this.sent,
      piecesMs: frame ? frame.joined - frame.first : null,
      orderedWaitMs: frame ? frame.unpackStart - frame.joined : null,
      unpackMs: frame ? (frame.packed ? frame.ready - frame.unpackStart : 0) : null,
      packed: frame?.packed ?? null,
      decodeToDispatchMs: frame ? entered - frame.ready : null,
      applyMs: this.applied - entered, callToApplyMs: this.applied - this.called,
    }
  }
}

function find(value: unknown) {
  return value && typeof value === 'object' && 'subscriptionId' in value && typeof value.subscriptionId === 'string'
    ? pending.get(value.subscriptionId) : undefined
}

export function noteSubscribeSend(input: unknown): void {
  const timing = find(input)
  if (timing) timing.sent = performance.now()
}

export function noteSyncFrame(message: HostWsServerMessage, frame?: FrameReceipt): void {
  if (!pending.size) return
  const push = message.t === 'event' && typeof message.channel === 'string' && message.channel.startsWith('session-timeline:push.')
  const body = push ? message.data : message.t === 'result' && message.ok ? message.value : null
  if (!body || typeof body !== 'object') return
  const value = !push && 'value' in body ? body.value : body
  const timing = find(value)
  if (!timing || !value || typeof value !== 'object') return
  if (push) {
    if (message.channel !== 'session-timeline:push.' + timing.subscription || !('result' in value)) return
  } else if (!('current' in value) || value.current !== true) return
  const ms = 'syncHostMs' in value ? value.syncHostMs : null
  timing[push ? 'push' : 'reply'] = { frame, hostMs: typeof ms === 'number' && Number.isFinite(ms) && ms >= 0 ? ms : null }
}
