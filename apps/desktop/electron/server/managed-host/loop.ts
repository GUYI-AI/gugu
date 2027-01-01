import { setTimeout as wait } from 'node:timers/promises'
import { anySignal } from '@gugu/core/shared/anySignal'
import { Refused, Unavailable, type Command, type Delivery, type Protocol } from './protocol'
import type { Host } from './state'

// Measure from before the request, not the arrival of its response. Check both clocks: the
// machine may suspend, or its wall clock may be adjusted while a request is outstanding.
function issued() {
  const wall = Date.now()
  const start = performance.now()
  return () => Math.max(Date.now() - wall, performance.now() - start)
}

/** One writer at a time on this machine. An unanswered renewal ends this turn immediately.
 * Both the watchdog and a late reply have to agree that the previous permit was still valid. */
function supervise(api: Protocol, host: Host, task: Command, age: () => number, parent: AbortSignal) {
  const stop = new AbortController()
  const signal = anySignal([parent, stop.signal])
  let timeout: ReturnType<typeof setTimeout> | undefined
  let next: ReturnType<typeof setTimeout> | undefined
  let refreshing: Promise<void> | undefined
  let finalizing = false
  let remaining: () => number

  function check() {
    signal.throwIfAborted()
    if (remaining() <= 0) throw new Unavailable()
  }

  function watch(ttl: number, elapsed: () => number) {
    remaining = () => ttl - elapsed()
    check()
    clearTimeout(timeout)
    timeout = setTimeout(() => stop.abort(new Unavailable()), remaining())
    if (!finalizing) next = setTimeout(() => {
      refreshing = renew().catch(() => stop.abort(new Unavailable()))
    }, Math.min(10_000, remaining() / 3))
  }

  async function renew() {
    check()
    const elapsed = issued()
    const ttl = await api.renew(host.record, task, signal)
    check()
    watch(ttl, elapsed)
  }

  watch(task.ttl_ms, age)
  return {
    signal, check,
    async beforeCommit() {
      finalizing = true
      clearTimeout(next)
      await refreshing
      await renew()
    },
    close() {
      clearTimeout(next)
      clearTimeout(timeout)
      stop.abort()
    },
  }
}

// The CLI holds the installation lock. Within it, even an accidental concurrent poll cannot
// acknowledge a transfer while the preceding turn, including its cleanup, is still in flight.
const busy = new Set<string>()
export async function workOnce(api: Protocol, host: Host, signal: AbortSignal): Promise<'idle' | 'done' | 'failed'> {
  const key = host.record.device_id
  if (busy.has(key)) throw new Unavailable()
  busy.add(key)
  try { return await poll(api, host, signal) }
  finally { busy.delete(key) }
}

async function poll(api: Protocol, host: Host, signal: AbortSignal): Promise<'idle' | 'done' | 'failed'> {
  signal.throwIfAborted()
  const transfer = await api.sync(host.record, signal)
  signal.throwIfAborted()
  if (transfer.epoch !== host.record.epoch) host.updateEpoch(transfer.epoch)
  for (const item of transfer.items) {
    // Only confirms the previous local assignment has stopped. Starting a replacement
    // still requires a separate authorized claim, even when this device is reassigned.
    signal.throwIfAborted()
    try { await api.ack(host.record, item, signal) }
    catch (error) {
      // A newer transfer may have replaced this one during the round trip.
      if (error instanceof Refused) throw new Unavailable()
      throw error
    }
  }
  if (transfer.paused || transfer.items.length) return 'idle'
  signal.throwIfAborted()
  const age = issued()
  const { epoch, command } = await api.claim(host.record, signal).catch(error => {
    // The device may have paused after sync. Stay available to acknowledge the stop.
    if (error instanceof Refused) throw new Unavailable()
    throw error
  })
  signal.throwIfAborted()
  if (epoch !== host.record.epoch) host.updateEpoch(epoch)
  if (!command) return 'idle'

  const guard = supervise(api, host, command, age, signal)
  try {
    const receipt = host.turn(command)
    guard.check()
    let delivery: Delivery
    try {
      const answer = receipt.answer ?? await api.infer(host.record, command, guard.signal)
      delivery = { ok: true, answer }
    } catch (error) {
      guard.check()
      if (!(error instanceof Refused)) throw error
      // The model declined the request. Do not send an error response body to the conversation.
      delivery = { ok: false }
    }
    // Even a short inference gets a fresh authorization check. Never write a reply after a lost
    // lease, or submit an old claim on reconnect. A lost receipt is handled by the next claim.
    await guard.beforeCommit()
    guard.check()
    if (delivery.ok && receipt.answer === null) receipt.store(delivery.answer)
    guard.check()
    await api.complete(host.record, command, delivery, guard.signal)
    return delivery.ok ? 'done' : 'failed'
  } catch (error) {
    // An individual assignment can be revoked without retiring the device. A fresh claim decides
    // whether any other work is authorized. Never retry the old inference on the existing permit.
    if (error instanceof Refused || guard.signal.aborted) throw new Unavailable()
    throw error
  } finally { guard.close() }
}

export async function workUntilStopped(api: Protocol, host: Host, signal: AbortSignal, report: (message: string) => void) {
  let backoff = 0
  while (!signal.aborted) {
    let delay = 0
    try {
      const outcome = await workOnce(api, host, signal)
      if (backoff) report('Managed host reconnected.')
      backoff = 0
      if (outcome === 'idle') delay = 2000
      if (outcome === 'failed') report('Managed task refused by the inference service.')
    } catch (error) {
      if (signal.aborted) break
      if (!(error instanceof Unavailable)) throw error
      if (!backoff) report('No active lease. Waiting for a new authorization.')
      delay = backoff = Math.min(backoff * 2 || 1000, 30_000)
    }
    if (delay) await wait(delay, undefined, { signal }).catch(error => {
      if (!signal.aborted) throw error
    })
  }
}
