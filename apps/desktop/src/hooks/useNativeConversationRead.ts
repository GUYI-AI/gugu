import { agentChatOf, useChatSummariesSelect } from '@/lib/chatSummariesBridge'
import type { TranscriptTurn } from '@gugu/session-core/acp/client'
import { dmMessageIdsByItem } from '@/components/chat/agent-dm-read'
import { publishNativeConversationVisibility } from '@/lib/nativeConversationVisibility'
import { useCallback, useEffect, useRef } from 'react'
import type { ChatView } from '@gugu/session-chat-ui'
import { nativeMessageKey } from '@gugu/session-core/session-record/native-read'
import { nativeItemId, writeRead, type NativeItemId } from '@/lib/readWriter'
import { useConversationSessionSummary } from './useConversationSessionSummary'
import { rendererLogger } from '@/lib/log'
import { useOwnerNotificationRead } from './useOwnerNotificationRead'

const UNREAD_PLACEMENT_RETRY_MS = 500

/** Desktop and phone share one journal; explicit owner notifications also acknowledge the opening snapshot. */
export function useNativeConversationRead(deviceId: string | null, sessionId: string | undefined, shown: boolean, turns: () => readonly TranscriptTurn[]) {
  const summary = useConversationSessionSummary(sessionId, deviceId, (summary) => summary && {
    nativeOwnerNotificationUnreadCount: summary.nativeOwnerNotificationUnreadCount, agent: summary.agent, nativeInputVersion: summary.nativeInputVersion,
    nativeUnreadKeys: summary.nativeUnreadKeys, nativeUnreadAliases: summary.nativeUnreadAliases,
  })
  useOwnerNotificationRead(deviceId, sessionId, shown, summary?.nativeOwnerNotificationUnreadCount !== undefined)
  const readTurns = useRef(turns)
  readTurns.current = turns
  const key = useRef(crypto.randomUUID())
  useEffect(() => { const id = key.current; if (!shown) publishNativeConversationVisibility(id, null); return () => publishNativeConversationVisibility(id, null) }, [shown, sessionId])
  const peerUserId = summary?.agent?.userId
  const imFirst = useChatSummariesSelect(() => {
    if (!peerUserId) return undefined
    const chat = agentChatOf(peerUserId)
    return chat ? chat.summary.firstUnread?.message_id ?? null : undefined
  })
  const initial = { shown, sessionId, deviceId, view: null as ChatView | null, visible: new Set<NativeItemId>(), entering: true, atTail: false }
  const current = useRef(initial)
  // @@@entry-open — unfold the first unread on each entry while preserving the reader's chosen scroll position.
  if (current.current.sessionId !== sessionId || current.current.deviceId !== deviceId) current.current = initial
  else if (shown && !current.current.shown) current.current.entering = true
  current.current.shown = shown
  const place = useCallback(() => {
    const state = current.current
    if (!state.entering || !state.shown || !state.view) return
    const turnsNow = readTurns.current()
    const nativeFirst = summary?.nativeUnreadKeys?.[0]
    const imTargets = imFirst ? [...dmMessageIdsByItem(turnsNow)].filter(([, ids]) => ids.includes(imFirst)).map(([id]) => id) : []
    for (const { id } of turnsNow.flatMap(turn => turn.items)) {
      const target = nativeFirst && (summary?.nativeUnreadAliases?.[nativeMessageKey(id)] ?? nativeMessageKey(id)) === nativeFirst ? id : imTargets.find(imId => imId === id || imId.startsWith(`${id}:`))
      if (!target) continue
      if (state.view.openItem(target, { preserveActivity: true })) state.entering = false
      return
    }
  }, [summary, imFirst])
  useEffect(place, [place, shown])
  // Opening retries until the target renders, from either source, and with or without a native journal on the host.
  useEffect(() => {
    if (!shown || !sessionId) return
    const timer = setInterval(place, UNREAD_PLACEMENT_RETRY_MS)
    return () => clearInterval(timer)
  }, [place, shown, sessionId])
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
    onReady: (view: ChatView) => { current.current.view = view; place() },
    onVisibleItems: useCallback((ids: readonly string[]) => {
      const state = current.current
      if (!state.shown) return
      if (state.sessionId) publishNativeConversationVisibility(key.current, { sessionId: state.sessionId, visible: ids, dmIds: dmMessageIdsByItem(readTurns.current()), atTail: state.atTail })
      for (const id of ids) state.visible.add(nativeItemId(id))
    }, []),
  }
}
