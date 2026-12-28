import type { TurnAnnotation } from '@gugu/session-core/acp/client'
import type { AppForwardFilesDetail } from '../session/shared/extensions/app-runtime-protocol'
import type { CreateTopicInput, CreatedTopic } from '../lib/topics'
import type { UnreadLocatorCommit } from '../lib/chatUnreadLocatorWindow'
import type { ChatConversationAccess } from './useChatConversation'
import type { HistoryWindow } from './chatHistoryWindow'
import type { ShellChatList } from '../lib/shellTab'
import { createContext, createElement, useCallback, useContext, useEffect, useLayoutEffect, useMemo, useRef, useState, type ReactNode, type SetStateAction } from 'react'
import type { ChatItem, MessageItem, NotificationLevel } from '@gugu/core/shared/types/chat'
import type { AttachmentKind } from '@gugu/core/shared/ui/attachmentModels'
import { isRenderableImage } from '@gugu/core/shared/imageMime.mjs'
import { acquireFilePreview } from '../lib/imagePreview'
import type { AccountImRepository } from '../lib/imRepository'
import type { Identity, Profile } from '../lib/displayIdentity'
import type { CapturedUnreadEntry, ConversationOpening } from '../lib/chatUnreadLocator'
import type { AccountRevisionEvent } from '../lib/account/accountEvents'
import type { Named } from '../lib/sync/accountList'
import type { AccountRevisionListener, AccountRevisionResync } from '../lib/account/accountLog'
import { createDraftWriter } from './chatDraftWrites'
import { readChatDrafts, writeChatDraft, type DraftRecord } from './chatDraftStorage'
import { forgetConversation } from '../lib/viewStateTable'
import type { ChatMessageComposerProps } from '../components/chat/chatComposerModels'
export { appendToDraft } from './chatDraftWrites'
import { isDeepEqual } from '@gugu/session-shared'
import { createSelectStore, sameShallow, useSelect, type SelectStore } from '../lib/selectStore'

// @@@at-mention-draft (#4304/#951) - the @-mention targets a composer had selected, persisted per-chat
// alongside the draft TEXT so save/restore round-trips the mention→userId mapping. Without this, switching
// chats and back left the draft text "@name" but lost mentionTargets → send's toUserIds=[] → the mention
// degraded to plain text. Parallel map so the text-only draft API is untouched.
export type DraftMention = { userId: string; displayName: string }

// @@@draft-attachment (#1872) - a composer's QUEUED (not-yet-sent) attachments, persisted per-chat
// alongside the draft TEXT so save/restore round-trips them too. Without this the pending attachments
// were InputArea-local state that never learned about a chat switch: they leaked into the next chat's
// composer (composer stays mounted) or silently vanished (composer remounts) while the text — which IS
// in the store — restored correctly. A DraftAttachment is the data (id/file/kind, a phone photo's two versions and
// the choice between them); the store holds a file's preview for as long as it is in a draft.
/** A picked phone photo: its own bytes, the smaller copy (`compressed`, once `compressing` is done) and which of the two is sent. */
export type DraftPhoto = { original: File; compressing: Promise<File>; compressed?: File; asOriginal: boolean }

/** `readOnly`: sent as a file nobody can change (the chip's 「只读」 toggle; decided only when it is sent). */
export type DraftAttachment = { id: string; file: File; kind: AttachmentKind; recentPhotoId?: string; photo?: DraftPhoto; readOnly?: boolean
  /** The one member it may be sent to: an annotation of a whisper's image. */
  onlyTo?: string }
export type PendingAttachment = DraftAttachment & { previewUrl: string | null; preview?: ReturnType<typeof acquireFilePreview> }

export function revokeAttachmentPreviewUrls(attachments: Pick<PendingAttachment, 'preview'>[]): void {
  attachments.forEach(attachment => attachment.preview?.release())
}

// A draft holding a file, and a send carrying it, each acquire their own holder of its preview.
export function withPreviewUrl(attachment: DraftAttachment): PendingAttachment {
  // heic/tiff 也是图,但 Chromium 画不出来:只给画得出的图铸预览,其余显示文件图标而不是一张坏图。
  // A photo is shown, and edited, from its own pixels, whichever of its two versions is sent.
  const picture = attachment.kind === 'image' && [attachment.photo?.original, attachment.file].find(file => file && isRenderableImage(file.name, file.type))
  const preview = picture ? acquireFilePreview(picture) : undefined
  return { ...attachment, preview, previewUrl: preview?.url ?? null }
}
export type DraftQuote = NonNullable<ChatMessageComposerProps['quoteContent']>
export type DraftAudience = { quote?: DraftQuote; whisper?: string }

export type SendMessageOptions = {
  submittedAt?: number
  toUserIds?: string[] | null
  replyToMessageId?: string | null
  isWhisper?: boolean
  /** Stable id supplied by the caller/outbox owner; omitted when the composer allocates one. */
  clientMessageId?: string
  /** 投递前置(agent 私聊的会话页会话就绪):outbox 在投递前 await,不挡乐观行上屏(C1)。 */
  beforeDeliver?: () => Promise<void>
  /** A message delivered before this one (the files it was sent with). */
  dependsOn?: string
  /** A card (its JSON as content); text otherwise. */
  contentType?: 'text' | 'card'
  /** Comments sent beside the words (cards in the bubble; agents read their promptText). */
  annotations?: TurnAnnotation[]
}

export type SendAttachmentOptions = {
  replyToMessageId?: string | null
  toUserIds?: string[] | null
  isWhisper?: boolean
  caption?: string
  /** Comments sent beside the caption: they go on the captioned (last) file. */
  annotations?: TurnAnnotation[]
  /** Explicit presentation for a single picked sticker; not inferred from the attachment. */
  isSticker?: true
  /** The files among them sent read-only: fixed when the message is sent, never changed after. */
  readOnly?: ReadonlySet<File>
  /** The photos among them that go as a smaller copy still being made: the message does not wait for it, its upload does. */
  smaller?: ReadonlyMap<File, Promise<File>>
}

export interface ChatContextValue {
  conversations: ChatConversationAccess
  getImRepository: () => Promise<AccountImRepository>
  /** `resync`: the revisions were skipped (a snapshot replaced the replay) — read again what the listener keeps besides the account's models. */
  subscribeAccountRevision: (events: AccountRevisionEvent | readonly AccountRevisionEvent[], listener: AccountRevisionListener, resync?: AccountRevisionResync) => () => void
  identitiesById: Readonly<Record<string, Identity>>
  /** The identity library has been read: before that an empty `identitiesById` says nothing about who is held. */
  identitiesRead: boolean
  /** Profile cells held (@@@profile-cell): people whose full row was read. */
  profilesById: Readonly<Record<string, Profile>>
  chats: ChatItem[]
  activeChatId: string | null
  activeChat: ChatItem | null
  messages: MessageItem[]
  loadingChats: boolean
  /** 最近一次会话列表读失败了(取消不算):列表空着时不是「没有」,是「没读到」(#2118)。 */
  chatsLoadFailed: boolean
  /** 这个号的会话列表读成过(首读完成):之前那份空列表是「还不知道」,不是「没有」。 */
  chatsRead: boolean
  /** The opening read has settled. A cached message can already be painted while it is in flight. */
  messageWindowReady: boolean
  loadingMessages: boolean
  // #7199 这条线这次没读出来(读库报错):消息列表据此说「读不到 + 重试」,❌ 空列表落成首次对话欢迎页。读成了 / 换线 = null。
  messagesError: Error | null
  // @@@chat-window (#504) - the loaded message window is bounded; these drive scroll-up history paging.
  hasMoreOlder: boolean
  loadingOlder: boolean
  messageWindow?: HistoryWindow
  loadNewerMessages: () => Promise<void>
  loadMessageAnchor: (messageId: string, commit?: UnreadLocatorCommit) => Promise<void>
  markMessageVisible: (message: MessageItem) => void
  returnToLatestMessages: () => Promise<void>
  // @@@recipient-read (#521) - each other member's last_read_seq, keyed by user_id; read-receipt
  memberReadSeqs: Record<string, number>
  /** Where members joined, where the server knows it (@@@roster-delta): a message at or below it is from before them. */
  memberJoinSeqs: Record<string, number>
  drafts: Record<string, string>
  // @@@at-mention-draft (#4304/#951) - per-chat persisted @-mention targets, parallel to `drafts`.
  draftMentions: Record<string, DraftMention[]>
  // @@@draft-attachment (#1872) - per-chat persisted queued attachments, parallel to `drafts`.
  draftAttachments: Record<string, PendingAttachment[]>
  draftQuotes: Record<string, DraftQuote>
  setDraftQuote: (chatId: string, quote: SetStateAction<DraftQuote | null | undefined>, peerOf?: (quote: DraftQuote) => string | undefined) => void
  /** Whom a chat's next message is whispered to; cleared on send or Send publicly. */
  draftWhispers: Record<string, string>
  setDraftWhisper: (chatId: string, userId: string | null) => void
  /** A message leaves the box: who it was for leaves with its words, as the draft held it. */
  takeDraftAudience: (chatId: string) => DraftAudience
  /** It failed to send: who it was for goes back. False: the box was given another audience, so its words must not join it. */
  returnDraftAudience: (chatId: string, sent: DraftAudience, isPrivate: boolean) => boolean
  // @@@6530 列表点开有未读的会话停在最新处;unreadEntry = 这次打开时的第一条未读(「↑ 新消息」),jumpToUnreadEntry 跳过去。
  openUnreadChat: (chatId: string, alreadyOpen?: boolean) => Promise<void>
  unreadEntry?: CapturedUnreadEntry | null
  /** This opening: the read position the server's calls for its pill are asked after (@@@opening-calls). */
  unreadOpening?: ConversationOpening | null
  jumpToUnreadEntry: (viewport?: HTMLElement | null) => Promise<void>
  setActiveChatId: (id: string | null) => void
  // 返回成功落库的消息 id；未发送返回 undefined。
  sendMessage: (content: string, opts?: SendMessageOptions) => Promise<string | undefined>
  /** `toUserIds`: who the copy addresses in its new chat (a forward's @), as a sent message's `to_user_ids`. */
  forwardMessage: (source: MessageItem | Extract<AppForwardFilesDetail, { files: unknown }>['files'][number], targetChatId: string, opts?: { toUserIds?: string[]; sendGroup?: { id: string; size: number; index: number } }) => Promise<void>
  createTopic: (input: CreateTopicInput) => Promise<CreatedTopic | null>
  /** Resolves with the last file's message once the files are on screen; their bytes upload afterwards, failing on their own rows. */
  sendAttachmentsToChat: (chatId: string, files: File[], opts?: SendAttachmentOptions) => Promise<string | undefined>
  sendAttachments: (files: File[], opts?: SendAttachmentOptions) => Promise<string | undefined>
  sendMessageToChat: (chatId: string, content: string, opts?: SendMessageOptions) => Promise<string | undefined>
  // @@@send-outbox (#1762 洞③/#1941) — failed 消息的重试/丢弃(MessageSendStatus 直连,无 props 钻孔)
  retrySend: (messageId: string) => void
  discardSend: (messageId: string) => void
  toggleReaction: (messageId: string, emoji: string) => Promise<void>
  /** Reads my whole list now; a failure is thrown. */
  refreshChats: () => Promise<void>
  /** Read these conversations' list rows now: one named before the list holds it (just made, just joined). */
  readChatRows: (chatIds: readonly string[]) => Promise<ChatItem[]>
  refreshMessages: (chatId?: string) => Promise<void>
  // @@@chat-window (#504) - load the previous page of history (scroll-up); signal whether the view is
  // pinned to the tail so the realtime path knows when it may trim the window back down (忘记位置).
  loadOlderMessages: () => Promise<void>
  setFollowingTail: (following: boolean | undefined) => void
  /** chatId: the id to give the group (its face is drawn from it before it exists); omitted → a new one. */
  createGroupChat: (name: string, memberIds: string[], groupPrompt?: string | null, chatId?: string, confirmed?: boolean) => Promise<string>
  removeMessage: (messageId: string) => void
  deleteMessage: (messageId: string) => Promise<void>
  appendMessage: (msg: MessageItem) => void
  /** One I just made, joined or opened: drawn at once, until its row comes. */
  upsertChat: (chat: ChatItem) => void
  pinChat: (chatId: string, pinned: boolean) => Promise<void>
  deleteChat: (chatId: string) => Promise<void>
  /** Hides the row on this device until it shows newer activity (useLocalConversationHiding). */
  hideConversation: (chatId: string) => void
  // #901 退出群聊；区别于 deleteChat(owner 归档解散)。
  leaveGroup: (chatId: string) => Promise<void>
  setChatNotificationLevel: (chatId: string, level: NotificationLevel) => Promise<void>
  /** My name for a group or a person, as I just saved it. */
  setAlias: (of: Named, alias: string | null) => void
  /** Marks a conversation read to this message without showing it; fails if the server did not say it took it. */
  markRead: (chatId: string, seq: number) => Promise<void>
  /** Editor persistence sink; programmatic changes go through writeDraft. */
  setDraft: (chatId: string, content: SetStateAction<string>) => void
  /** The editor's words to the disk at every edit, drawn later by setDraft: a quit right after keeps them. */
  keepDraft: (chatId: string, text: string) => void
  // @@@at-mention-draft (#4304/#951)
  setDraftMentions: (chatId: string, mentions: SetStateAction<DraftMention[]>) => void
  // @@@draft-attachment (#1872)
  setDraftAttachments: (chatId: string, attachments: SetStateAction<DraftAttachment[]>) => void
}

const EMPTY_CHAT_STORE: ChatContextValue = {
  conversations: { read: () => { throw new Error('ChatProvider conversation is unavailable') },
    subscribe: () => () => undefined, setFollowingTail: () => undefined, actions: () => EMPTY_CHAT_STORE, errorOf: () => null },
  getImRepository: async () => { throw new Error('ChatProvider repository is unavailable') },
  subscribeAccountRevision: () => () => undefined,
  identitiesById: {},
  identitiesRead: false,
  profilesById: {},
  chats: [],
  activeChatId: null,
  activeChat: null,
  messages: [],
  loadingChats: false,
  chatsLoadFailed: false,
  chatsRead: false,
  loadingMessages: false, messageWindowReady: false,
  messagesError: null,
  hasMoreOlder: false,
  loadingOlder: false,
  loadNewerMessages: async () => {},
  loadMessageAnchor: async () => {},
  markMessageVisible: () => {},
  returnToLatestMessages: async () => {},
  memberReadSeqs: {},
  memberJoinSeqs: {},
  drafts: {},
  draftMentions: {},
  draftAttachments: {},
  draftQuotes: {},
  setDraftQuote: () => {},
  draftWhispers: {},
  setDraftWhisper: () => {},
  takeDraftAudience: () => ({}),
  returnDraftAudience: () => true,
  openUnreadChat: async () => {},
  jumpToUnreadEntry: async () => {},
  setActiveChatId: () => {},
  sendMessage: async () => undefined,
  forwardMessage: async () => { throw new Error('Chat store is not ready') },
  createTopic: async () => { throw new Error('Chat store is not ready') },
  sendAttachmentsToChat: async () => undefined,
  sendAttachments: async () => undefined,
  sendMessageToChat: async () => undefined,
  retrySend: () => {},
  discardSend: () => {},
  toggleReaction: async () => {},
  refreshChats: async () => {},
  readChatRows: async () => [],
  refreshMessages: async () => {},
  loadOlderMessages: async () => {},
  setFollowingTail: () => {},
  createGroupChat: async () => '',
  removeMessage: () => {},
  deleteMessage: async () => {},
  appendMessage: () => {},
  upsertChat: () => {},
  pinChat: async () => {},
  deleteChat: async () => {},
  hideConversation: () => {},
  leaveGroup: async () => {},
  setChatNotificationLevel: async () => {},
  setAlias: () => {},
  markRead: async () => {},
  setDraft: () => {},
  keepDraft: () => {},
  setDraftMentions: () => {},
  setDraftAttachments: () => {},
}

// @@@chat-store-slices — 这份 value 身兼会话列表、当前会话消息、草稿、几十个动作;挂在普通 context 上时
// 任何一格变了(草稿每 300ms 落盘一次、别的会话的预览被打补丁)全部 25 个消费者都重渲,
// 其中包括每条气泡里的元指示行。现在 context 里只放一个身份稳定的句柄,消费者按**自己读的那几格**订阅:
// `useChatStore('chats', 'identitiesById')` 只在这两格换身份时重渲。不传键 = 订阅整份(与从前等价)。
type ChatStoreValue = ChatContextValue & ReturnType<typeof createDraftWriter>
type ChatStoreHandle = { store: SelectStore<ChatStoreValue>; writer: ReturnType<typeof createDraftWriter> }

function createChatStoreHandle(value: ChatContextValue, inheritedWriter?: ReturnType<typeof createDraftWriter>): ChatStoreHandle {
  const { writeDraft, registerDraftEditor } = inheritedWriter ?? createDraftWriter(() => handle.store.get())
  const writer = { writeDraft, registerDraftEditor }
  const handle: ChatStoreHandle = { store: createSelectStore<ChatStoreValue>({ ...value, ...writer }), writer }
  return handle
}

const ChatContext = createContext<ChatStoreHandle>(createChatStoreHandle(EMPTY_CHAT_STORE))

/** 把 provider 这一轮算出的整份 value 交给句柄(@@@select-store):同一轮里往下渲染的消费者读到的就是这一份,
 * 不会出现「父组件已是新值、子组件还是旧 store」的混合帧;没在这一轮渲染的订阅者在 layout 阶段收到通知。 */
export function ChatStoreProvider({ value, draftWriter, children }: { value: ChatContextValue; draftWriter?: ReturnType<typeof createDraftWriter>; children?: ReactNode }) {
  const [handle] = useState(() => createChatStoreHandle(value, draftWriter))
  handle.store.publish({ ...value, ...handle.writer })
  useLayoutEffect(() => { handle.store.notify() }, [handle, value])
  return createElement(ChatContext.Provider, { value: handle }, children)
}

export function useChatStore(): ChatStoreValue
export function useChatStore<K extends keyof ChatStoreValue>(...keys: K[]): Pick<ChatStoreValue, K>
export function useChatStore(...keys: (keyof ChatStoreValue)[]): Partial<ChatStoreValue> {
  const { store } = useContext(ChatContext)
  return useSelect(store, (value) => keys.length === 0 ? value : Object.fromEntries(keys.map((key) => [key, value[key]])) as Partial<ChatStoreValue>, keys.length === 0 ? Object.is : sameShallow)
}

/** 只在回调里读、不订阅(读的那一刻的整份值):外壳和点开时才要会话列表的 hook 用它,每条消息就不必把整棵壳重渲一遍。 */
export function useChatStoreReader(): () => ChatStoreValue {
  return useContext(ChatContext).store.get
}

/** 当前会话(还在会话列表里时)与某条会话在不在列表里,给外壳的手机会话层直接读(lib/shellTab @@@phone-chat-layer / -trail),不经谁转手。 */
export function useActiveChatListedSource(): ShellChatList {
  const { store } = useContext(ChatContext)
  return useMemo(() => ({
    activeId: () => store.get().activeChat?.id ?? null,
    listed: (chatId: string) => store.get().chats.some((chat) => chat.id === chatId),
    subscribe: store.subscribe,
  }), [store])
}

/** 只订阅从 store 里算出来的一个值:值不变(浅比较),别的会话来消息也不重渲。 */
export function useChatStoreSelect<T>(select: (store: ChatStoreValue) => T): T {
  return useSelect(useContext(ChatContext).store, select)
}

/**
 * 从 store 读一个值,只有 signature 的内容变了才换一份。一条消息会把会话列表换好几次,多数订阅者只读其中几个字段:
 * 它们写清自己读什么,别的字段变了不重渲。
 */
export function useStoreValueBy<T>(read: (store: ChatStoreValue) => T, signature: (store: ChatStoreValue) => unknown): T {
  const get = useChatStoreReader()
  const current = useSelect(useContext(ChatContext).store, signature, isDeepEqual)
  // eslint-disable-next-line react-hooks/exhaustive-deps -- the signature is the dependency
  return useMemo(() => read(get()), [current])
}

const NO_CHATS: ChatItem[] = []

/** 只在用得上的时候订阅整份列表(开着分栏、搜索框里有字):平时别的会话来消息不重渲。 */
export function useChatsWhile(needed: boolean): ChatItem[] {
  return useChatStoreSelect((store) => (needed ? store.chats : NO_CHATS))
}

/** 活动字段(最后一条、未读、水位)由列表和消息流自己读;对话本身的字段才算这条对话变了。 */
const CHAT_ACTIVITY_BLANK = {
  last_message_at: null, last_message_preview: null, last_message_notice: null, last_message_failure: null, first_unread: null, calls: 0, first_call: null,
  last_read_seq: 0, next_message_seq: 0,
}

/** 正看着的这条对话本身。要活动字段的用 useChatStore('activeChat')。 */
export function useActiveChatIdentity(): ChatStoreValue['activeChat'] {
  return useStoreValueBy((store) => store.activeChat, (store) => store.activeChat && { ...store.activeChat, ...CHAT_ACTIVITY_BLANK })
}

type Draft = DraftRecord<DraftQuote, DraftMention>
const NO_DRAFT: Draft = {}

// A stored quote names its message; the words are read from the message once it is at hand (useMessageQuote).
function readDrafts(accountId: string | null): Record<string, Draft> {
  return Object.fromEntries(Object.entries(readChatDrafts(accountId)).map(([chatId, { quote, ...draft }]) =>
    [chatId, quote ? { ...draft, quote: { ...quote, senderName: '', content: '', stored: true } } : draft]))
}

function fieldOf<K extends keyof Draft>(drafts: Record<string, Draft>, field: K): Record<string, NonNullable<Draft[K]>> {
  return Object.fromEntries(Object.entries(drafts).flatMap(([chatId, draft]) =>
    draft[field] === undefined ? [] : [[chatId, draft[field]]])) as Record<string, NonNullable<Draft[K]>>
}

/**
 * #2383 — a chat's draft (words, @ picks, the message it answers, whom it goes to) is one record per account,
 * held here and written whole (chatDraftStorage): restored words keep their audience. A changed account loads its
 * own drafts in the same render, so one account's draft never shows under another. No account = in memory only.
 */
export function useDraftStore(accountId: string | null = null) {
  const [state, setState] = useState(() => ({ accountId, drafts: readDrafts(accountId) }))
  // Runs ahead of the rendered state: each keystroke is stored at once and drawn on the editor's debounce.
  const latest = useRef(state)
  const current = state.accountId === accountId ? state : { accountId, drafts: readDrafts(accountId) }
  if (current !== state) {
    latest.current = current
    setState(current)
  }
  // A retiring composer's final write must not land after its account is gone.
  const generation = useMemo(() => accountId ? {} : null, [accountId])
  const active = useRef(generation)
  useLayoutEffect(() => {
    active.current = generation
    return () => { active.current = null }
  }, [generation])
  const write = useCallback((chatId: string, change: (draft: Draft) => Draft, draw = true) => {
    if (active.current !== generation) return
    const { accountId: owner, drafts } = latest.current
    const draft = drafts[chatId] ?? NO_DRAFT
    const next = change(draft)
    if (next === draft) return
    latest.current = { accountId: owner, drafts: { ...drafts, [chatId]: next } }
    if (draw) setState(latest.current)
    writeChatDraft(owner, chatId, next)
  }, [generation])
  const keepDraft = useCallback((chatId: string, text: string) =>
    write(chatId, (draft) => ({ ...draft, text }), false), [write])
  const setDraft = useCallback((chatId: string, content: SetStateAction<string>) =>
    write(chatId, (draft) => ({ ...draft, text: typeof content === 'function' ? content(draft.text ?? '') : content })), [write])
  const setDraftMentions = useCallback((chatId: string, mentions: SetStateAction<DraftMention[]>) =>
    write(chatId, (draft) => ({ ...draft, mentions: typeof mentions === 'function' ? mentions(draft.mentions ?? []) : mentions })), [write])
  // `whisper` alone says whom the draft goes to: quoting a whisper writes its other side (`peerOf`) into it.
  const setDraftQuote = useCallback((chatId: string, update: SetStateAction<DraftQuote | null | undefined>, peerOf?: (quote: DraftQuote) => string | undefined) =>
    write(chatId, (draft) => {
      const quote = (typeof update === 'function' ? update(draft.quote ?? null) : update) ?? undefined
      if (quote === draft.quote) return draft
      const peer = quote && peerOf?.(quote)
      return { ...draft, quote, ...(peer && { whisper: peer }) }
    }), [write])
  const setDraftWhisper = useCallback((chatId: string, to: string | null) =>
    write(chatId, (draft) => {
      const whisper = to ?? undefined
      // A quoted whisper stays only for someone who has read it: its words do not go to another person.
      const source = draft.quote?.source
      const unread = !!to && !!source?.is_whisper && source.sender_user_id !== to && !source.to_user_ids?.includes(to)
      return whisper === draft.whisper && !unread ? draft : { ...draft, whisper, ...(unread && { quote: undefined }) }
    }), [write])
  const takeDraftAudience = useCallback((chatId: string): DraftAudience => {
    let taken: DraftAudience = {}
    write(chatId, (draft) => {
      taken = { quote: draft.quote, whisper: draft.whisper }
      return draft.quote || draft.whisper ? { ...draft, quote: undefined, whisper: undefined } : draft
    })
    return taken
  }, [write])
  const returnDraftAudience = useCallback((chatId: string, sent: DraftAudience, isPrivate: boolean) => {
    if (active.current !== generation) return false
    // Public words are never exposed by joining another audience; private ones join only their own.
    let joins = !isPrivate
    write(chatId, (draft) => {
      if (!draft.quote && !draft.whisper) {
        joins = true
        return sent.quote || sent.whisper ? { ...draft, ...sent } : draft
      }
      joins ||= draft.quote?.messageId === sent.quote?.messageId && draft.whisper === sent.whisper
      return draft
    })
    return joins
  }, [write, generation])
  // The chat was left or deleted: its draft goes, and with it everything else kept for it (reading position, tabs, panels).
  const dropTextDraft = useCallback((chatId: string) => {
    forgetConversation(chatId)
    if (!(chatId in latest.current.drafts)) return
    const drafts = { ...latest.current.drafts }
    delete drafts[chatId]
    latest.current = { accountId: latest.current.accountId, drafts }
    setState(latest.current)
  }, [])
  const fields = useMemo(() => ({
    drafts: fieldOf(current.drafts, 'text'), draftMentions: fieldOf(current.drafts, 'mentions'),
    draftQuotes: fieldOf(current.drafts, 'quote'), draftWhispers: fieldOf(current.drafts, 'whisper'),
  }), [current.drafts])
  return { ...fields, setDraft, keepDraft, setDraftMentions, setDraftQuote, setDraftWhisper, takeDraftAudience, returnDraftAudience, dropTextDraft }
}

// @@@draft-attachment (#1872) - the per-chat queued-attachment store, extracted here (chatContext = the
// draft-plumbing home, and not on the god-file freeze list) so ChatProvider only wires it into context.
// Mirrors the drafts/draftMentions shape: a per-chat record + set/get, plus a drop for delete/leave cleanup.
export function useDraftAttachmentsStore(): {
  draftAttachments: Record<string, PendingAttachment[]>
  setDraftAttachments: (chatId: string, attachments: SetStateAction<DraftAttachment[]>) => void
  dropDraftAttachments: (chatId: string) => void
} {
  const [draftAttachments, setState] = useState<Record<string, PendingAttachment[]>>({})
  // Written here first: previews are taken and let go once per write, never inside a state updater React may replay.
  const latest = useRef(draftAttachments)
  const setDraftAttachments = useCallback((chatId: string, attachments: SetStateAction<DraftAttachment[]>) => {
    const before = latest.current[chatId] ?? []
    const next = (typeof attachments === 'function' ? attachments(before) : attachments).map(withPreviewUrl)
    // The new holders are taken first, so a file that stays keeps its address.
    revokeAttachmentPreviewUrls(before)
    latest.current = { ...latest.current, [chatId]: next }
    setState(latest.current)
  }, [])
  const dropDraftAttachments = useCallback((chatId: string) => {
    const { [chatId]: dropped, ...rest } = latest.current
    if (!dropped) return
    revokeAttachmentPreviewUrls(dropped)
    latest.current = rest
    setState(rest)
  }, [])
  useEffect(() => () => { Object.values(latest.current).forEach(revokeAttachmentPreviewUrls); latest.current = {} }, [])
  return { draftAttachments, setDraftAttachments, dropDraftAttachments }
}
