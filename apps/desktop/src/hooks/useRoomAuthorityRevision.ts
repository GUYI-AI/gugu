import { useEffect, useState } from 'react'
import { subscribeRoomChanges } from '../lib/roomChanges'
import { subscribeRosterChanges } from '../lib/rosterChanges'
import type { RosterChange } from '../lib/sync/rosters'
import { UI_EVENTS } from '../lib/uiEvents'

/** The room's coalesced roster refresh, which also refreshes this viewer's authority (its roster and its settings). */
export function useRoomAuthorityRevision({ chatId, sourceChatId, isRoom, userId, loadGroupCollab }: {
  chatId: string | null
  sourceChatId: string | null
  isRoom: boolean
  userId: string | null
  /** `left`: the only change is these members leaving; null: anything else. */
  loadGroupCollab: (left: readonly string[] | null) => Promise<void>
}) {
  const [authorityRevision, setAuthorityRevision] = useState(0)
  useEffect(() => {
    if (!chatId || !isRoom || !userId) return
    const refreshTimers = new Set<number>()
    // @@@ collab-refetch-coalesce (#597) — see git history for full context.
    let pendingReload: number | null = null
    let refreshAuthority = false
    let left: string[] | null = []
    const handleCollabChange = (authorityChanged = false, moved: readonly RosterChange[] | null = null) => {
      refreshAuthority ||= authorityChanged
      left = left && moved?.every((change) => change.left && change.memberId) ? [...left, ...moved.map((change) => change.memberId!)] : null
      if (pendingReload !== null) return
      pendingReload = window.setTimeout(() => {
        refreshTimers.delete(pendingReload as number)
        pendingReload = null
        if (refreshAuthority) setAuthorityRevision((n) => n + 1)
        refreshAuthority = false
        const gone = left
        left = []
        loadGroupCollab(gone)
      }, 300)
      refreshTimers.add(pendingReload)
    }
    // What I may do here is my role (the roster, below) and the group's settings (who may invite, manage: can_manage,
    // allow_member_invite): the room's `settings` version.
    const unsubscribeSettings = subscribeRoomChanges((_viewer, id, kind) => {
      if (kind === 'settings' && (id === chatId || (!!sourceChatId && id === sourceChatId))) handleCollabChange(true)
    })
    // Who sits in the room: its roster cell (@@@roster-changes). My own seat moving changes what I may do here.
    const unsubscribeMembers = subscribeRosterChanges((_viewer, changes) => {
      const relevant = changes.filter((change) => change.chatId === chatId || (!!sourceChatId && change.chatId === sourceChatId))
      if (relevant.length) handleCollabChange(relevant.some((change) => change.memberId === userId), relevant)
    })
    const handleLocalCollabChange = (event: Event) => {
      const detail = (event as CustomEvent<{ chatId?: string }>).detail
      if (detail?.chatId === chatId || (!!sourceChatId && detail?.chatId === sourceChatId)) handleCollabChange()
    }
    window.addEventListener(UI_EVENTS.groupCollabChanged, handleLocalCollabChange)
    return () => {
      refreshTimers.forEach((timer) => window.clearTimeout(timer))
      window.removeEventListener(UI_EVENTS.groupCollabChanged, handleLocalCollabChange)
      unsubscribeSettings()
      unsubscribeMembers()
    }
  }, [chatId, sourceChatId, isRoom, loadGroupCollab, userId])
  return authorityRevision
}
