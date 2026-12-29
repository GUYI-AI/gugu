// The chat store holds the one copy of a draft's @s and files (each file with its preview).
// The editor owns live text: each edit is stored at once (keepDraft) and drawn once typing pauses.
import { useCallback, useLayoutEffect, useRef, useState, useSyncExternalStore, type SetStateAction } from 'react'
import { useChatStore, type DraftAttachment, type DraftMention, type PendingAttachment } from '../../store/chatContext'
import { inferAttachmentKind } from '@gugu/core/shared/ui/attachmentModels'

export interface MentionTarget {
  userId: string
  displayName: string
}

// An empty slot reads as the same array every render.
const EMPTY_MENTIONS: DraftMention[] = []
const EMPTY_ATTACHMENTS: PendingAttachment[] = []
const DRAW_DEBOUNCE_MS = 300

export function makeDraftAttachment(file: File, id: string = crypto.randomUUID()): DraftAttachment {
  return { id, file, kind: inferAttachmentKind(file) }
}

/** Puts unsent words, @s and files in front of what a chat's draft now holds, mounted composer or not. */
export function mergeIntoDraft(store: Pick<ReturnType<typeof useChatStore>, 'writeDraft' | 'setDraftMentions' | 'setDraftAttachments'>,
  chatId: string, snapshot: { text: string; mentions: MentionTarget[]; attachments: PendingAttachment[] }): void {
  store.writeDraft(chatId, { at: 'start', text: snapshot.text })
  store.setDraftMentions(chatId, (existing) => [...snapshot.mentions, ...existing.filter((m) => !snapshot.mentions.some((r) => r.userId === m.userId))])
  store.setDraftAttachments(chatId, (existing) => [...snapshot.attachments, ...existing])
}

const applyUpdate = <T>(u: SetStateAction<T>, prev: T): T => (typeof u === 'function' ? (u as (p: T) => T)(prev) : u)

interface ChatDraft {
  /** Document edits create a new submission; failed-send rollback can retain its captured revision. */
  revisionOf: (chatId?: string | null) => object
  markEdited: (chatId?: string | null) => void
  text: string
  setText: (u: SetStateAction<string>) => void
  mentionTargets: MentionTarget[]
  setMentionTargets: (u: SetStateAction<MentionTarget[]>) => void
  attachments: PendingAttachment[]
  setAttachments: (u: SetStateAction<DraftAttachment[]>) => void
  // Empty the composer — words, @s, files, pills — as a send does before it goes. Words typed after `sent` was taken stay.
  clear: (sent?: string) => void
  // Draw the words typed last without waiting for typing to pause.
  flush: () => void
  // Put unsent words, @s and files back into a SPECIFIC chat's draft (send-failure rollback): the chat they were
  // written in, not whichever is active now — #1872.
  persistTo: (targetChatId: string, snapshot: { text: string; mentions: MentionTarget[]; attachments: PendingAttachment[] }) => void
}

/** The editor owns characters. Subscribers choose the exact text or just the shape their UI displays. */
function draftText(chatId: string | null, initial: string) {
  let value = initial
  const listeners = new Set<() => void>()
  return {
    chatId,
    read: () => value,
    shape: () => !value ? 'empty' as const : value.trim() ? 'words' as const : 'whitespace' as const,
    subscribe(listener: () => void) { listeners.add(listener); return () => { listeners.delete(listener) } },
    write(next: string) {
      if (value === next) return
      value = next
      listeners.forEach(notify => notify())
    },
  }
}

export type ChatDraftState = Omit<ChatDraft, 'text'> & { live: ReturnType<typeof draftText> }

export function useChatDraft(chatId: string | null | undefined): ChatDraft {
  const draft = useChatDraftState(chatId)
  const text = useSyncExternalStore(draft.live.subscribe, draft.live.read)
  return { ...draft, text }
}

export function useChatDraftState(chatId: string | null | undefined): ChatDraftState {
  const { drafts, draftMentions, draftAttachments, setDraft, keepDraft, writeDraft, setDraftMentions, setDraftAttachments } = useChatStore(
    'drafts', 'draftMentions', 'draftAttachments', 'setDraft', 'keepDraft', 'writeDraft', 'setDraftMentions', 'setDraftAttachments',
  )
  const key = chatId ?? null
  const storeText = key ? drafts[key] ?? '' : ''
  const mentionTargets = key ? draftMentions[key] ?? EMPTY_MENTIONS : EMPTY_MENTIONS
  const attachments = key ? draftAttachments[key] ?? EMPTY_ATTACHMENTS : EMPTY_ATTACHMENTS

  const [previous, setLive] = useState(() => draftText(key, storeText))
  const live = previous.chatId === key ? previous : draftText(key, storeText)
  if (previous !== live) setLive(live)

  // Current chat key in a ref so setters stay identity-STABLE — read the live key, don't close over it.
  const keyRef = useRef(key)
  keyRef.current = key
  const revisions = useRef(new Map<string | null, object>())
  const revisionOf = useCallback((target = keyRef.current) => {
    let revision = revisions.current.get(target)
    if (!revision) { revision = {}; revisions.current.set(target, revision) }
    return revision
  }, [])
  const edited = useCallback((target = keyRef.current) => { revisions.current.set(target, {}) }, [])

  // The chat whose words are stored but not yet drawn.
  const undrawn = useRef<string | null>(null)
  const drawTimer = useRef<ReturnType<typeof setTimeout>>(undefined)
  const flush = useCallback(() => {
    clearTimeout(drawTimer.current)
    if (undrawn.current) setDraft(undrawn.current, text => text)
    undrawn.current = null
  }, [setDraft])
  // Leaving a chat, or the composer going away, draws its last words.
  useLayoutEffect(() => flush, [key, flush])

  const setText = useCallback((u: SetStateAction<string>) => {
    edited()
    const next = applyUpdate(u, live.read())
    live.write(next)
    if (!keyRef.current) return
    keepDraft(keyRef.current, next)
    undrawn.current = keyRef.current
    clearTimeout(drawTimer.current)
    drawTimer.current = setTimeout(flush, DRAW_DEBOUNCE_MS)
  }, [edited, keepDraft, live, flush])

  const setMentionTargets = useCallback((u: SetStateAction<MentionTarget[]>) => {
    edited()
    if (keyRef.current) setDraftMentions(keyRef.current, u)
  }, [edited, setDraftMentions])

  const setAttachments = useCallback((u: SetStateAction<DraftAttachment[]>) => {
    edited()
    if (keyRef.current) setDraftAttachments(keyRef.current, u)
  }, [edited, setDraftAttachments])

  // 合并进那条会话的草稿槽,❌ 整段覆盖:发送在途时用户可能已切回那条会话打了新草稿(与同会话回滚同一规矩)。
  // 合并用的是**写入那一刻**的槽位(函数式更新):persistTo 被发送时的闭包捕获,调用它时这个输入框可能早已卸掉。
  const persistTo = useCallback<ChatDraft['persistTo']>((targetChatId, snapshot) => {
    edited(targetChatId)
    mergeIntoDraft({ writeDraft, setDraftMentions, setDraftAttachments }, targetChatId, snapshot)
  }, [writeDraft, setDraftMentions, setDraftAttachments, edited])

  const clear = useCallback((sent = '') => {
    // This key and these picks belong to the submitted draft.
    writeDraft(key, { clearIf: sent, preserveSuffix: true })
    if (!key) return
    edited(key)
    if (mentionTargets.length) setDraftMentions(key, current => current.filter(m => !mentionTargets.includes(m)))
    if (attachments.length) setDraftAttachments(key, current => current.filter(file => !attachments.some(submitted => submitted.id === file.id)))
    flush()
  }, [key, writeDraft, mentionTargets, attachments, flush, edited, setDraftMentions, setDraftAttachments])

  return { revisionOf, markEdited: edited, live, setText, mentionTargets, setMentionTargets, attachments, setAttachments, clear, persistTo, flush }
}
