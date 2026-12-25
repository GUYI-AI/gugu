import type { TranscriptTurn } from '@gugu/session-core/acp/client'
import { dmMessageIdsByItem } from '@/components/chat/agent-dm-read'
import { publishNativeConversationVisibility } from '@/lib/nativeConversationVisibility'
import { useCallback, useEffect, useRef } from 'react'
import { nativeMessageKey } from '@gugu/session-core/session-record/native-read'
import { nativeItemId, writeRead, type NativeItemId } from '@/lib/readWriter'
import { useConversationSessionSummary } from './useConversationSessionSummary'
import { rendererLogger } from '@/lib/log'
import { useOwnerNotificationRead } from './useOwnerNotificationRead'

/** Desktop and phone share one journal; explicit owner notifications also acknowledge the opening snapshot. */
export function useNativeConversationRead(deviceId: string | null, sessionId: string | undefined, shown: boolean, turns: () => readonly TranscriptTurn[]) {
  const summary = useConversationSessionSummary(sessionId, deviceId, (summary) => summary && {
    nativeOwnerNotificationUnreadCount: summary.nativeOwnerNotificationUnreadCount, nativeInputVersion: summary.nativeInputVersion,
    nativeUnreadKeys: summary.nativeUnreadKeys, nativeUnreadAliases: summary.nativeUnreadAliases,
  })
  useOwnerNotificationRead(deviceId, sessionId, shown, summary?.nativeOwnerNotificationUnreadCount !== undefined)
  const readTurns = useRef(turns)
  readTurns.current = turns
  const key = useRef(crypto.randomUUID())
  useEffect(() => { const id = key.current; if (!shown) publishNativeConversationVisibility(id, null); return () => publishNativeConversationVisibility(id, null) }, [shown, sessionId])
  const initial = { shown, sessionId, deviceId, visible: new Set<NativeItemId>(), atTail: false }
  const current = useRef(initial)
  if (current.current.sessionId !== sessionId || current.current.deviceId !== deviceId) current.current = initial
  current.current.shown = shown
  const { nativeInputVersion, nativeUnreadKeys, nativeUnreadAliases } = summary ?? {}
  useEffect(() => {
    if (!shown || !sessionId || (nativeInputVersion !== 1 && nativeInputVersion !== 2)) return
    let active = true
    const isActive = () => active
    let busy = false
    const flush = async () => {
      if (!active || busy || document.visibilityState === 'hidden') return
      const state = current.current
      if (!state.shown || state.sessionId !== sessionId) return
      const unread = new Set(nativeUnreadKeys)
      const itemIds = [...state.visible].filter(id => {
        const key = nativeMessageKey(id)
        return unread.has(nativeUnreadAliases?.[key] ?? key)
      }).slice(0, 500)
      if (!itemIds.length) return
      busy = true
      try {
        await writeRead({ kind: 'native', deviceId, conversationId: sessionId, itemIds })
        if (isActive()) for (const id of itemIds) state.visible.delete(id)
      } catch (error) {
        rendererLogger('session/read').warn({ sessionId, error: String(error) }, 'Visible replies could not be acknowledged')
      } finally { busy = false }
    }
    const timer = setInterval(() => { void flush() }, 500)
    return () => { active = false; clearInterval(timer) }
  }, [shown, sessionId, deviceId, nativeInputVersion, nativeUnreadKeys, nativeUnreadAliases])
  return {
    onAtBottomChange: useCallback((atTail: boolean) => { current.current.atTail = atTail }, []),
    onVisibleItems: useCallback((ids: readonly string[]) => {
      const state = current.current
      if (!state.shown) return
      if (state.sessionId) publishNativeConversationVisibility(key.current, { sessionId: state.sessionId, visible: ids, dmIds: dmMessageIdsByItem(readTurns.current()), atTail: state.atTail })
      for (const id of ids) state.visible.add(nativeItemId(id))
    }, []),
  }
}
