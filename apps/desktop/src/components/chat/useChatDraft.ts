// The editor owns live text; this hook stores each edit at once (keepDraft) and mirrors it into the chat store on a debounce.
// Mentions and queued files also retain their existing store synchronization and runtime previews.
import { useCallback, useEffect, useLayoutEffect, useRef, useState, useSyncExternalStore, type SetStateAction } from 'react'
import { useChatStore, type DraftAttachment, type DraftMention } from '../../store/chatContext'
import { acquireFilePreview } from '../../lib/imagePreview'
import { inferAttachmentKind, type AttachmentKind } from '@gugu/core/shared/ui/attachmentModels'
import { isRenderableImage } from '@gugu/core/shared/imageMime.mjs'

export interface MentionTarget {
  userId: string
  displayName: string
}

export interface PendingAttachment extends DraftAttachment {
  previewUrl: string | null
  preview?: ReturnType<typeof acquireFilePreview>
}

// Stable empty singletons — the sync effect skips a dimension by reference-equality, so an empty store slot
// must resolve to the SAME array each run (a fresh `?? []` literal would defeat the skip → re-render churn).
const EMPTY_MENTIONS: DraftMention[] = []
const EMPTY_ATTACHMENTS: DraftAttachment[] = []
const PERSIST_DEBOUNCE_MS = 300

export function revokeAttachmentPreviewUrls(attachments: Pick<PendingAttachment, 'preview'>[]): void {
  attachments.forEach((attachment) => {
    attachment.preview?.release()
  })
}

// Picking, restoring and rolling back a draft all acquire a holder of the selected file's preview.
export function withPreviewUrl<T extends { file: File; kind: AttachmentKind; photo?: DraftAttachment['photo'] }>(attachment: T) {
  // heic/tiff 也是图,但 Chromium 画不出来:只给画得出的图铸预览,其余显示文件图标而不是一张坏图。
  // A photo is shown, and edited, from its own pixels, whichever of its two versions is sent.
  const picture = attachment.kind === 'image' && [attachment.photo?.original, attachment.file].find(file => file && isRenderableImage(file.name, file.type))
  const preview = picture ? acquireFilePreview(picture) : undefined
  return { ...attachment, preview, previewUrl: preview?.url ?? null }
}

// A stored draft owns the selected File. Only its mounted presentations hold display resources.
function toDraftAttachments(attachments: PendingAttachment[]): DraftAttachment[] {
  return attachments.map(({ previewUrl: _previewUrl, preview: _preview, ...draft }) => draft)
}

export function makePendingAttachment(file: File, id: string = crypto.randomUUID()): PendingAttachment {
  return withPreviewUrl({ id, file, kind: inferAttachmentKind(file) })
}

/** Puts unsent words, @s and files in front of what a chat's draft now holds, mounted composer or not. */
export function mergeIntoDraft(store: Pick<ReturnType<typeof useChatStore>, 'writeDraft' | 'setDraftMentions' | 'setDraftAttachments'>,
  chatId: string, snapshot: { text: string; mentions: MentionTarget[]; attachments: PendingAttachment[] }): void {
  store.writeDraft(chatId, { at: 'start', text: snapshot.text })
  store.setDraftMentions(chatId, (existing) => [...snapshot.mentions, ...existing.filter((m) => !snapshot.mentions.some((r) => r.userId === m.userId))])
  store.setDraftAttachments(chatId, (existing) => [...toDraftAttachments(snapshot.attachments), ...existing])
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
  setAttachments: (u: SetStateAction<PendingAttachment[]>) => void
  // Empty the composer — words, @s, files, pills — as a send does before it goes. Words typed after `sent` was taken stay.
  clear: (sent?: string) => void
  // Flush the current mirror to the active chat synchronously. Sends use this
  // after their optimistic clear so a transient unmount cannot resurrect the
  // pre-send draft before the debounce timer fires.
  flush: () => void
  // Persist a draft snapshot straight into a SPECIFIC chat's store slot (the send-failure rollback when the
  // user has already switched away: restore into the ORIGINAL chat, not the now-active one — #1872).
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
  const storeMentions = key ? draftMentions[key] ?? EMPTY_MENTIONS : EMPTY_MENTIONS
  const storeAtt = key ? draftAttachments[key] ?? EMPTY_ATTACHMENTS : EMPTY_ATTACHMENTS
  const observedStore = useRef({ mentions: storeMentions, attachments: storeAtt })

  // Editor updates supply text; runtime attachment previews stay local.
  const [previous, setLive] = useState(() => draftText(key, storeText))
  const live = previous.chatId === key ? previous : draftText(key, storeText)
  if (previous !== live) setLive(live)
  const [mentionTargets, setMentionsState] = useState<MentionTarget[]>([])
  const [attachments, setAttachmentsState] = useState<PendingAttachment[]>([])

  // Always-current mirror values (avoid stale closures + side-effects inside setState updaters).
  const mentionsRef = useRef(mentionTargets)
  const attachmentsRef = useRef(attachments)
  // Current chat key in a ref so setters/flush stay identity-STABLE — read the live key, don't close over it.
  const keyRef = useRef(key)
  keyRef.current = key
  const revisions = useRef(new Map<string | null, object>())
  const revisionOf = useCallback((target = keyRef.current) => {
    let revision = revisions.current.get(target)
    if (!revision) { revision = {}; revisions.current.set(target, revision) }
    return revision
  }, [])
  const edited = useCallback((target = keyRef.current) => { revisions.current.set(target, {}) }, [])

  // Latest editor snapshot and reconciled metadata, persisted on debounce/switch/unmount.
  const synced = useRef<{ chatId: string | null; text: string; mentions: DraftMention[]; attachments: DraftAttachment[] }>({
    chatId: null,
    text: '',
    mentions: EMPTY_MENTIONS,
    attachments: EMPTY_ATTACHMENTS,
  })

  // @@@own-write-echo - the store draws a write later than it is made, and the mirror may have moved on by then (a
  // choice tapped, a photo removed). The hook's own arrays coming back are not another writer's: taking them as one undid
  // that change and revoked the preview addresses in use. The shared empties stay out: they also mean a dropped slot.
  const ownWrites = useRef(new WeakSet<object>())
  const wrote = useCallback((value: DraftMention[] | DraftAttachment[]) => {
    if (value !== EMPTY_MENTIONS && value !== EMPTY_ATTACHMENTS) ownWrites.current.add(value)
  }, [])

  // ── Debounced persistence: flush the reconciled snapshot to the store slot after typing pauses ──────────
  const flushTimer = useRef<ReturnType<typeof setTimeout> | null>(null)
  const flushTo = useCallback((targetKey: string) => {
    const s = synced.current
    setDraft(targetKey, s.text)
    wrote(s.mentions)
    wrote(s.attachments)
    setDraftMentions(targetKey, s.mentions)
    setDraftAttachments(targetKey, s.attachments)
  }, [setDraft, setDraftMentions, setDraftAttachments, wrote])
  const cancelFlush = useCallback(() => {
    if (flushTimer.current) { clearTimeout(flushTimer.current); flushTimer.current = null }
  }, [])
  const scheduleFlush = useCallback(() => {
    if (!keyRef.current) return
    cancelFlush()
    flushTimer.current = setTimeout(() => {
      flushTimer.current = null
      if (keyRef.current) flushTo(keyRef.current)
    }, PERSIST_DEBOUNCE_MS)
  }, [cancelFlush, flushTo])

  const setText = useCallback((u: SetStateAction<string>) => {
    edited()
    const next = applyUpdate(u, live.read())
    live.write(next)
    if (keyRef.current) { synced.current.text = next; keepDraft(keyRef.current, { text: next }); scheduleFlush() }
  }, [scheduleFlush, edited, keepDraft, live])

  const setMentionTargets = useCallback((u: SetStateAction<MentionTarget[]>) => {
    edited()
    const next = applyUpdate(u, mentionsRef.current)
    mentionsRef.current = next
    setMentionsState(next)
    if (keyRef.current) { synced.current.mentions = next; wrote(next); keepDraft(keyRef.current, { mentions: next }); scheduleFlush() }
  }, [scheduleFlush, edited, keepDraft, wrote])

  const setAttachments = useCallback((u: SetStateAction<PendingAttachment[]>) => {
    edited()
    const next = applyUpdate(u, attachmentsRef.current)
    attachmentsRef.current = next
    setAttachmentsState(next)
    if (keyRef.current) { synced.current.attachments = toDraftAttachments(next); scheduleFlush() }
  }, [scheduleFlush, edited])

  // 合并进那条会话的草稿槽,❌ 整段覆盖:发送在途时用户可能已切回那条会话打了新草稿(与同会话回滚同一规矩)。
  // 合并用的是**写入那一刻**的槽位(函数式更新):persistTo 被发送时的闭包捕获,调用它时这个输入框可能早已卸掉。
  const persistTo = useCallback<ChatDraft['persistTo']>((targetChatId, snapshot) => {
    edited(targetChatId)
    mergeIntoDraft({ writeDraft, setDraftMentions, setDraftAttachments }, targetChatId, snapshot)
  }, [writeDraft, setDraftMentions, setDraftAttachments, edited])
  // 读的是**结算那一刻**的槽位(ref),不是发起发送那次渲染里的值。
  const storedRef = useRef({ draftMentions, draftAttachments })
  storedRef.current = { draftMentions, draftAttachments }

  const flush = useCallback(() => {
    if (!flushTimer.current) return
    cancelFlush()
    const targetKey = keyRef.current
    if (targetKey) flushTo(targetKey)
  }, [cancelFlush, flushTo])

  const clear = useCallback((sent = '') => {
    // This key and these picks belong to the submitted draft.
    writeDraft(key, { clearIf: sent, preserveSuffix: true })
    const unsentMention = (m: DraftMention) => !mentionTargets.includes(m)
    const unsentFile = (file: DraftAttachment) => !attachments.some(submitted => submitted.id === file.id)
    if (keyRef.current === key) {
      if (mentionTargets.length) setMentionTargets(current => current.filter(unsentMention))
      if (attachments.length) setAttachments(current => current.filter(unsentFile))
      flush()
    } else if (key) {
      edited(key)
      const stored = storedRef.current
      if (mentionTargets.length) setDraftMentions(key, (stored.draftMentions[key] ?? []).filter(unsentMention))
      if (attachments.length) setDraftAttachments(key, (stored.draftAttachments[key] ?? []).filter(unsentFile))
    }
  }, [key, writeDraft, mentionTargets, attachments, setMentionTargets, setAttachments, flush, edited, setDraftMentions, setDraftAttachments])

  // Switch the persistence mirror before the new editor hydrates. External text writes use writeDraft.
  useLayoutEffect(() => {
    if (!key) return
    const s = synced.current
    const previous = observedStore.current
    observedStore.current = { mentions: storeMentions, attachments: storeAtt }

    if (s.chatId !== key) {
      // Chat switch: flush the outgoing chat's un-persisted edits (don't lose a sub-debounce draft), then load.
      if (s.chatId) { cancelFlush(); flushTo(s.chatId) }
      revokeAttachmentPreviewUrls(attachmentsRef.current)
      const rehydrated = storeAtt.map(withPreviewUrl)
      mentionsRef.current = storeMentions; setMentionsState(storeMentions)
      attachmentsRef.current = rehydrated; setAttachmentsState(rehydrated)
      s.chatId = key; s.text = storeText; s.mentions = storeMentions; s.attachments = storeAtt
      return
    }

    // Another composer can write another slot while this one still has unsaved words. Only a change
    // to this exact stored dimension is external; a different chat or an attachment update must not erase typing.
    if (storeMentions !== previous.mentions && !ownWrites.current.has(storeMentions)) { mentionsRef.current = storeMentions; setMentionsState(storeMentions); s.mentions = storeMentions }
    if (storeAtt !== previous.attachments && !ownWrites.current.has(storeAtt)) {
      revokeAttachmentPreviewUrls(attachmentsRef.current)
      const rehydrated = storeAtt.map(withPreviewUrl)
      attachmentsRef.current = rehydrated; setAttachmentsState(rehydrated); s.attachments = storeAtt
    }
  }, [key, storeText, storeMentions, storeAtt, cancelFlush, flushTo])

  // On unmount: flush any pending edit so a close-and-reopen keeps the draft, revoke the mirror's blob URLs,
  // and reset the synced chat marker so a StrictMode remount (refs survive) re-hydrates fresh preview URLs
  // instead of reusing the ones the cleanup just revoked (broken-thumbnail otherwise).
  useEffect(() => () => {
    if (flushTimer.current) { clearTimeout(flushTimer.current); flushTimer.current = null; if (keyRef.current) flushTo(keyRef.current) }
    revokeAttachmentPreviewUrls(attachmentsRef.current)
    synced.current.chatId = null
  }, [flushTo])

  return { revisionOf, markEdited: edited, live, setText, mentionTargets, setMentionTargets, attachments, setAttachments, clear, persistTo, flush }
}
