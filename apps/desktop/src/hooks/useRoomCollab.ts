import { useCallback, useEffect } from 'react'
import { i18n } from '@/i18n'
import { chatService, GroupCollabEmptyError } from '../lib/chat'
import { reconcileGroupCollabSnapshot } from '../lib/groupCollabSnapshot'
import { openedImRepository, openImRepositoryNow } from '../lib/imRepository'
import { rendererLogger } from '../lib/log'
import { replica, useReplica } from '../lib/replica'
import { heldRoster, lookAtRosters, onRosterCells, rosterCell } from '../lib/rosterChanges'
import { roomOpened, subscribeRoomChanges } from '../lib/roomChanges'
import type { GroupWorkBoard } from '../lib/rosterSnapshot'
import { rosterSnapshot } from '../lib/rosterSnapshot'
import { UI_EVENTS } from '../lib/uiEvents'
import { withTimeout } from '../lib/withTimeout'
import { useAuth } from '../store/auth'
import { useRoomAuthorityRevision } from './useRoomAuthorityRevision'

const groupCollabLog = rendererLogger('chat/group-collab')

// Outer bound for one getGroupCollab read; the happy path is <500ms.
const GROUP_COLLAB_LOAD_TIMEOUT_MS = 9000

type RoomKind = 'group' | 'topic'

/** Its seats as last held, before they are read. */
const heldSnapshot = (owner: string, chatId: string) => {
  const roster = heldRoster(owner, chatId)
  return roster ? rosterSnapshot(chatId, roster.seats, null) : undefined
}

/**
 * @@@board-version — a room's work board (its tasks, the scheduler's state of them, its agents' work states and outputs)
 * is one room kind, `tasks`, with one version (delivery contract §3): read once per version, not once per drawing. The
 * version comes from the room's open (open_chat) and its channel's `room`; a read waits for an open on its way
 * (@@@room-open-first). A board read with no version known (the conversation not open) is read again on the first
 * version said. A drawing for new seats (@@@roster-cell) draws them over the board held.
 */
const boards = new Map<string, { v: number | null; board: GroupWorkBoard }>()
const boardVersions = new Map<string, number>()
// The version each board read on its way is as of (null: none known when it began).
const boardReading = new Map<string, Array<number | null>>()
const olderThan = (v: number) => (at: number | null) => at === null || at < v
const boardKey = (owner: string, chatId: string) => `${owner}/${chatId}`
subscribeRoomChanges((viewerId, chatId, kind, v) => {
  if (kind !== 'tasks') return
  const key = boardKey(viewerId, chatId)
  if ((boardVersions.get(key) ?? -1) >= v) return
  boardVersions.set(key, v)
  const held = boards.get(key)
  const behind = (held && olderThan(v)(held.v)) || (boardReading.get(key) ?? []).some(olderThan(v))
  if (!behind) return
  boards.delete(key)
  // A drawing whose board read is on its way, as of an older version, reads once more when it answers (the replica's
  // refresh); that read is not held either.
  void groupRoster.refresh(chatId)
})

/**
 * A room as drawn (群**和话题**都有自己的座位, @@@5856): who sits in it — its roster cell's seats (@@@roster-cell:
 * lib/sync/rosters.ts reads and writes them, nothing here does) — with its work board (the scheduler, tasks, agents'
 * work states: getGroupCollab). A group's first frame is the stored copy of its cell; a topic's is not, because whether
 * this viewer still takes part must be confirmed first. A room with no seat for me is a conclusion (this viewer no longer
 * takes part), not a fault: `GroupCollabEmptyError`.
 */
export const groupRoster = replica({
  name: 'groupRoster',
  scope: 'account',
  read: async (owner: string, chatId: string, kind: RoomKind) => {
    try {
      await openedImRepository(owner)
      const roster = await rosterCell(owner, chatId)
      if (!roster) throw new GroupCollabEmptyError()
      await roomOpened(owner, chatId)
      const key = boardKey(owner, chatId)
      const v = boardVersions.get(key) ?? null
      const held = boards.get(key)
      const reading = boardReading.get(key) ?? []
      if (!held) boardReading.set(key, [...reading, v])
      try {
        const { snapshot, board } = await withTimeout(chatService.getGroupCollab(chatId, roster, held?.board), GROUP_COLLAB_LOAD_TIMEOUT_MS, i18n.t('group.collab.loadTimeout', { ns: 'messaging' }))
        // A newer version said while this board was read leaves it unheld: the next drawing reads that version.
        if (!held && (boardVersions.get(key) ?? null) === v) boards.set(key, { v, board })
        return snapshot
      } finally {
        if (!held) { const left = [...(boardReading.get(key) ?? [])]; left.splice(left.indexOf(v), 1); if (left.length) boardReading.set(key, left); else boardReading.delete(key) }
      }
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

// @@@roster-cell: a room drawn whose cell was set or emptied is drawn again from it, over the work board held
// (@@@board-version: new seats read no board; the seats are the cell's, not a read of members). One still being read
// takes the cell in that read.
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
export function useRoomCollab(chatId: string | null, chatKind: RoomKind, sourceChatId: string | null = null, openNonce = 0, refreshRelated?: () => unknown) {
  const { user } = useAuth()
  const reading = useReplica(groupRoster, chatId ? [chatId, chatKind] : null)
  const reload = useCallback(() => {
    if (!chatId) return Promise.resolve()
    // Related room projections share this one coalesced event subscription.
    refreshRelated?.()
    return groupRoster.refresh(chatId)
  }, [chatId, refreshRelated])
  useEffect(() => (chatId ? lookAtRosters([chatId]) : undefined), [chatId])
  useEffect(() => { if (chatId && openNonce) void reload() }, [chatId, openNonce, reload])
  const authorityRevision = useRoomAuthorityRevision({ chatId, sourceChatId, isRoom: !!chatId, userId: user?.id ?? null, loadGroupCollab: reload })
  const failure = reading.state === 'error' ? reading.error : reading.state === 'value' ? reading.error : null
  const error: RoomCollabError = !failure ? null : failure instanceof GroupCollabEmptyError && chatKind === 'topic' ? 'not-participant' : 'failed'
  const snapshot = reading.state === 'value' && error !== 'not-participant' ? reading.value : null
  return { snapshot, error, reload, authorityRevision }
}
