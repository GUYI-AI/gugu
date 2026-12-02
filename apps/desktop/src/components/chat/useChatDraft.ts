// The editor owns live text; this hook stores each edit at once (keepDraft) and mirrors it into the chat store on a debounce.
// Mentions and queued files also retain their existing store synchronization and runtime previews.
import { useCallback, useEffect, useLayoutEffect, useRef, useState, type RefObject, type SetStateAction } from 'react'
import { useChatStore, type DraftAttachment, type DraftMention } from '../../store/chatContext'
import { inferAttachmentKind, type AttachmentKind } from '@gugu/core/shared/ui/attachmentModels'
import { isRenderableImage } from '@gugu/core/shared/imageMime.mjs'

export interface MentionTarget {
  userId: string
  displayName: string
}

export interface PendingAttachment extends DraftAttachment {
  previewUrl: string | null
}

// Stable empty singletons — the sync effect skips a dimension by reference-equality, so an empty store slot
// must resolve to the SAME array each run (a fresh `?? []` literal would defeat the skip → re-render churn).
const EMPTY_MENTIONS: DraftMention[] = []
const EMPTY_ATTACHMENTS: DraftAttachment[] = []
const PERSIST_DEBOUNCE_MS = 300

export function revokeAttachmentPreviewUrls(attachments: Pick<PendingAttachment, 'previewUrl'>[]): void {
  attachments.forEach((attachment) => {
    if (attachment.previewUrl) URL.revokeObjectURL(attachment.previewUrl)
  })
}

// Mint a fresh image preview URL for an attachment (null for non-images). Single source of truth for the
// "image ⇒ blob URL" rule, shared by the file-picker queue, the draft-restore path, and the send-failure
// rollback — the caller owns revoking the URL it gets back.
export function withPreviewUrl<T extends { file: File; kind: AttachmentKind }>(attachment: T): T & { previewUrl: string | null } {
  // heic/tiff 也是图,但 Chromium 画不出来:只给画得出的图铸预览,其余显示文件图标而不是一张坏图。
  const renderable = attachment.kind === 'image' && isRenderableImage(attachment.file.name, attachment.file.type)
  return { ...attachment, previewUrl: renderable ? URL.createObjectURL(attachment.file) : null }
}

// Strip the transient blob previewUrl before persisting to the per-chat draft store; the preview URL is
// regenerated on restore.
function toDraftAttachments(attachments: PendingAttachment[]): DraftAttachment[] {
  return attachments.map(({ previewUrl: _previewUrl, ...draft }) => draft)
}

// Rehydrate stored draft attachments into live composer attachments, regenerating each image's preview URL.
function fromDraftAttachments(drafts: DraftAttachment[]): PendingAttachment[] {
  return drafts.map(withPreviewUrl)
}

export function makePendingAttachment(file: File, id: string = crypto.randomUUID()): PendingAttachment {
  return withPreviewUrl({ id, file, kind: inferAttachmentKind(file) })
}

const applyUpdate = <T>(u: SetStateAction<T>, prev: T): T => (typeof u === 'function' ? (u as (p: T) => T)(prev) : u)

export interface ChatDraft {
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

interface DraftSnapshot {
  chatId: string | null
  text: string
  mentions: DraftMention[]
  attachments: DraftAttachment[]
}

function useDraftRevisions(keyRef: RefObject<string | null>) {
  const revisions = useRef(new Map<string | null, object>())
  const revisionOf = useCallback((target = keyRef.current) => {
    let revision = revisions.current.get(target)
    if (!revision) { revision = {}; revisions.current.set(target, revision) }
    return revision
  }, [keyRef])
  const edited = useCallback((target = keyRef.current) => { revisions.current.set(target, {}) }, [keyRef])
  return { revisionOf, edited }
}

function useChatDraftPersistence(
  keyRef: RefObject<string | null>,
  synced: RefObject<DraftSnapshot>,
  setDraft: (key: string, text: string) => void,
  setDraftMentions: (key: string, mentions: DraftMention[]) => void,
  setDraftAttachments: (key: string, attachments: DraftAttachment[]) => void,
) {
  // ── Debounced persistence: flush the reconciled snapshot to the store slot after typing pauses ──────────
  const flushTimer = useRef<ReturnType<typeof setTimeout> | null>(null)
  const flushTo = useCallback((targetKey: string) => {
    const s = synced.current
    setDraft(targetKey, s.text)
    setDraftMentions(targetKey, s.mentions)
    setDraftAttachments(targetKey, s.attachments)
  }, [synced, setDraft, setDraftMentions, setDraftAttachments])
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
  }, [keyRef, cancelFlush, flushTo])
  return { flushTimer, flushTo, cancelFlush, scheduleFlush }
}

function useRestoreDraft(
  draftMentions: Record<string, DraftMention[]>,
  draftAttachments: Record<string, DraftAttachment[]>,
  edited: ChatDraft['markEdited'],
  writeDraft: ReturnType<typeof useChatStore<'writeDraft'>>['writeDraft'],
  setDraftMentions: (key: string, mentions: DraftMention[]) => void,
  setDraftAttachments: (key: string, attachments: DraftAttachment[]) => void,
): ChatDraft['persistTo'] {
  // 合并进那条会话的草稿槽,❌ 整段覆盖:发送在途时用户可能已切回那条会话打了新草稿(与同会话回滚同一规矩)。
  // 读的是**结算那一刻**的槽位(ref):persistTo 被发送时的闭包捕获,闭包里的值早就旧了。
  const storedRef = useRef({ draftMentions, draftAttachments })
  storedRef.current = { draftMentions, draftAttachments }
  return useCallback((targetChatId: string, snapshot: Parameters<ChatDraft['persistTo']>[1]) => {
    edited(targetChatId)
    const stored = storedRef.current
    const existingMentions = stored.draftMentions[targetChatId] ?? []
    writeDraft(targetChatId, { at: 'start', text: snapshot.text })
    setDraftMentions(targetChatId, [...snapshot.mentions, ...existingMentions.filter((m) => !snapshot.mentions.some((r) => r.userId === m.userId))])
    setDraftAttachments(targetChatId, [...toDraftAttachments(snapshot.attachments), ...(stored.draftAttachments[targetChatId] ?? [])])
  }, [writeDraft, setDraftMentions, setDraftAttachments, edited])
}

function syncDraftMetadata({
  key, storeText, storeMentions, storeAtt, synced, observedStore, cancelFlush, flushTo,
  textRef, setTextState, mentionsRef, setMentionsState, attachmentsRef, setAttachmentsState,
}: {
  key: string | null
  storeText: string
  storeMentions: DraftMention[]
  storeAtt: DraftAttachment[]
  synced: RefObject<DraftSnapshot>
  observedStore: RefObject<Pick<DraftSnapshot, 'mentions' | 'attachments'>>
  cancelFlush: () => void
  flushTo: (key: string) => void
  textRef: RefObject<string>
  setTextState: (text: string) => void
  mentionsRef: RefObject<MentionTarget[]>
  setMentionsState: (mentions: MentionTarget[]) => void
  attachmentsRef: RefObject<PendingAttachment[]>
  setAttachmentsState: (attachments: PendingAttachment[]) => void
}) {
  if (!key) return
  const s = synced.current
  const previous = observedStore.current
  observedStore.current = { mentions: storeMentions, attachments: storeAtt }

  if (s.chatId !== key) {
    // Chat switch: flush the outgoing chat's un-persisted edits (don't lose a sub-debounce draft), then load.
    if (s.chatId) { cancelFlush(); flushTo(s.chatId) }
    revokeAttachmentPreviewUrls(attachmentsRef.current)
    const rehydrated = fromDraftAttachments(storeAtt)
    textRef.current = storeText; setTextState(storeText)
    mentionsRef.current = storeMentions; setMentionsState(storeMentions)
    attachmentsRef.current = rehydrated; setAttachmentsState(rehydrated)
    s.chatId = key; s.text = storeText; s.mentions = storeMentions; s.attachments = storeAtt
    return
  }

  // Another composer can write another slot while this one still has unsaved words. Only a change
  // to this exact stored dimension is external; a different chat or an attachment update must not erase typing.
  if (storeMentions !== previous.mentions && storeMentions !== s.mentions) { mentionsRef.current = storeMentions; setMentionsState(storeMentions); s.mentions = storeMentions }
  if (storeAtt !== previous.attachments && storeAtt !== s.attachments) {
    revokeAttachmentPreviewUrls(attachmentsRef.current)
    const rehydrated = fromDraftAttachments(storeAtt)
    attachmentsRef.current = rehydrated; setAttachmentsState(rehydrated); s.attachments = storeAtt
  }
}

export function useChatDraft(chatId: string | null | undefined): ChatDraft {
  const { drafts, draftMentions, draftAttachments, setDraft, keepDraft, writeDraft, setDraftMentions, setDraftAttachments } = useChatStore(
    'drafts', 'draftMentions', 'draftAttachments', 'setDraft', 'keepDraft', 'writeDraft', 'setDraftMentions', 'setDraftAttachments',
  )
  const key = chatId ?? null
  const storeText = key ? drafts[key] ?? '' : ''
  const storeMentions = key ? draftMentions[key] ?? EMPTY_MENTIONS : EMPTY_MENTIONS
  const storeAtt = key ? draftAttachments[key] ?? EMPTY_ATTACHMENTS : EMPTY_ATTACHMENTS
  const observedStore = useRef({ mentions: storeMentions, attachments: storeAtt })

  // Editor updates supply text; runtime attachment previews stay local.
  const [text, setTextState] = useState('')
  const [mentionTargets, setMentionsState] = useState<MentionTarget[]>([])
  const [attachments, setAttachmentsState] = useState<PendingAttachment[]>([])

  // Always-current mirror values (avoid stale closures + side-effects inside setState updaters).
  const textRef = useRef(text)
  const mentionsRef = useRef(mentionTargets)
  const attachmentsRef = useRef(attachments)
  // Current chat key in a ref so setters/flush stay identity-STABLE — read the live key, don't close over it.
  const keyRef = useRef(key)
  keyRef.current = key
  const { revisionOf, edited } = useDraftRevisions(keyRef)

  // Latest editor snapshot and reconciled metadata, persisted on debounce/switch/unmount.
  const synced = useRef<DraftSnapshot>({
    chatId: null,
    text: '',
    mentions: EMPTY_MENTIONS,
    attachments: EMPTY_ATTACHMENTS,
  })

  const { flushTimer, flushTo, cancelFlush, scheduleFlush } = useChatDraftPersistence(
    keyRef, synced, setDraft, setDraftMentions, setDraftAttachments,
  )

  const setText = useCallback((u: SetStateAction<string>) => {
    edited()
    const next = applyUpdate(u, textRef.current)
    textRef.current = next
    setTextState(next)
    if (keyRef.current) { synced.current.text = next; keepDraft(keyRef.current, { text: next }); scheduleFlush() }
  }, [scheduleFlush, edited, keepDraft])

  const setMentionTargets = useCallback((u: SetStateAction<MentionTarget[]>) => {
    edited()
    const next = applyUpdate(u, mentionsRef.current)
    mentionsRef.current = next
    setMentionsState(next)
    if (keyRef.current) { synced.current.mentions = next; keepDraft(keyRef.current, { mentions: next }); scheduleFlush() }
  }, [scheduleFlush, edited, keepDraft])

  const setAttachments = useCallback((u: SetStateAction<PendingAttachment[]>) => {
    edited()
    const next = applyUpdate(u, attachmentsRef.current)
    attachmentsRef.current = next
    setAttachmentsState(next)
    if (keyRef.current) { synced.current.attachments = toDraftAttachments(next); scheduleFlush() }
  }, [scheduleFlush, edited])

  const persistTo = useRestoreDraft(
    draftMentions, draftAttachments, edited, writeDraft, setDraftMentions, setDraftAttachments,
  )

  const flush = useCallback(() => {
    if (!flushTimer.current) return
    cancelFlush()
    const targetKey = keyRef.current
    if (targetKey) flushTo(targetKey)
  }, [cancelFlush, flushTo, flushTimer])

  const clear = useCallback((sent?: string) => {
    const live = textRef.current.trim()
    writeDraft(keyRef.current, sent && live.startsWith(sent) ? live.slice(sent.length).trim() : '')
    setMentionTargets([])
    setAttachments([])
  }, [writeDraft, setMentionTargets, setAttachments])

  // Switch the persistence mirror before the new editor hydrates. External text writes use writeDraft.
  useLayoutEffect(() => {
    syncDraftMetadata({ key, storeText, storeMentions, storeAtt, synced, observedStore, cancelFlush, flushTo,
      textRef, setTextState, mentionsRef, setMentionsState, attachmentsRef, setAttachmentsState })
  }, [key, storeText, storeMentions, storeAtt, cancelFlush, flushTo])

  // On unmount: flush any pending edit so a close-and-reopen keeps the draft, revoke the mirror's blob URLs,
  // and reset the synced chat marker so a StrictMode remount (refs survive) re-hydrates fresh preview URLs
  // instead of reusing the ones the cleanup just revoked (broken-thumbnail otherwise).
  useEffect(() => () => {
    if (flushTimer.current) { clearTimeout(flushTimer.current); flushTimer.current = null; if (keyRef.current) flushTo(keyRef.current) }
    revokeAttachmentPreviewUrls(attachmentsRef.current)
    synced.current.chatId = null
  }, [flushTo, flushTimer])

  return { revisionOf, markEdited: edited, text: key && synced.current.chatId !== key ? storeText : text, setText, mentionTargets, setMentionTargets, attachments, setAttachments, clear, persistTo, flush }
}
