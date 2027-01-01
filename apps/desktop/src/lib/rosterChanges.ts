import { useEffect, useMemo, useSyncExternalStore } from 'react'
import { useSelect, type Readable } from './selectStore'
import type { Roster } from './sync/listAnswers'
import type { RosterChange, Rosters } from './sync/rosters'

/** The signed-in account's rosters (@@@roster-cell). On window: the session page's bundle holds a copy of this module. */
const HOST = '__GUGU_ROSTERS__'
const BOUND = 'gugu:rosters-bound', READ = 'gugu:rosters-read', CHANGED = 'gugu:rosters-changed'
type Bound = { viewerId: string; rosters: Pick<Rosters, 'get' | 'read' | 'look' | 'failed' | 'stop'> & Partial<Pick<Rosters, 'version' | 'retryFailed' | 'review'>> }
const bound = (): Bound | undefined => (window as unknown as Record<string, Bound | undefined>)[HOST]

const say = (name: string, detail: unknown): void => { window.dispatchEvent(new CustomEvent(name, { detail })) }
function hear<T>(name: string, listener: (said: T) => void): () => void {
  const onEvent = (event: Event): void => listener((event as CustomEvent<T>).detail)
  window.addEventListener(name, onEvent)
  return () => window.removeEventListener(name, onEvent)
}

/**
 * @@@roster-changes - who sits in a room changed. A room somebody looks at is read again and says which seats differ; of
 * any other only its version is known to have moved (`memberId` null). A room's first read says nothing.
 */
export const subscribeRosterChanges = (listener: (viewerId: string, changes: readonly RosterChange[]) => void): () => void =>
  hear<[string, readonly RosterChange[]]>(CHANGED, said => listener(...said))
export const announceRosterChanges = (viewerId: string, changes: readonly RosterChange[]): void => say(CHANGED, [viewerId, changes])

/** Rooms looked at whose seats were read, changed or not. */
export const onRosterCells = (listener: (viewerId: string, chatIds: readonly string[]) => void): () => void =>
  hear<[string, readonly string[]]>(READ, said => listener(...said))
export const announceRosterCells = (viewerId: string, chatIds: readonly string[]): void => say(READ, [viewerId, chatIds])

export function bindRosters(viewerId: string, rosters: Bound['rosters']): () => void {
  const mine: Bound = { viewerId, rosters }
  const bind = (to: Bound | undefined): void => { (window as unknown as Record<string, Bound | undefined>)[HOST] = to; say(BOUND, null) }
  bind(mine)
  return () => { if (bound() === mine) bind(undefined) }
}

function subscribeReview(listener: () => void) {
  let stop = bound()?.rosters.review?.subscribe(listener)
  const follow = hear(BOUND, () => {
    stop?.()
    stop = bound()?.rosters.review?.subscribe(listener)
    listener()
  })
  return () => { stop?.(); follow() }
}

/** The same room and version set must still hold at the instant a person agrees to a global change. */
export function useRosterReview(chatIds: readonly string[]) {
  const ids = [...new Set(chatIds)].sort()
  const current = () => {
    const now = bound()
    return now?.rosters.review?.snapshot(now.viewerId, ids) ?? 'pending'
  }
  const receipt = useSyncExternalStore(subscribeReview, current)
  const retry = () => {
    const rosters = bound()?.rosters
    if (!rosters?.retryFailed) return
    rosters.retryFailed(ids.filter(id => rosters.failed(id)))
  }
  const failed = receipt === 'roster-error' || receipt === 'list-error'
  const revision = failed || receipt === 'pending' ? null : receipt
  return { revision, failed, listFailed: receipt === 'list-error', retry, matches: () => revision !== null && current() === revision }
}

/** A room's seats, current; `null`: I have no seat in it. */
export function rosterCell(viewerId: string, chatId: string): Promise<Roster | null> {
  const now = bound()
  return now?.viewerId === viewerId ? now.rosters.read(chatId) : Promise.reject(new Error(`No rosters are held for ${viewerId}`))
}

/** The newest roster version the account has of this room (Rosters.version); -1: none, or no rosters held for it. */
export function rosterVersion(viewerId: string, chatId: string): number {
  const now = bound()
  return now?.viewerId === viewerId ? now.rosters.version?.(chatId) ?? -1 : -1
}

/** A room's seats as held, for a first frame; undefined: none held. */
export function heldRoster(viewerId: string, chatId: string): Roster | null | undefined {
  const now = bound()
  return now?.viewerId === viewerId ? now.rosters.get(chatId) : undefined
}

/** Looks at these rooms for as long as the caller draws them, through a change of account. */
export function lookAtRosters(chatIds: readonly string[], onFailure?: () => void): () => void {
  let stop = bound()?.rosters.look(chatIds, onFailure)
  const stopFollowing = hear(BOUND, () => { stop?.(); stop = bound()?.rosters.look(chatIds, onFailure) })
  return () => { stopFollowing(); stop?.() }
}

/** Undefined: not read yet. Null: read, but I have no seat. A failed refresh keeps a held answer. */
export function useRosterCells(chatIds: readonly string[]): Readonly<Record<string, Roster | null | undefined | 'error'>> {
  const key = [...new Set(chatIds)].sort().join(',')
  const drawn = useMemo<Readable<readonly string[]>>(() => {
    const ids = key ? key.split(',') : []
    return {
      get: () => ids,
      subscribe: (listener) => {
        const stops = [hear(BOUND, listener), onRosterCells((_viewer, read) => { if (read.some(id => ids.includes(id))) listener() }), lookAtRosters(ids, listener)]
        return () => { for (const stop of stops) stop() }
      },
    }
  }, [key])
  return useSelect(drawn, ids => {
    const rosters = bound()?.rosters
    return Object.fromEntries(ids.map(id => {
      const room = rosters?.get(id)
      return [id, room === undefined && rosters?.failed(id) ? 'error' : room]
    }))
  })
}

/** Who sits in these rooms, by user id, read while it is drawn; a room not read yet is absent. */
export function useRosters(chatIds: readonly string[]): Readonly<Record<string, readonly string[]>> {
  const rooms = useRosterCells(chatIds)
  return useMemo(() => Object.fromEntries(Object.entries(rooms).flatMap(([id, room]) =>
    room && room !== 'error' ? [[id, room.seats.map(seat => seat.user_id)]] : [])), [rooms])
}

const NO_SEATS: readonly string[] = []

/** The `count` members who took their seats first, as held; none while the room is not read. */
export const heldFirstSeats = (chatId: string, count: number): readonly string[] =>
  bound()?.rosters.get(chatId)?.seats.slice(0, count).map(seat => seat.user_id) ?? NO_SEATS

/** The `count` members who took their seats first, read while it is drawn; none while the room is not read. Null: no room. */
export function useFirstSeats(chatId: string | null, count: number): readonly string[] {
  const seats = useMemo<Readable<readonly string[]>>(() => ({
    get: () => chatId === null ? NO_SEATS : heldFirstSeats(chatId, count),
    subscribe: (listener) => {
      if (chatId === null) return () => undefined
      const stops = [hear(BOUND, listener), onRosterCells((_viewer, read) => { if (read.includes(chatId)) listener() }), lookAtRosters([chatId])]
      return () => { for (const stop of stops) stop() }
    },
  }), [chatId, count])
  return useSelect(seats, ids => ids)
}

/** Reads these rooms in one go for as long as the caller is on screen; who draws them reads the cells. */
export function useLookAtRosters(chatIds: readonly string[]): void {
  const key = [...new Set(chatIds)].sort().join(',')
  useEffect(() => key ? lookAtRosters(key.split(',')) : undefined, [key])
}
