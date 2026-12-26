import type { RuntimeAuth } from '@gugu/core'
import type { ConfirmedSleep } from './session/main/core/activity/confirmed-sleep'

/**
 * @@@account-ready - When an account process is serving: its attach socket is open (sessionpage-boot-continuation.ts),
 * after any sign-in grant was redeemed and the session host booted. The desktop's account process reports it to the
 * window (server-entry.ts). Its device row is reported apart (`reportAccountDevice`), once it is known: the socket can be
 * open before the row is.
 */
export type AccountReadiness = { ready: true; socket: string } | { ready: false; error: string }

let auth: (() => Promise<RuntimeAuth | null>) | null = null
/** The account process's own sign-in (main.ts, server mode): what it grants the window's page a sign-in with (server-entry.ts). */
export function serveAccountAuth(read: () => Promise<RuntimeAuth | null>): void { auth = read }
export function accountAuth(): Promise<RuntimeAuth | null> { return auth ? auth() : Promise.resolve(null) }

export type VoiceCallAnnouncement = { sessionId: string; active: boolean; callId: string; prompt?: string }

/**
 * What the window passes on to its account process: the sessions are there, and it hears no power events of its own
 * (server/server-electron-shim.ts ServerPowerMonitor). The window does (main.ts).
 */
export type AccountWindowCalls = {
  /**
   * Tells the session that a voice call started, goes on or ended: false when the session did not take it, `replaced`
   * when another call on this computer took its place.
   */
  announceVoiceCall(call: VoiceCallAnnouncement): Promise<boolean | 'replaced'>
  /** The computer was asleep for this interval. */
  deviceSlept(sleep: ConfirmedSleep): void
  /** The computer woke up. */
  hostResumed(): void
  /** The working sessions leaving this account would interrupt. */
  busySessions(): Promise<string[]>
  /** Before the account is left: its Claude terminals stop; the name of one that would not, or null. */
  stopTerminals(): Promise<string | null>
}
let windowCalls: AccountWindowCalls | null = null
/** How this account process takes the window's calls (main.ts, server mode). */
export function serveAccountWindowCalls(calls: AccountWindowCalls): void { windowCalls = calls }
export function accountWindowCalls(): AccountWindowCalls {
  if (!windowCalls) throw new Error('This account process takes no calls from the window yet')
  return windowCalls
}

let settle: ((readiness: AccountReadiness) => void) | null = null
const settled = new Promise<AccountReadiness>((resolve) => { settle = resolve })

export function markAccountServing(readiness: AccountReadiness): void {
  if (!settle) throw new Error('The account process already reported whether it is serving')
  settle(readiness)
  settle = null
}

export function accountServing(): Promise<AccountReadiness> {
  return settled
}

let deviceSink: ((deviceId: string) => void) | null = null
let knownDevice: string | null = null

/** This account's device row on this computer became known (device-heartbeat-host.ts announces it). */
export function reportAccountDevice(deviceId: string): void {
  knownDevice = deviceId
  deviceSink?.(deviceId)
}

/** Where the device row goes (the desktop account process: to the window, server-entry.ts); a row known before is given at once. */
export function onAccountDevice(sink: (deviceId: string) => void): void {
  deviceSink = sink
  if (knownDevice) sink(knownDevice)
}

let unreadSink: ((count: number) => void) | null = null
let knownUnread: number | null = null

/** This account's unread badge, counted in its own process (server/account-unread.ts). */
export function reportAccountUnread(count: number): void {
  knownUnread = count
  unreadSink?.(count)
}

/** Where the badge goes (the desktop account process: to the window, server-entry.ts); one counted before is given at once. */
export function onAccountUnread(sink: (count: number) => void): void {
  unreadSink = sink
  if (knownUnread !== null) sink(knownUnread)
}
