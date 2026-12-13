import { useCallback, useEffect } from 'react'
import { reconcileGroupCollabSnapshot } from '../lib/groupCollabSnapshot'
import { openedImRepository, openImRepositoryNow } from '../lib/imRepository'
import { rendererLogger } from '../lib/log'
import { replica, useReplica } from '../lib/replica'
import { heldRoster, lookAtRosters, onRosterCells, rosterCell } from '../lib/rosterChanges'
import { GroupCollabEmptyError, rosterSnapshot } from '../lib/rosterSnapshot'
import { UI_EVENTS } from '../lib/uiEvents'
import { useAuth } from '../store/auth'
import { useRoomAuthorityRevision } from './useRoomAuthorityRevision'

const groupCollabLog = rendererLogger('chat/group-collab')

type RoomKind = 'group' | 'topic'

/** Its seats as last held, before they are read. */
const heldSnapshot = (owner: string, chatId: string) => {
  const roster = heldRoster(owner, chatId)
  return roster ? rosterSnapshot(roster.seats) : undefined
}

/**
 * A room as drawn (群**和话题**都有自己的座位, @@@5856): who sits in it, its roster cell's seats (@@@roster-cell:
 * lib/sync/rosters.ts reads and writes them, nothing here does). A group's first frame is the stored copy of its cell; a
 * topic's is not, because whether this viewer still takes part must be confirmed first. A room with no seat for me is a
 * conclusion (this viewer no longer takes part), not a fault: `GroupCollabEmptyError`.
 */
export const groupRoster = replica({
  name: 'groupRoster',
  scope: 'account',
  read: async (owner: string, chatId: string, kind: RoomKind) => {
    try {
      await openedImRepository(owner)
      const roster = await rosterCell(owner, chatId)
      if (!roster?.seats.length) throw new GroupCollabEmptyError()
      return rosterSnapshot(roster.seats)
    } catch (error) {
      if (error instanceof GroupCollabEmptyError && kind === 'topic') groupCollabLog.info({ chatId }, 'group collab empty topic roster')
      else groupCollabLog.error({ chatId, error }, 'group collab load failed; keeping the shown roster')
      throw error
    }
  },
  // The library already open (the chat list draws from it): the stored cell is there for the room's first frame.
  local: (owner, chatId, kind) => {
    if (kind === 'topic') return undefined
    return openImRepositoryNow(owner) ? heldSnapshot(owner, chatId) : openedImRepository(owner).then(() => heldSnapshot(owner, chatId))
  },
  // Effective membership comes from the backend projection, including removals; survivors keep the order they were drawn in.
  merge: reconcileGroupCollabSnapshot,
})

// @@@roster-cell: a room drawn whose cell was set or emptied is drawn again from it. One still being read takes the
// cell in that read.
if (typeof window !== 'undefined') {
  onRosterCells((_viewerId, chatIds) => {
    const moved = new Set(chatIds)
    for (const { args, reading } of groupRoster.entries()) if (reading.state !== 'unknown' && moved.has(args[0])) void groupRoster.refresh(...args)
  })

  // An identity that changed may be a member of a roster on screen: read those again.
  window.addEventListener(UI_EVENTS.identityInvalidated, (event) => {
    const id = (event as CustomEvent<{ id: string }>).detail.id
    for (const { args, reading } of groupRoster.entries()) {
      // A roster not read yet will be read anyway; one drawn is read again if the identity is among its members.
      if (reading.state === 'value' && [...reading.value.humans, ...reading.value.agents].some((member) => member.id === id)) void groupRoster.refresh(...args)
    }
  })
}

export type RoomCollabError = 'not-participant' | 'failed' | null

/**
 * The room on screen: its roster (null until read, and for a topic this viewer no longer takes part in), whether the
 * last read failed, and the authority revision that its member and collab events bump. `openNonce`: a reopen of the same
 * room (mobile) reads again.
 */
export function useRoomCollab(chatId: string | null, chatKind: RoomKind, sourceChatId: string | null = null, openNonce = 0, refreshRelated?: (left: readonly string[] | null) => unknown) {
  const { user } = useAuth()
  const reading = useReplica(groupRoster, chatId ? [chatId, chatKind] : null)
  const reloadAfter = useCallback((left: readonly string[] | null) => {
    if (!chatId) return Promise.resolve()
    // Related room projections share this one coalesced event subscription.
    refreshRelated?.(left)
    return groupRoster.refresh(chatId)
  }, [chatId, refreshRelated])
  const reload = useCallback(() => reloadAfter(null), [reloadAfter])
  useEffect(() => (chatId ? lookAtRosters([chatId]) : undefined), [chatId])
  useEffect(() => { if (chatId && openNonce) void reload() }, [chatId, openNonce, reload])
  const authorityRevision = useRoomAuthorityRevision({ chatId, sourceChatId, isRoom: !!chatId, userId: user?.id ?? null, loadGroupCollab: reloadAfter })
  const failure = reading.state === 'error' ? reading.error : reading.state === 'value' ? reading.error : null
  const error: RoomCollabError = !failure ? null : failure instanceof GroupCollabEmptyError && chatKind === 'topic' ? 'not-participant' : 'failed'
  const snapshot = reading.state === 'value' && error !== 'not-participant' ? reading.value : null
  return { snapshot, error, reload, authorityRevision }
}
