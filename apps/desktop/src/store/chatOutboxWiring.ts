import type { TurnAnnotation } from '@gugu/session-core/acp/client'
import { annotationFitsMessage, followingMessageId, messageAnnotationBatches } from '@gugu/core/shared/turnAnnotations'
import { messageForUser, serverDenial } from '../lib/userFacingError'
import { openTopicChat } from '../hooks/useTopicSurface'
import type { AppForwardFilesDetail } from '../session/shared/extensions/app-runtime-protocol'
import { AttachmentsError, sendAttachments, type CommitArgs, type ForwardArgs, type ShareArgs } from '@gugu/core/cloud/attachmentsApi'
import { messageItemFromRow } from '@gugu/core/cloud/messageItem'
import { attachmentsEndpoint, commitPreparedChatAttachment, diskFileOf, publishDiskFile, publishKeptSend, type PreparedChatAttachment } from '../lib/attachmentsEndpoint'
import { parseComposerCard } from '@gugu/core/shared/ui/agentCardModels'
import { readFileLinkLines, withFileLinkLines } from '@gugu/core/shared/ui/fileLinkLines'
import { attachmentEnvelope, resolveFileMimeType } from '@gugu/core/shared/ui/attachmentModels'
import { topicService, type CreateTopicInput, type CreatedTopic } from '../lib/topics'
// @@@send-outbox (#1762 洞③/#1941) — outbox 与 chat store 的接线层(卫星,参照 chatRealtimeMutations
// 的 mutators-bag 抽法):乐观行构造、状态迁移落 UI、送达连带动作(水位/预览/agent 运行态点亮)、
// 重启恢复注入、后端恢复 kick。god-file chat.tsx 只保留「建乐观行 + enqueue」。
// 连带动作对「实时发送」与「重启恢复的投递」走同一条 onSent 路径——上下文一律从 refs/记录派生,
// 不闭包捕获发送时的组件状态(恢复投递没有那个闭包)。

import type { SetStateAction } from 'react'
import type { ChatContextValue } from './chatContext'
import type { ToastType } from '../components/toastContext'
import type { ChatItem, MessageContentType, MessageItem } from '@gugu/core/shared/types/chat'
import { upsertMessageById } from '@gugu/core/shared/ui/messageListModels'
import { attachmentAttemptEndpoint, attachmentSendTiming, type AttachmentSendTiming } from '../lib/attachmentSendTiming'
import { dropAttachmentUpload, resumeAttachmentUploads } from '../lib/attachmentUploads'
import { chatService } from '../lib/chat'
import { messageFileItems } from '../lib/messages/messageFileItems'
import {
  confirmSentMessage,
  outboxMessagePosition,
  takeLegacyOutboxRecords,
  type AccountImRepository,
  type ForwardedCopy,
  type OutboxRecord,
  type OutboxOperation,
} from '../lib/imRepository'
import { withPendingRows } from './threadScope'
import { createChatOutbox, UploadAgainError, type ChatOutbox } from './chatOutbox'
import { link } from '../lib/connection/link'
import { outbox as accountOutbox } from '../lib/outbox'
import { i18n } from '@/i18n'
import { chatDisplayName } from '@gugu/core/shared/ui/chatModels'
import { rendererLogger } from '@/lib/log'
import { chatSendTimings, finishChatSendTiming } from '../lib/chatSendTiming'
import { settleSendingFileItem } from '../lib/messages/sendingFileItem'
import { messageFailureNotice } from '../lib/messageFailureNotice'
import { adoptSentFile, dropSentFile, forgetSentFiles } from '../lib/sentFileCopies'
import { recordSentFile } from '../lib/fileAccess'

export interface OutboxWiringIo {
  getImRepository(): Promise<AccountImRepository>
  user(): { id: string; nickname: string; avatarUrl: string | null } | null
  chats(): ChatItem[]
  identity(id: string): { type: 'human' | 'agent'; display_name: string; avatar: string | null } | undefined
  /** Whether the conversation is shown anywhere (chats page, a chat block on the task page, the assistant), app in front or not. */
  chatShown(chatId: string): boolean
  activeThreadRootId(chatId?: string): string | null
  setMessagesAndCache(updater: (prev: MessageItem[]) => MessageItem[], chatId: string): void
  setThreadMessages: (updater: SetStateAction<MessageItem[]>, chatId: string) => void
  /** The server took this main-stream message: the list shows it, and I have read as far. */
  sent(message: MessageItem): void
  toast(message: string, type?: ToastType): void
  /** @@@4439 — store 的权威单行摄入 chokepoint(store/chat.tsx appendMessage):按 id 归并主线窗口,
   *  并在权威 seq 越过窗口旧尾时异步重验证被跳过的区间(交错入站行不得沉到增量游标下方)。 */
  appendMessage(message: MessageItem): void
}

export interface OutboxWiring {
  outbox: ChatOutbox
  stageAttachment(message: MessageItem, dependsOn?: string): Promise<void>
  /** `uploadAgainWith`: uploads this run's bytes again as the same row, for when the commit finds the upload gone. */
  commitAttachment(message: MessageItem, prepared: PreparedChatAttachment, commit: Omit<CommitArgs, 'staging_key'>, timing?: AttachmentSendTiming, dependsOn?: string, uploadAgainWith?: () => void): Promise<void>
  /** The row's bytes did not go up; this run still holds them, so its failed row offers `retry`. */
  failAttachmentUpload(messageId: string, error: unknown, reason: string, retry: () => void): Promise<void>
  forward(source: MessageItem | Extract<AppForwardFilesDetail, { files: unknown }>['files'][number], targetChatId: string, senderUserId: string, opts?: { toUserIds?: string[]; sendGroup?: { id: string; size: number; index: number } }): Promise<void>
  createTopic(input: CreateTopicInput, senderUserId: string): Promise<CreatedTopic | null>
  dispose(): void
  /** sendMessage 入队入口:建持久化记录并入队(乐观行由 chat.tsx 先行插入,二者同 id)。 */
  enqueue(input: {
    submittedAt?: number
    id: string
    chatId: string
    senderUserId: string
    content: string
    toUserIds: string[] | null
    replyToMessageId: string | null
    threadRootId: string | null
    isThreadRoot: boolean
    isWhisper: boolean
    /** toUserIds 为 null 的私聊:对端在投递前解析(C2,乐观行不等这次往返)。 */
    resolveDmPeer?: boolean
    /** 投递前置(如 agent 私聊的会话页会话就绪)。只活在内存:重启恢复的投递没有它(C1)。 */
    beforeDeliver?: () => Promise<void>
    /** A message that must be delivered first (the files sent with this text); else the replied-to message. */
    dependsOn?: string
    contentType?: 'text' | 'card'
    annotations?: TurnAnnotation[]
  }): Promise<void>
  /** 启动恢复:重建乐观行注入主线缓存 + 开始投递;并在链路回来时续传附件。返回清理函数。 */
  restoreAndWatch(): () => void
  /** 开话题时把该话题的未决行注入 threadMessages(withPendingRows 只保留已在场的乐观行)。 */
  injectThreadOutboxRows(chatId: string, rootId: string): void
  retrySend(clientMessageId: string): void
  discardSend(clientMessageId: string): void
}

/** Bind context actions here so the provider only owns the current account and wiring ref. */
export function bindOutboxActions(
  ref: { current: OutboxWiring | null }, senderUserId: string | null,
): Pick<ChatContextValue, 'forwardMessage' | 'createTopic' | 'retrySend' | 'discardSend'> {
  return {
    forwardMessage: async (source, targetChatId, opts) => {
      if (!ref.current || !senderUserId) throw new Error('Not authenticated')
      await ref.current.forward(source, targetChatId, senderUserId, opts)
    },
    createTopic: async (input) => {
      if (!ref.current || !senderUserId) throw new Error('Not authenticated')
      return ref.current.createTopic(input, senderUserId)
    },
    retrySend: (id) => { ref.current?.retrySend(id) },
    discardSend: (id) => { ref.current?.discardSend(id) },
  }
}

// 乐观行从 outbox 记录重建(恢复路径)/首建(发送路径)共用一个构造,字段口径一处定。
function outboxRecordToMessage(
  record: OutboxRecord,
  _user: { id: string; nickname: string; avatarUrl: string | null },
): MessageItem {
  return {
    ...withFirstComments({ ...record.preview }),
    id: record.clientMessageId,
    chat_id: record.chatId,
    sender_user_id: record.senderUserId,
    to_user_ids: record.payload.toUserIds,
    is_whisper: record.payload.isWhisper,
    seq: -1,
    content: record.payload.content,
    content_type: record.payload.contentType as MessageContentType,
    reply_to_message_id: record.payload.replyToMessageId,
    thread_root_id: record.payload.threadRootId,
    is_thread_root: record.payload.isThreadRoot,
    retracted_at: null,
    created_at: record.enqueuedAt,
    reactions: [],
    is_mine: true,
    delivered: false,
    delivery_status: null,
    local_send_state: record.state === 'failed' ? 'failed' : 'sending',
    local_send_error: record.lastError,
    local_send_retryable: !record.dependencyDiscarded && !record.refusedByRule && record.operation?.kind !== 'upload' && (record.operation?.kind !== 'nativeAttachment' || !!record.operation.file),
    ...(record.operation?.kind === 'forward' && record.operation.source.kind === 'message' ? { forwarded_from_message_id: record.operation.source.id } : {}),
  }
}

/**
 * A forwarded task card as it is sent: each file it links goes to the copy that file's forward made where the card lands
 * (named by that send's message); a file whose forward did not go (deleted, refused) keeps its name and no link. The files'
 * sends went ahead of the card in the chat's lane, so each has gone or failed by now.
 */
async function taskCardWithCopies(content: string, copies: readonly ForwardedCopy[]): Promise<string> {
  const card = parseComposerCard(content)
  if (card?.type !== 'task') return content
  const landed = await messageFileItems(copies.map(copy => copy.messageId))
  const copyOf = new Map(copies.map(copy => [copy.itemId, landed.get(copy.messageId) ?? null]))
  const { text, lines } = readFileLinkLines(card.text)
  return JSON.stringify({ ...card, text: withFileLinkLines(text, lines.map(line =>
    line.itemId !== null && copyOf.has(line.itemId) ? { name: line.name, itemId: copyOf.get(line.itemId)! } : line)) })
}

/** A send's words as they go: a forwarded task card's link the copies its files' forwards made (`taskCardWithCopies`). */
async function contentAsSent(record: OutboxRecord): Promise<string> {
  const operation = record.operation
  const copies = operation?.kind === 'forward' && operation.source.kind === 'message' ? operation.source.copies : undefined
  return copies ? taskCardWithCopies(record.payload.content, copies) : record.payload.content
}

/** The same durable shape backs text, attachment commits, forwards, and topic requests. */
function outboxRecordForMessage(message: MessageItem, operation: OutboxOperation, dependsOn?: string): OutboxRecord {
  if (!message.sender_user_id) throw new Error('An outbox operation requires a sender')
  const now = new Date().toISOString()
  return {
    clientMessageId: message.id, chatId: message.chat_id, senderUserId: message.sender_user_id,
    preview: { file_item_id: message.file_item_id, file_blob_id: message.file_blob_id,
      file_metadata: message.file_metadata, image_dimensions: message.image_dimensions, ...(message.is_sticker ? { is_sticker: true } : {}),
      send_group_id: message.send_group_id, send_group_size: message.send_group_size, local_send_index: message.local_send_index, annotations: message.annotations },
    operation, dependsOn: dependsOn ?? (operation.kind === 'forward' && operation.source.kind === 'message' ? operation.source.id : message.reply_to_message_id ?? undefined),
    payload: { content: message.content ?? '', contentType: message.content_type, toUserIds: message.to_user_ids ?? null,
      replyToMessageId: message.reply_to_message_id ?? null, threadRootId: message.thread_root_id ?? null,
      isThreadRoot: !!message.is_thread_root, isWhisper: !!message.is_whisper },
    state: 'pending', attempts: 0, lastError: null, enqueuedAt: now, updatedAt: now,
  }
}

// C2 投递前置:私聊对端在投递时解析(不再挡在乐观行之前)。解析不到 = fail loud,不发 null-target 哑消息(#1554)。
export async function resolveOutboxRecipients(
  record: OutboxRecord,
  getDmPeerUserId: (chatId: string, userId: string) => Promise<string | null>,
): Promise<OutboxRecord> {
  if (record.payload.toUserIds !== null || !record.payload.resolveDmPeer) return record
  const peer = await getDmPeerUserId(record.chatId, record.senderUserId)
  if (!peer) throw new Error(i18n.t('outbox.recipientMissing', { ns: 'messaging', chatId: record.chatId }))
  return { ...record, payload: { ...record.payload, toUserIds: [peer], resolveDmPeer: false } }
}

function authoritativeAttachment(record: OutboxRecord, message: MessageItem | null): MessageItem {
  if (!message || message.id !== record.clientMessageId || message.chat_id !== record.chatId || message.sender_user_id !== record.senderUserId || message.seq <= 0) throw new Error('Attachment commit returned an invalid message')
  return message
}

/** Which attachments route writes a record's file message (commit, forward, share), if it is one. */
function fileSendRoute(record: OutboxRecord): 'commit' | 'forward' | 'share' | undefined {
  const operation = record.operation
  if (operation?.kind === 'attachment') return 'commit'
  if (operation?.kind === 'forward' && operation.source.kind === 'file') return 'share'
  if (operation?.kind === 'forward' && operation.source.kind === 'message' && record.payload.contentType === 'attachment') return 'forward'
  return undefined
}

/**
 * The route of a record that sends a file; sendTogether takes no other. Each route is written out as a literal so
 * the Edge Function routes the client calls can be read from source (the release contract checks every one).
 */
function sendRouteOf(record: OutboxRecord): 'commit' | 'forward' | 'share' {
  switch (fileSendRoute(record)) {
    case 'commit': return 'commit'
    case 'share': return 'share'
    case 'forward': return 'forward'
    default: throw new Error(`outbox record ${record.clientMessageId} sends no file`)
  }
}

/**
 * Comments as the messages that carry them (gugu#5530): the first go with the send itself, the rest of a review longer than
 * a message holds in messages of their own right after it (queueFollowingComments). A comment too long for any message
 * (only an older version queued one) stays with the send, for the server to refuse it where the person sees it.
 */
function annotationMessages(rows: TurnAnnotation[] | null | undefined): TurnAnnotation[][] {
  if (!rows?.length) return []
  return rows.every(annotationFitsMessage) ? messageAnnotationBatches(rows) : [rows]
}

function commentBatches(record: OutboxRecord): TurnAnnotation[][] {
  const operation = record.operation
  return annotationMessages(operation?.kind === 'attachment' || operation?.kind === 'nativeAttachment' ? operation.commit.annotations : record.preview?.annotations)
}

/** What goes with the send itself, over the wire and in its row: its first comments. */
function withFirstComments<T extends { annotations?: TurnAnnotation[] | null }>(value: T): T {
  const [first] = annotationMessages(value.annotations)
  return first ? { ...value, annotations: first } : value
}

/** A record's file message as its route takes it. */
function fileSendArgs(record: OutboxRecord): CommitArgs | ForwardArgs | ShareArgs {
  const operation = record.operation!
  if (operation.kind === 'attachment') return withFirstComments(operation.commit)
  if (operation.kind !== 'forward') throw new Error(`no file send for ${operation.kind}`)
  const send = record.preview?.send_group_id && record.preview.send_group_size ? { send_group_id: record.preview.send_group_id, send_group_size: record.preview.send_group_size } : {}
  if (operation.source.kind === 'file') {
    return { item_id: operation.source.id, message_id: record.clientMessageId, chat_id: record.chatId, sender_user_id: record.senderUserId, ...send }
  }
  return { source_message_id: operation.source.id, message_id: record.clientMessageId, chat_id: record.chatId, sender_user_id: record.senderUserId,
    to_user_ids: record.payload.toUserIds ?? [], ...send }
}

export function createOutboxWiring(io: OutboxWiringIo): OutboxWiring {
  let active = true
  const failures = new Map<string, ReturnType<typeof messageFailureNotice>>()
  function failureFor(record: OutboxRecord) {
    let notice = failures.get(record.clientMessageId)
    if (!notice) {
      notice = messageFailureNotice(['im', record.senderUserId, record.chatId, record.clientMessageId])
      failures.set(record.clientMessageId, notice)
    }
    return notice
  }
  function settleFailure(record: OutboxRecord) {
    failures.get(record.clientMessageId)?.discard()
    failures.delete(record.clientMessageId)
  }
  // Bytes never enter persistence. An interrupted native publication resumes from the file's disk path; a pasted file has
  // none and requires a fresh selection.
  const attachmentTimings = new Map<string, AttachmentSendTiming>()
  // A file this device keeps is published from it: its File lives only in this run (a restart publishes from its path).
  const nativeFiles = new Map<string, File>()
  const topicResults = new Map<string, CreatedTopic | undefined>()
  // Failed uploads whose File this run still holds: retrying sends those bytes again. A reload forgets them (select the file again).
  const uploadRetries = new Map<string, () => void>()
  // Rows whose commit found the upload gone while this run holds the file: uploaded again as soon as they fail.
  const uploadAgain = new Set<string>()
  // Rows already uploaded again on their own since the person last sent or resent them.
  const uploadedAgain = new Set<string>()
  const retryable = (record: OutboxRecord) => !record.dependencyDiscarded && !record.refusedByRule && (uploadRetries.has(record.clientMessageId)
    || (record.operation?.kind !== 'upload' && (record.operation?.kind !== 'nativeAttachment' || nativeFiles.has(record.clientMessageId) || !!record.operation.file)))
  // clientMessageId → 本次会话里发送方交来的投递前置。送达/丢弃即删;失败保留,手动重试会再跑一次。
  const beforeDeliverHooks = new Map<string, () => Promise<void>>()
  // clientMessageId → a file kept on a device that this send copies elsewhere, which the server said has no cloud copy to
  // copy yet (upload_needed): before the next attempt its device uploads it, as for a reader (gugu-dev#2137).
  const keptUploads = new Map<string, string>()
  /** A share or forward the server answers upload_needed: the file is noted, and the send is tried again once it is uploaded. */
  const copyingKept = (record: OutboxRecord) => (error: unknown): never => {
    if (!(error instanceof AttachmentsError) || error.code !== 'upload_needed' || !error.details) throw error
    keptUploads.set(record.clientMessageId, error.details)
    // No status: the outbox sends it again (after its backoff), the upload made in prepare.
    throw new Error(error.reason)
  }
  /** A file's send settled: a click on its card made while it was sending opens the folder item, or nothing (sendingFileItem.ts). */
  const settleSentFile = (record: OutboxRecord, committed: MessageItem | null) => {
    const kind = record.operation?.kind
    if (kind && kind !== 'message' && kind !== 'topic') settleSendingFileItem(record.clientMessageId, committed)
  }
  // 状态迁移 → 乐观行 local_send_state(pending/sending 统一显示「发送中」,failed 显示「未送达」)。
  function reflectState(record: OutboxRecord): void {
    if (!active) return
    if (record.state === 'failed' && uploadAgain.delete(record.clientMessageId)) { resend(record.clientMessageId); return }
    const state = record.state === 'failed' ? 'failed' : 'sending'
    const patchRow = (m: MessageItem) =>
      m.id === record.clientMessageId ? { ...m, local_timeline: record.preview?.local_timeline ?? m.local_timeline, local_send_state: state as MessageItem['local_send_state'], local_send_error: record.lastError, local_send_retryable: retryable(record) } : m
    if (record.payload.threadRootId) {
      io.setThreadMessages((prev) => prev.map(patchRow), record.chatId)
    } else {
      io.setMessagesAndCache((prev) => prev.map(patchRow), record.chatId)
    }
    // fail-loud 不许失踪(#1762 评审[9]):终态 failed 时那条乐观行若不在屏上(话题已关/切了会话),
    // 「未送达」badge 无处渲染 → 用全局 toast 外化;行仍在 outbox,回到现场即可重试/丢弃。
    if (record.state === 'failed') {
      settleSentFile(record, null)
      if (record.operation?.kind === 'attachment') attachmentTimings.get(record.clientMessageId)?.finish('failed', 'outbox')
      finishChatSendTiming(record.clientMessageId)
      rendererLogger('chat/outbox').error({ chatId: record.chatId, messageId: record.clientMessageId, error: record.lastError }, 'message send failed')
      // Shown = what the screen holds, not the selected chat: a chat block on the task page is shown without being selected.
      const onScreen = io.chatShown(record.chatId) &&
        (!record.payload.threadRootId || io.activeThreadRootId(record.chatId) === record.payload.threadRootId)
      if (!onScreen) {
        const chat = io.chats().find((item) => item.id === record.chatId)
        const name = chat && chatDisplayName(chat, chat.peer_user_id ? io.identity(chat.peer_user_id)?.display_name : null)
        const chatName = name || i18n.t('outbox.chatById', { ns: 'messaging', id: record.chatId })
        failureFor(record).begin().failed({ title: i18n.t('outbox.offscreenFailure', { ns: 'messaging', chatName }), tier: 'error',
          ...(serverDenial(record.lastError) ? { description: messageForUser(record.lastError) } : {}) })
      }
    }
  }

  function removeRow(record: OutboxRecord): void {
    settleFailure(record)
    beforeDeliverHooks.delete(record.clientMessageId)
    keptUploads.delete(record.clientMessageId)
    nativeFiles.delete(record.clientMessageId)
    attachmentTimings.delete(record.clientMessageId)
    uploadRetries.delete(record.clientMessageId)
    uploadedAgain.delete(record.clientMessageId)
    dropSentFile(record.clientMessageId)
    dropAttachmentUpload(record.clientMessageId)
    settleSentFile(record, null)
    if (!active) return
    if (record.payload.threadRootId) {
      io.setThreadMessages((prev) => prev.filter((m) => m.id !== record.clientMessageId), record.chatId)
    } else {
      io.setMessagesAndCache((prev) => prev.filter((m) => m.id !== record.clientMessageId), record.chatId)
    }
  }

  // 送达连带动作(实时发送与恢复投递同路径;上下文全部从 refs/record 派生):
  // 主线:权威 row 替换乐观行 + 自读水位推进;话题:重拉话题 + 摘要刷新;共通:侧栏预览。
  // ❌ 这里不点亮 agent 运行态:「我发出去了」不是「它在跑」的证据(那是猜,而且猜早了 400ms);
  // 运行态只由跑这个 agent 的宿主宣布,见 spec agent-status。
  async function handleSent(record: OutboxRecord, persisted: MessageItem): Promise<void> {
    settleFailure(record)
    beforeDeliverHooks.delete(record.clientMessageId)
    keptUploads.delete(record.clientMessageId)
    nativeFiles.delete(record.clientMessageId)
    if (record.operation?.kind !== 'nativeAttachment') attachmentTimings.get(record.clientMessageId)?.finish('success', 'outbox')
    attachmentTimings.delete(record.clientMessageId)
    uploadRetries.delete(record.clientMessageId)
    uploadedAgain.delete(record.clientMessageId)
    // The revision sent: an upload names it before its row commits; a file published from this device commits ready.
    const sent = record.operation?.kind === 'attachment' ? record.operation.commit.sha256
      : persisted.file_metadata?.status === 'ready' ? persisted.file_metadata.revision.sha256 : null
    adoptSentFile(record.clientMessageId, persisted, sent ?? null)
    settleSentFile(record, persisted)
    if (!active) return
    const user = io.user()
    if (!user) return
    const { chatId } = record
    const threadRootId = record.payload.threadRootId
    if (threadRootId) {
      const rows = await chatService.getThreadMessages(chatId, threadRootId, user.id)
      if (active && io.activeThreadRootId(chatId) === threadRootId) io.setThreadMessages((prev) => withPendingRows(rows, prev), chatId)
    } else {
      // @@@4439 ack-seq-jump — 权威 row 经 store 的单行摄入 chokepoint 落窗:appendMessage 在合并时
      // 检测权威 seq 是否越过窗口旧尾,越过即异步重验证被跳过的区间(交错落库的入站行不得沉到增量
      // 游标下方——那会让 realtime/下一次发送/reload 三路取数永久漏掉它)。重验证不阻塞本函数:
      // #1884 的水位推进与侧栏预览都不依赖它。
      io.appendMessage(persisted)
      // #1884 自己刚发的消息自己已读——立即推水位,不等频道回声。
      io.sent(persisted)
    }
  }

  // gugu#4903 The files of one send are written together (chat.attachment_send), so a reader receives the send at once
  // and draws it once. The chat outbox holds a send's first row until none of its rows is still being prepared
  // (chatOutbox ready); delivering it writes every row of the send that is ready, and each other row then returns its
  // own from here when its turn comes. A row the send left out (its file failed, or it waits for its device's upload) goes
  // later on its own.
  const sentTogether = new Map<string, MessageItem>()
  /** The copies of a forwarded send queued so far, by the send they land as (released when all of them are queued). */
  const forwardsHeld = new Map<string, OutboxRecord[]>()
  async function sendTogether(record: OutboxRecord, signal: AbortSignal): Promise<Record<string, unknown>> {
    const route = sendRouteOf(record)
    const group = record.preview?.send_group_id
    const members = !group ? [record] : outbox.pendingFor(record.chatId, record.payload.threadRootId ?? null).filter(member =>
      member.clientMessageId === record.clientMessageId || member.preview?.send_group_id === group && member.state !== 'failed'
        && fileSendRoute(member) === route && !beforeDeliverHooks.has(member.clientMessageId) && !keptUploads.has(member.clientMessageId))
    // Each file of the send goes with its first comments only once the rest of them are on disk (queueFollowingComments).
    for (const member of members) await queueFollowingComments(member)
    const rows = await sendAttachments(attachmentAttemptEndpoint(await attachmentsEndpoint(), signal), route, members.map(fileSendArgs), signal)
    members.forEach((member, index) => {
      if (member.clientMessageId !== record.clientMessageId) sentTogether.set(member.clientMessageId, authoritativeAttachment(member, messageItemFromRow(rows[index]!, member.senderUserId)))
    })
    return rows[members.findIndex(member => member.clientMessageId === record.clientMessageId)]!
  }

  /**
   * gugu#5530 The comments of a send that one message cannot hold, past those it carries, are messages of their own,
   * queued right behind it under ids derived from its own, each waiting for the one before. They are on disk before the
   * send can go, so they are delivered (and retried) as plain text sends whatever becomes of the send's own record: a lost
   * answer, a restart, or an older version that takes the file as sent. Run again before the send is delivered, for a
   * send whose queueing was cut short; what is queued already stays as it is.
   */
  function queueFollowingComments(record: OutboxRecord): Promise<void> {
    // The send's own enqueue and its delivery may both ask at once: one queueing at a time per send.
    const running = followingQueued.get(record.clientMessageId)
    if (running) return running
    const queueing = queueFollowing(record).finally(() => followingQueued.delete(record.clientMessageId))
    followingQueued.set(record.clientMessageId, queueing)
    return queueing
  }
  const followingQueued = new Map<string, Promise<void>>()
  /** After the send itself is queued: a queueing that fails here is done again before the send is delivered. */
  const queueFollowingLater = (record: OutboxRecord) => queueFollowingComments(record).catch((error: unknown) =>
    rendererLogger('chat/outbox').warn({ messageId: record.clientMessageId, error: String(error) }, 'following comments not queued yet'))

  async function queueFollowing(record: OutboxRecord): Promise<void> {
    const [first, ...rest] = commentBatches(record)
    if (!first || rest.length === 0) return
    const user = io.user()
    const onRows = (change: (rows: MessageItem[]) => MessageItem[]) => record.payload.threadRootId
      ? io.activeThreadRootId(record.chatId) === record.payload.threadRootId && io.setThreadMessages(change, record.chatId)
      : io.setMessagesAndCache(change, record.chatId)
    // Their places on screen follow when the send was sent, as its record keeps it (a file's row keeps when it was staged).
    const operation = record.operation
    const since = Date.parse(operation?.kind === 'attachment' || operation?.kind === 'nativeAttachment' ? operation.committedAt ?? record.enqueuedAt : record.enqueuedAt)
    let previous = record.clientMessageId
    for (const [index, annotations] of rest.entries()) {
      const id = followingMessageId(record.clientMessageId, index + 1)
      if (!outbox.has(id)) {
        // Right after the one before, in this order, however many share the send's millisecond.
        const at = new Date(since + index + 1).toISOString()
        const following: OutboxRecord = { clientMessageId: id, chatId: record.chatId, senderUserId: record.senderUserId,
          payload: { ...record.payload, content: '', contentType: 'text', isThreadRoot: false }, dependsOn: previous,
          preview: { annotations }, state: 'pending', attempts: 0, lastError: null, enqueuedAt: at, updatedAt: at }
        await outbox.enqueue(following)
        if (active && user) onRows(rows => upsertMessageById(rows, outboxRecordToMessage(following, user)))
      }
      previous = id
    }
    if (active) onRows(rows => rows.map(row => row.id === record.clientMessageId ? { ...row, annotations: first } : row))
  }

  const outbox = createChatOutbox(accountOutbox(), {
    position: async (record) => {
      if (!active) throw new Error('outbox scope disposed before durable enqueue')
      const repository = await io.getImRepository()
      if (!active) throw new Error('outbox scope disposed before durable enqueue')
      return outboxMessagePosition(repository, record)
    },
    ack: async (record, delivered) => {
      if (!active) throw new Error('outbox scope disposed before durable ack')
      if (record.operation?.kind === 'topic') {
        if (topicResults.has(record.clientMessageId)) topicResults.set(record.clientMessageId, delivered as CreatedTopic)
        return delivered
      }
      const confirmed = await confirmSentMessage(await io.getImRepository(), record, delivered as MessageItem)
      if (record.operation?.kind === 'attachment') recordSent(record, confirmed, record.operation.commit)
      return confirmed
    },
    prepare: async (record) => {
      await beforeDeliverHooks.get(record.clientMessageId)?.()
      const kept = keptUploads.get(record.clientMessageId)
      if (kept) {
        const { resolveFile, fileReader } = await import('../lib/fileAccess')
        await resolveFile.uploadKept({ item_id: kept }, fileReader(record.senderUserId))
        keptUploads.delete(record.clientMessageId)
      }
      return resolveOutboxRecipients(record, (chatId, userId) => chatService.getDmPeerUserId(chatId, userId))
    },
    deliver: async (record, signal) => {
      await queueFollowingComments(record)
      const operation = record.operation
      if (operation?.kind === 'topic') return topicService.createTopic(operation.input)
      if (operation?.kind === 'upload') throw new UploadAgainError(false)
      let raw: Record<string, unknown> | undefined
      // gugu#4903 A file of a send written together with an earlier file of it: its row came back with that one.
      const together = sentTogether.get(record.clientMessageId)
      if (together) { sentTogether.delete(record.clientMessageId); return together }
      if (operation?.kind === 'attachment') {
        const timing = attachmentTimings.get(record.clientMessageId) ?? attachmentSendTiming(record.clientMessageId, record.chatId)
        raw = await timing.stage('commit', record.attempts + 1, async () => sendTogether(record, signal), signal).catch((error: unknown) => {
          if (!(error instanceof AttachmentsError) || error.route !== 'commit' || error.code !== 'expired') throw error
          // The upload's permit lapsed (a resend long after the first try): its bytes must go up again. If this run still
          // holds the file, that happens at once as the same row; otherwise the row asks for the file again.
          // At most once per send the person started: a file whose upload and commit outlast the permit would loop.
          const held = uploadRetries.has(record.clientMessageId), again = held && !uploadedAgain.has(record.clientMessageId)
          rendererLogger('chat/outbox').warn({ messageId: record.clientMessageId, heldBytes: held, uploadingAgain: again,
            alreadyUploadedAgain: held && !again }, 'attachment commit found its upload permit lapsed')
          if (again) { uploadedAgain.add(record.clientMessageId); uploadAgain.add(record.clientMessageId) }
          throw new UploadAgainError(held)
        })
      }
      if (operation?.kind === 'nativeAttachment') return publishNativeAttachment(record, operation)
      if (fileSendRoute(record) === 'share' || fileSendRoute(record) === 'forward') raw = await sendTogether(record, signal).catch(copyingKept(record))
      if (raw) return authoritativeAttachment(record, messageItemFromRow(raw, record.senderUserId))
      return chatService.sendMessage(record.chatId, record.senderUserId, await contentAsSent(record),
        record.clientMessageId, record.payload.contentType, {
          toUserIds: record.payload.toUserIds, replyToMessageId: record.payload.replyToMessageId,
          threadRootId: record.payload.threadRootId, isThreadRoot: record.payload.isThreadRoot, isWhisper: record.payload.isWhisper,
          ...(operation?.kind === 'forward' && operation.source.kind === 'message' ? { forwardedFromMessageId: operation.source.id } : {}),
          ...(record.preview?.annotations?.length ? withFirstComments({ annotations: record.preview.annotations }) : {}),
        })
    },
    onState: reflectState,
    onSent: (record, acknowledged) => {
      if (record.operation?.kind === 'topic') {
        const topic = acknowledged as CreatedTopic
        if (!topicResults.has(record.clientMessageId)) openTopicChat(topic.chat_id)
        removeRow(record)
        return
      }
      return handleSent(record, acknowledged as MessageItem).catch((err: unknown) => {
        // 连带动作失败(回读/摘要刷新)不影响送达事实——realtime 回显会补;大声记录不静默。
        console.error('[chatOutbox] post-send side effects failed', err)
      })
    },
    onDiscarded: removeRow,
  })

  /**
   * A file this account just sent, once its message is confirmed, opens offline from the bytes it was sent from (main's
   * record). The file lives in its chat's folder, which for a topic is the folder of the chat it came from; a chat not
   * in the list says neither, so nothing is recorded.
   */
  function recordSent(record: OutboxRecord, sent: MessageItem, commit: CommitArgs): void {
    const itemId = sent.file_item_id
    const chat = io.chats().find(item => item.id === record.chatId)
    if (!itemId || !chat || !commit.sha256 || commit.size_bytes === undefined || record.senderUserId !== io.user()?.id) return
    void recordSentFile({ source: 'managed-object', item_id: itemId, chat_id: chat.source_chat_id ?? chat.id,
      file_name: commit.file_name, content_type: commit.content_type || 'application/octet-stream', size_bytes: commit.size_bytes, sha256: commit.sha256 })
      .catch((error: unknown) => rendererLogger('chat/outbox').warn({ error: String(error) }, 'sent file not recorded'))
  }

  /**
   * A file this device keeps (its own file storage setting), published from this device with its message. Publishing
   * again is refused once the message exists (its id is taken), so a replay whose first answer was lost reads the message
   * back instead. After a restart the File is gone: a read-back confirms it, else it is published again from its disk path.
   */
  async function publishNativeAttachment(record: OutboxRecord, { commit: whole, file: onDisk }: Extract<OutboxOperation, { kind: 'nativeAttachment' }>): Promise<MessageItem> {
    const commit = withFirstComments(whole)
    const file = nativeFiles.get(record.clientMessageId)
    const timing = attachmentTimings.get(record.clientMessageId) ?? attachmentSendTiming(record.clientMessageId, record.chatId)
    const readBack = async (): Promise<MessageItem | null> => {
      const row = await chatService.getMessageById(record.clientMessageId, record.senderUserId)
      if (!row || row.seq <= 0 || row.chat_id !== record.chatId || row.sender_user_id !== record.senderUserId) return null
      timing.finish('success', 'readback')
      return { ...row, local_send_state: null, local_send_error: null }
    }
    if (record.attempts > 0 || !file) {
      const sent = await readBack()
      if (sent) return sent
      if (!file && !onDisk) throw new UploadAgainError(false)
    }
    try {
      // gugu#4903 The other files of its send this run holds go with it, as one send (their rows come back here).
      const group = record.preview?.send_group_id
      const members = group && file && record.attempts === 0 ? outbox.pendingFor(record.chatId, record.payload.threadRootId ?? null).filter(member =>
        member.clientMessageId === record.clientMessageId || member.preview?.send_group_id === group && member.state !== 'failed'
          && member.operation?.kind === 'nativeAttachment' && member.attempts === 0 && nativeFiles.has(member.clientMessageId)) : []
      if (members.length > 1) {
        for (const member of members) await queueFollowingComments(member) // as in sendTogether
        const commits = members.map(member => ({ file: nativeFiles.get(member.clientMessageId)!, message: withFirstComments((member.operation as Extract<OutboxOperation, { kind: 'nativeAttachment' }>).commit) }))
        const rows = await timing.stage('commit', 1, async () => publishKeptSend(commits), undefined, { timeoutMs: null })
        if (rows) {
          let own: MessageItem | undefined
          members.forEach((member, index) => {
            const row = authoritativeAttachment(member, messageItemFromRow(rows[index]!, member.senderUserId))
            if (member.clientMessageId === record.clientMessageId) own = row
            else sentTogether.set(member.clientMessageId, row)
          })
          timing.finish('success', 'commit')
          return own!
        }
      }
      const raw = await timing.stage('commit', record.attempts + 1, async () => file
        ? commitPreparedChatAttachment(await attachmentsEndpoint(), { local: file }, commit)
        : publishDiskFile(onDisk!, commit), undefined, { timeoutMs: null })
      // This device now uploads what it sends: only the selected file can go up.
      if (!raw) throw new UploadAgainError(false)
      const row = authoritativeAttachment(record, messageItemFromRow(raw, record.senderUserId))
      timing.finish('success', 'commit')
      return row
    } catch (error) {
      const sent = await readBack().catch(() => null)
      if (sent) return sent
      throw error
    }
  }

  /** Sends a failed row again: its bytes again when this run holds them and they never went up (or went stale), else its commit. */
  function resend(clientMessageId: string): void {
    if (!active) return
    const again = uploadRetries.get(clientMessageId)
    if (again) {
      void outbox.resumeUpload(clientMessageId).then((resumed) => {
        if (uploadRetries.get(clientMessageId) !== again) return
        // Its bytes went up and only the commit failed: the ordinary retry resends that, keeping the bytes in hand in
        // case that commit finds the upload gone.
        if (!resumed) return outbox.retry(clientMessageId)
        uploadRetries.delete(clientMessageId)
        // This upload is the one a send may make: should its commit still find the permit lapsed, the row stops.
        uploadedAgain.add(clientMessageId)
        again()
      }).catch((err: unknown) => { if (active) rendererLogger('chat/outbox').error({ messageId: clientMessageId, error: err }, 'upload retry failed') })
      return
    }
    void outbox.retry(clientMessageId).catch((err: unknown) => { if (active) console.error('[chatOutbox] retry failed', err) })
  }

  const wiring: OutboxWiring = {
    outbox,
    async stageAttachment(message, dependsOn) {
      await outbox.stageUpload(outboxRecordForMessage(message, { kind: 'upload' }, dependsOn))
    },
    async commitAttachment(message, prepared, commit, timing = attachmentSendTiming(message.id, message.chat_id), dependsOn, uploadAgainWith) {
      // The bytes stay in hand until the row is sent: a commit that finds its upload gone sends them again.
      if (uploadAgainWith) uploadRetries.set(message.id, uploadAgainWith)
      attachmentTimings.set(message.id, timing)
      const committedAt = new Date().toISOString()
      const operation: OutboxOperation = 'staging_key' in prepared
        ? { kind: 'attachment', commit: { ...commit, staging_key: prepared.staging_key, sha256: prepared.sha256, size_bytes: prepared.size_bytes, ...message.image_dimensions }, committedAt }
        : { kind: 'nativeAttachment', commit, file: diskFileOf(prepared.local), committedAt }
      if ('local' in prepared) nativeFiles.set(message.id, prepared.local)
      const record = outboxRecordForMessage(message, operation, dependsOn)
      if (await outbox.commitUpload(record)) await queueFollowingLater(record)
      else nativeFiles.delete(message.id)
    },
    async failAttachmentUpload(messageId, error, reason, retry) {
      // Discarded meanwhile: no row is left to retry from.
      if (!outbox.has(messageId)) return
      uploadRetries.set(messageId, retry)
      await outbox.failUpload(messageId, error, reason)
    },
    async forward(source, targetChatId, senderUserId, opts) {
      const target = io.chats().find(chat => chat.id === targetChatId)
      // `part`: a file going ahead of the task card that names it — no recipients or send group of its own (the card has them).
      const send = async (source: Parameters<OutboxWiring['forward']>[0], { part = false, copies }: { part?: boolean; copies?: ForwardedCopy[] } = {}) => {
        const file = 'itemId' in source
        // A folder file's row is drawn as the file it is (a file card), as a forwarded file message's is: one that does not
        // go says why on the file, not as a bare line.
        const message: MessageItem = { ...(file ? { content: attachmentEnvelope(source.name, 0, resolveFileMimeType({ name: source.name })), content_type: 'attachment' as const, file_item_id: source.itemId } : source),
          id: crypto.randomUUID(), chat_id: targetChatId, sender_user_id: senderUserId,
          to_user_ids: !part && opts?.toUserIds?.length ? opts.toUserIds : null, is_whisper: false, thread_root_id: null, reply_to_message_id: null, is_thread_root: false,
          seq: -1, created_at: new Date().toISOString(), reactions: [], is_mine: true, local_send_state: 'sending',
          retracted_at: null, delivered: false, delivery_status: null, send_group_id: part ? null : opts?.sendGroup?.id ?? null, send_group_size: part ? null : opts?.sendGroup?.size ?? null, local_send_index: part ? undefined : opts?.sendGroup?.index }
        const record = outboxRecordForMessage(message, { kind: 'forward', source: file
          ? { kind: 'file', id: source.itemId }
          : { kind: 'message', id: source.id, copies } })
        record.payload.resolveDmPeer = !record.payload.toUserIds && target?.kind === 'dm'
        const group = part ? undefined : opts?.sendGroup
        if (!group) {
          await outbox.enqueue(record)
          io.appendMessage(outboxRecordToMessage(record, io.user()!))
          return message.id
        }
        // gugu#4903 The copies of one send are held until all of them are queued, then drawn and sent together.
        await outbox.stageUpload(record)
        const held = [...forwardsHeld.get(group.id) ?? [], record]
        if (held.length < group.size) { forwardsHeld.set(group.id, held); return message.id }
        forwardsHeld.delete(group.id)
        for (const copy of held) await outbox.commitUpload(copy)
        for (const copy of held) io.appendMessage(outboxRecordToMessage(copy, io.user()!))
        return message.id
      }
      const card = !('itemId' in source) && source.content_type === 'card' ? parseComposerCard(source.content) : null
      // A task's files go first, each by reference as any forwarded file goes; the card follows them and links the copies
      // they made where it lands (`taskCardWithCopies`, as it is sent).
      const copies: ForwardedCopy[] = []
      for (const ref of card?.type === 'task' ? readFileLinkLines(card.text).files : []) {
        copies.push({ itemId: ref.itemId, messageId: await send({ itemId: ref.itemId, name: ref.name, document: false }, { part: true }) })
      }
      await send(source, { copies: copies.length ? copies : undefined })
    },
    async createTopic(input, senderUserId) {
      const id = crypto.randomUUID()
      const record = outboxRecordForMessage({ id, chat_id: input.sourceChatId, sender_user_id: senderUserId,
        content: input.name || i18n.t('history.createTopic', { ns: 'messaging' }), content_type: 'system' } as MessageItem,
        { kind: 'topic', input: { ...input, topicId: id } })
      record.dependsOn = input.sourceMessageId
      topicResults.set(id, undefined)
      try {
        await outbox.enqueue(record)
        io.appendMessage(outboxRecordToMessage(record, io.user()!))
        try { await outbox.delivered(id) } catch { return null } // durable failure is actionable in the existing row
        const created = topicResults.get(id)
        if (!created) throw new Error('Topic creation was not acknowledged')
        return created
      } finally { topicResults.delete(id) }
    },
    dispose() {
      active = false
      for (const failure of failures.values()) failure.discard()
      failures.clear()
      beforeDeliverHooks.clear()
      keptUploads.clear()
      nativeFiles.clear()
      attachmentTimings.clear()
      topicResults.clear()
      uploadRetries.clear()
      forgetSentFiles()
      outbox.dispose()
    },
    async enqueue(input) {
      const nowIso = new Date().toISOString()
      const record: OutboxRecord = {
        clientMessageId: input.id,
        chatId: input.chatId,
        senderUserId: input.senderUserId,
        payload: {
          content: input.content,
          contentType: input.contentType ?? 'text',
          toUserIds: input.toUserIds,
          replyToMessageId: input.replyToMessageId,
          threadRootId: input.threadRootId,
          isThreadRoot: input.isThreadRoot,
          isWhisper: input.isWhisper,
          ...(input.resolveDmPeer ? { resolveDmPeer: true } : {}),
        },
        dependsOn: input.dependsOn ?? input.replyToMessageId ?? undefined,
        // The comments are the message's, as its files are: kept with the record, sent with it, drawn while it waits.
        ...(input.annotations?.length ? { preview: { annotations: input.annotations } } : {}),
        state: 'pending',
        attempts: 0,
        lastError: null,
        enqueuedAt: nowIso,
        updatedAt: nowIso,
      }
      if (input.beforeDeliver) beforeDeliverHooks.set(record.clientMessageId, input.beforeDeliver)
      chatSendTimings.set(input.id, { submit: input.submittedAt ?? performance.now() })
      try {
        await outbox.enqueue(record)
        if (!active) chatSendTimings.delete(input.id)
      } catch (err) {
        finishChatSendTiming(input.id)
        // enqueue 拒绝 ⇒ outbox 无归属:撤掉 chat.tsx 先行插入的同 id 乐观行(否则留下永远「发送中」
        // 的幽灵气泡),失败意图的唯一归属是 composer 草稿(InputArea 的回滚恢复)。
        if (active) removeRow(record)
        throw err
      }
      if (active) await queueFollowingLater(record)
    },
    restoreAndWatch() {
      if (!active) return () => {}
      const resumeUploads = () => void resumeAttachmentUploads().catch((err: unknown) => rendererLogger('chat/outbox').error({ error: String(err) }, 'attachment upload resume failed'))
      void (async () => {
        // @@@legacy-chat-outbox — rows an older build queued in the IM cache move into the outbox once, keeping their order.
        await takeLegacyOutboxRecords(await io.getImRepository(), (record) => outbox.enqueue(record))
        const records = await outbox.restore()
        if (!active) return
        // Sent files whose bytes have not reached the server go up now from this device's copy, behind their delivered messages.
        resumeUploads()
        const user = io.user()
        if (!user) return
        for (const record of records) {
          if (record.payload.threadRootId) continue // 话题行在 openThread 时经 injectThreadOutboxRows 注入
          const row = { ...outboxRecordToMessage(record, user), local_send_retryable: retryable(record) }
          io.setMessagesAndCache((prev) => upsertMessageById(prev, row), record.chatId)
        }
      })().catch((err: unknown) => { if (active) console.error('[chatOutbox] restore failed', err) })
      // The outbox sends failed rows again on recovery itself; the bytes of sent files are this wiring's to resume.
      return link.onBack(() => { if (active) resumeUploads() })
    },
    injectThreadOutboxRows(chatId, rootId) {
      const user = io.user()
      if (!user) return
      const rows = outbox.pendingFor(chatId, rootId).map((r) => ({ ...outboxRecordToMessage(r, user), local_send_retryable: retryable(r) }))
      if (rows.length === 0) return
      io.setThreadMessages((prev) => rows.reduce((list, row) => upsertMessageById(list, row), prev), chatId)
    },
    retrySend(clientMessageId) {
      // The person resends: the row may upload itself again once more.
      uploadedAgain.delete(clientMessageId)
      resend(clientMessageId)
    },
    discardSend(clientMessageId) {
      if (active) void outbox.discard(clientMessageId).catch((err: unknown) => { if (active) console.error('[chatOutbox] discard failed', err) })
    },
  }
  return wiring
}
