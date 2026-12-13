import { createClockReading, type ClockReading } from '@gugu/core/shared/serverClock'

/**
 * @@@host-clock — a session on another machine stamps its turns, steps and tasks on that machine's clock. A running
 * timer here reads them against that same clock, never against this device's: a viewer whose clock is 7 s fast would
 * open every turn at 7 s. Each answer of the host's session link says what its clock read (`now`), and this keeps the
 * reading per machine (`createClockReading`, the same intersection as `serverNow`). Before the first answer, and for
 * this machine's own sessions, it is this device's clock.
 */
const readings = new Map<string, ClockReading>()

/** One answer from `deviceId`'s session host: its `now`, and when the request left and the answer came back here. */
export function observeHostClock(deviceId: string, now: unknown, sentAt: number, receivedAt: number): void {
  if (typeof now !== 'number') return
  let reading = readings.get(deviceId)
  if (!reading) readings.set(deviceId, reading = createClockReading(0))
  reading.observe(now, sentAt, receivedAt)
}

/** The clock of the machine running a session now (epoch ms); `null` = this machine. */
export function hostNow(deviceId: string | null | undefined): number {
  return (deviceId ? readings.get(deviceId)?.now() : undefined) ?? Date.now()
}
