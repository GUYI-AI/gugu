import { useChatSummariesSelect } from '@/lib/chatSummariesBridge'
import type { TranscriptTurn } from '@gugu/session-core/acp/client'
import { dmMessageIdsByItem } from '@/components/chat/agent-dm-read'
import { publishNativeConversationVisibility } from '@/lib/nativeConversationVisibility'
import { useCallback, useEffect, useRef, type RefObject } from 'react'
import type { SessionpageSessionSummary } from '@gugu/session-core/session-record/contract'
import type { ChatView } from '@gugu/session-chat-ui'
import { nativeMessageKey } from '@gugu/session-core/session-record/native-read'
import { nativeItemId, writeRead, type NativeItemId } from '@/lib/readWriter'
import { useConversationSessionSummary } from './useConversationSessionSummary'
import { rendererLogger } from '@/lib/log'
import { useOwnerNotificationRead } from './useOwnerNotificationRead'

type Summary = Pick<SessionpageSessionSummary, 'nativeOwnerNotificationUnreadCount' | 'agent' | 'nativeInputVersion' | 'nativeUnreadKeys' | 'nativeUnreadAliases'> | undefined
type ReadTurns = () => readonly TranscriptTurn[]

type NativeReadState = {
  shown: boolean
  sessionId: string | undefined
  deviceId: string | null
  view: ChatView | null
  visible: Set<NativeItemId>
  entering: boolean
  atTail: boolean
}

function useNativeReadState(shown: boolean, sessionId: string | undefined, deviceId: string | null) {
  const current = useRef<NativeReadState>({ shown, sessionId, deviceId, view: null, visible: new Set(), entering: true, atTail: false })
  // @@@entry-open — where the reader lands is the view's own intent (the row they scrolled to, else the end); an unread
  // reply never moves them. Entering a conversation only opens the folds around its first unread (the earliest of the
  // native journal and the IM count of MCP sends, late data still counts), so a reader who scrolls there can see and
  // acknowledge it. Once each time the page is shown (replies that came in while it was hidden are folded the same way).
  if (current.current.sessionId !== sessionId || current.current.deviceId !== deviceId) {
    current.current = { shown, sessionId, deviceId, view: null, visible: new Set(), entering: true, atTail: false }
  } else if (shown && !current.current.shown) {
    current.current.entering = true
  }
  current.current.shown = shown
  return current
}

function unreadPlacementTarget(turnsNow: readonly TranscriptTurn[], summary: Summary, imFirst: string | null | undefined): string | undefined {
  const nativeFirst = summary?.nativeUnreadKeys?.[0]
  const imTargets = imFirst ? [...dmMessageIdsByItem(turnsNow)].filter(([, ids]) => ids.includes(imFirst)).map(([id]) => id) : []
  let target: string | undefined
  for (const item of turnsNow.flatMap(turn => turn.items)) {
    if (nativeFirst && (summary?.nativeUnreadAliases?.[nativeMessageKey(item.id)] ?? nativeMessageKey(item.id)) === nativeFirst) target = item.id
    else target = imTargets.find(id => id === item.id || id.startsWith(`${item.id}:`))
    if (target) break
  }
  return target
}

function useUnreadPlacement(
  current: RefObject<NativeReadState>,
  readTurns: RefObject<ReadTurns>,
  summary: Summary,
  imFirst: string | null | undefined,
  shown: boolean,
  sessionId: string | undefined,
) {
  const place = useCallback(() => {
    const state = current.current
    if (!state.entering || !state.shown || !state.view) return
    const target = unreadPlacementTarget(readTurns.current(), summary, imFirst)
    if (target && state.view.openItem(target, { preserveActivity: true })) state.entering = false
  }, [summary, imFirst, current, readTurns])
  useEffect(place, [place, shown])
  // Opening retries until the target renders, from either source, and with or without a native journal on the host.
  useEffect(() => {
    if (!shown || !sessionId) return
    const timer = setInterval(place, 500)
    return () => clearInterval(timer)
  }, [place, shown, sessionId])
  return place
}

type NativeReadJournalInputs = Pick<NonNullable<Summary>, 'nativeInputVersion' | 'nativeUnreadKeys' | 'nativeUnreadAliases'>

function visibleUnreadItems(visible: ReadonlySet<NativeItemId>, journal: NativeReadJournalInputs): NativeItemId[] {
  const unread = new Set(journal.nativeUnreadKeys ?? [])
  return [...visible].filter(id => unread.has(journal.nativeUnreadAliases?.[nativeMessageKey(id)] ?? nativeMessageKey(id)))
}

function startNativeReadFlush(
  current: RefObject<NativeReadState>,
  deviceId: string | null,
  sessionId: string,
  journal: NativeReadJournalInputs,
): () => void {
  let active = true
  let busy = false
  const flush = async () => {
    if (!active || busy || document.visibilityState === 'hidden') return
    const state = current.current
    if (!state.shown || state.sessionId !== sessionId) return
    const itemIds = visibleUnreadItems(state.visible, journal)
    if (!itemIds.length) return
    busy = true
    try {
      await writeRead({ kind: 'native', deviceId, conversationId: sessionId, itemIds: itemIds.slice(0, 500) })
      if (active) for (const id of itemIds.slice(0, 500)) state.visible.delete(id)
    } catch (error) {
      rendererLogger('session/read').warn({ sessionId, error: String(error) }, 'Visible replies could not be acknowledged')
    } finally { busy = false }
  }
  const timer = setInterval(() => { void flush() }, 500)
  return () => { active = false; clearInterval(timer) }
}

function useNativeReadFlush(
  current: RefObject<NativeReadState>,
  shown: boolean,
  deviceId: string | null,
  sessionId: string | undefined,
  journal: NativeReadJournalInputs,
) {
  const { nativeInputVersion, nativeUnreadKeys, nativeUnreadAliases } = journal
  useEffect(() => {
    if (!shown || !sessionId || (nativeInputVersion !== 1 && nativeInputVersion !== 2)) return
    return startNativeReadFlush(current, deviceId, sessionId, { nativeInputVersion, nativeUnreadKeys, nativeUnreadAliases })
  }, [shown, sessionId, deviceId, nativeInputVersion, nativeUnreadKeys, nativeUnreadAliases, current])
}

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
  const imFirst = useChatSummariesSelect((chats) => {
    if (!peerUserId) return undefined
    for (const chat of chats.values()) if (chat.peerUserId === peerUserId) return chat.firstUnread?.message_id ?? null
    return undefined
  })
  const current = useNativeReadState(shown, sessionId, deviceId)
  const place = useUnreadPlacement(current, readTurns, summary, imFirst, shown, sessionId)
  useNativeReadFlush(current, shown, deviceId, sessionId, {
    nativeInputVersion: summary?.nativeInputVersion,
    nativeUnreadKeys: summary?.nativeUnreadKeys,
    nativeUnreadAliases: summary?.nativeUnreadAliases,
  })
  return {
    onAtBottomChange: useCallback((atTail: boolean) => { current.current.atTail = atTail }, [current]),
    onReady: (view: ChatView) => { current.current.view = view; place() },
    onVisibleItems: useCallback((ids: readonly string[]) => {
      const state = current.current
      if (!state.shown) return
      if (state.sessionId) publishNativeConversationVisibility(key.current, { sessionId: state.sessionId, visible: ids, dmIds: dmMessageIdsByItem(readTurns.current()), atTail: state.atTail })
      for (const id of ids) state.visible.add(nativeItemId(id))
    }, [current, key, readTurns]),
  }
}
