import { differenceInCalendarDays } from '@gugu/session-shared/format'
import type { TeamOrgRpc } from './organization'
import { TeamApiError, TeamResponseError } from './errors'
import * as read from './readers'

export const MEMBER_HEARTBEAT_RPC = 'team_member_record_foreground_heartbeat'
export const MEMBER_ACTIVITY_RPC = 'team_member_foreground_activity'
export const MEMBER_ACTIVITY_UNAVAILABLE = 'member_foreground_activity_not_installed'
const missingRpc = Symbol('member foreground endpoint not installed')
export const MINUTE_MS = 60_000
export const TEAM_HEARTBEAT_INTERVAL = 5 * MINUTE_MS
const TEAM_HEARTBEAT_LIMIT = 4 * MINUTE_MS

export interface TeamForegroundApi {
  recordMemberHeartbeat(signal?: AbortSignal): Promise<boolean | null>
  memberForegroundActivity(ids: string[], signal?: AbortSignal): Promise<Record<string, string | null> | null>
}

export function createTeamForegroundApi(rpc?: TeamOrgRpc): TeamForegroundApi {
  const call = async (name: string, args: Record<string, unknown>, signal?: AbortSignal) => {
    if (!rpc) return missingRpc
    try { return await rpc(name, args, signal) }
    catch (error) {
      if (error instanceof TeamApiError && error.code === MEMBER_ACTIVITY_UNAVAILABLE) return missingRpc
      throw error
    }
  }
  return {
    async recordMemberHeartbeat(signal) {
      const result = await call(MEMBER_HEARTBEAT_RPC, {}, signal)
      if (result === missingRpc) return null
      if (typeof result !== 'boolean') throw new TeamResponseError('member heartbeat')
      return result
    },
    async memberForegroundActivity(ids, signal) {
      const result = await call(MEMBER_ACTIVITY_RPC, { p_member_ids: ids }, signal)
      if (result === missingRpc) return null
      const expected = new Set(ids)
      return Object.fromEntries(read.list(result, 'member activity').map(value => {
        const row = read.object(value, 'member activity')
        const id = read.text(row.member_id, 'member_id')
        const at = read.nullableText(row.last_foreground_active_at, 'last_foreground_active_at')
        if (!expected.delete(id) || (at !== null && !Number.isFinite(Date.parse(at)))) throw new TeamResponseError('member activity')
        return [id, at]
      }))
    },
  }
}

type WatchForeground = (follow: (active: boolean) => void) => () => void
type RecordHeartbeat = TeamForegroundApi['recordMemberHeartbeat']
type ReadMyHeartbeat = (signal: AbortSignal) => Promise<string | null | undefined>

/** One reporter per signed-in team shell, never in the roster, and never replay a missed beat. */
export function followMemberForeground(watch: WatchForeground, record: RecordHeartbeat, readMine: ReadMyHeartbeat): () => void {
  let active = false, disposed = false, available = true
  let timer: ReturnType<typeof setTimeout> | undefined
  let writing: AbortController | undefined
  let lastAcceptedAt: number | undefined
  const pause = () => {
    clearTimeout(timer)
    timer = undefined
    writing?.abort()
    writing = undefined
  }
  const send = () => {
    if (!active || disposed || !available || writing) return
    const request = new AbortController(), attemptedAt = Date.now()
    writing = request
    const run = async () => {
      let due = attemptedAt + TEAM_HEARTBEAT_INTERVAL
      try {
        const recorded = await record(request.signal)
        if (writing !== request) return
        if (recorded === null) { available = false; return }
        if (recorded) {
          // A successful acknowledgement means the server accepted this send.
          lastAcceptedAt = Date.now()
          due = lastAcceptedAt + TEAM_HEARTBEAT_INTERVAL
        } else {
          // A rejected early resume must not reset five minutes from the attempt.
          const cachedAge = lastAcceptedAt === undefined ? Infinity : attemptedAt - lastAcceptedAt
          if (cachedAge < 0 || cachedAge >= TEAM_HEARTBEAT_LIMIT) {
            // This may be another device's accepted heartbeat. Read only my seat, once.
            const observed = await readMine(request.signal)
            if (writing !== request) return
            const serverTime = observed ? Date.parse(observed) : NaN
            lastAcceptedAt = Number.isFinite(serverTime) ? serverTime : undefined
          }
          if (lastAcceptedAt !== undefined) {
            const planned = lastAcceptedAt + TEAM_HEARTBEAT_INTERVAL
            // If data/clock skew disagrees with the server's four-minute refusal, avoid a retry loop.
            if (planned > Date.now() && planned <= due) due = planned
          }
        }
      } catch {
        // No replay, synthetic activity, or repeated read on transport failure.
      } finally {
        if (writing === request) {
          writing = undefined
          if (available && active && !disposed) timer = setTimeout(send, Math.max(0, due - Date.now()))
        }
      }
    }
    void run()
  }
  const stop = watch(next => {
    if (disposed || !available || active === next) return
    active = next
    if (!active) { pause(); return }
    send()
  })
  return () => { disposed = true; pause(); stop() }
}

type ForegroundHost = {
  kind: 'electron' | 'capacitor' | 'web'
  subscribeAppActive?: (change: (active: boolean) => void) => () => void
}

export function watchMemberForeground(host: ForegroundHost, page: Document, follow: (value: boolean) => void): () => void {
  if (host.kind === 'web' || !host.subscribeAppActive) return () => {}
  // Electron's signal is the actual visible focused Gugu window, including a
  // secondary window. Only the main shell owns the reporter and its timer.
  if (host.kind === 'electron') return host.subscribeAppActive(follow)
  let nativeActive = false, live = true
  const sync = () => {
    if (live) follow(nativeActive && page.visibilityState === 'visible' && page.hasFocus())
  }
  page.addEventListener('visibilitychange', sync)
  page.defaultView?.addEventListener('focus', sync)
  page.defaultView?.addEventListener('blur', sync)
  const stop = host.subscribeAppActive(value => { nativeActive = value; sync() })
  return () => {
    live = false
    stop()
    page.removeEventListener('visibilitychange', sync)
    page.defaultView?.removeEventListener('focus', sync)
    page.defaultView?.removeEventListener('blur', sync)
  }
}

export type MemberActivityLabel = { kind: 'missing' | 'online' | 'yesterday' }
  | { kind: 'minutes' | 'hours'; count: number }
  | { kind: 'date'; date: Date }

export function memberActivityLabel(date: string | null | undefined, now: number): MemberActivityLabel {
  if (!date) return { kind: 'missing' }
  const at = Date.parse(date)
  if (!Number.isFinite(at)) return { kind: 'missing' }
  const elapsed = now - at
  if (elapsed <= 6 * MINUTE_MS) return { kind: 'online' }
  if (elapsed < 60 * MINUTE_MS) return { kind: 'minutes', count: Math.floor(elapsed / MINUTE_MS) }
  const days = differenceInCalendarDays(now, at)
  if (days === 1) return { kind: 'yesterday' }
  if (days === 0) return { kind: 'hours', count: Math.floor(elapsed / (60 * MINUTE_MS)) }
  return { kind: 'date', date: new Date(at) }
}

/** Tick locally at the next possible copy change; this never polls the server. */
export function nextMemberActivityTick(values: readonly (string | null)[], now: number): number | false {
  let delay = MINUTE_MS
  let hasDate = false
  for (const value of values) {
    if (!value) continue
    const elapsed = now - Date.parse(value)
    if (!Number.isFinite(elapsed)) continue
    hasDate = true
    const next = elapsed <= 6 * MINUTE_MS ? 6 * MINUTE_MS - elapsed + 1 : MINUTE_MS - (elapsed % MINUTE_MS)
    delay = Math.min(delay, next)
  }
  return hasDate ? delay : false
}
