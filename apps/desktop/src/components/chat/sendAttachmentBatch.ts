import type { OutboxWiring } from '../../store/chatOutboxWiring'
import type { MessageItem } from '@gugu/core/shared/types/chat'
import type { TurnAnnotation } from '@gugu/session-core/acp/client'
import { formatAttachmentMetadata, inferAttachmentKind, resolveFileMimeType, sniffFileMimeType } from '@gugu/core/shared/ui/attachmentModels'
import { rendererLogger } from '../../lib/log'
import { acquireFilePreview, imageSize } from '../../lib/imagePreview'
import { videoSize } from '../../lib/files/video'
import { SEND_GROUP_MAX_FILES, type AttachmentsEndpoint } from '@gugu/core/cloud/attachmentsApi'
import { attachmentsEndpoint, prepareChatAttachment, type PreparedChatAttachment } from '../../lib/attachmentsEndpoint'
import { attachmentSendTiming, retryAttachmentUpload, type AttachmentSendTiming } from '../../lib/attachmentSendTiming'
import { holdSentFile, dropSentFile, replaceSentFile } from '../../lib/sentFileCopies'
import { chatSendFailureReason } from './chatSendFailureNotice'
import { i18n } from '@/i18n'

// A file is declared (its sha256, a plan) before its row commits; its bytes go up behind the message (attachmentUploads).
// The composer lets go as soon as the rows are on screen: sending belongs to the rows, never to the composer.
// Declaring takes the attempt's signal itself; the endpoint is not bound to it, since the preview it offers goes up after.
function prepareAll(files: (() => Promise<File>)[], endpoint: Promise<AttachmentsEndpoint>, scope: { chat_id: string; as: string; is_whisper?: boolean }, timings: AttachmentSendTiming[]): Promise<PreparedChatAttachment>[] {
  return files.map((going, index) => {
    const prepared = going().then(file => retryAttachmentUpload(attempt => timings[index].stage('prepare', attempt, signal => endpoint.then(endpoint =>
      prepareChatAttachment(endpoint, file, { ...scope, message_id: timings[index].clientId }, signal)))))
    prepared.catch(() => timings[index].finish('failed', 'prepare'))
    return prepared
  })
}

/** What the send says beside its files, carried by the last one: the typed caption and the comments. */
type Words = { caption?: string; annotations?: TurnAnnotation[] }

const rowContent = (file: File, previewUrl: string, caption?: string) => formatAttachmentMetadata({
  kind: inferAttachmentKind(file),
  fileName: file.name || 'file',
  mimeType: resolveFileMimeType(file),
  url: previewUrl,
  sizeBytes: file.size,
  caption,
})

function placeholderRow(file: File, dimensions: MessageItem['image_dimensions'], words: Words | undefined, args: { chatId: string; senderId: string; toUserIds: string[] | null; isWhisper?: boolean; replyToMessageId?: string | null; isSticker?: true; readOnly?: ReadonlySet<File> }, sendGroup?: SendGroup) {
  const preview = acquireFilePreview(file)
  const previewUrl = preview.url
  const message: MessageItem = {
    id: crypto.randomUUID(),
    chat_id: args.chatId,
    sender_user_id: args.senderId,
    to_user_ids: args.toUserIds,
    is_whisper: !!args.isWhisper,
    seq: -1,
    content: rowContent(file, previewUrl, words?.caption),
    content_type: 'attachment',
    ...(args.isSticker ? { is_sticker: true } : {}),
    reply_to_message_id: args.replyToMessageId ?? null,
    thread_root_id: null,
    is_thread_root: false,
    retracted_at: null,
    created_at: new Date().toISOString(),
    reactions: [],
    is_mine: true,
    delivered: false,
    delivery_status: null,
    local_send_state: 'sending',
    ...(dimensions ? { image_dimensions: dimensions } : {}),
    ...(sendGroup ? { send_group_id: sendGroup.id, send_group_size: sendGroup.size, local_send_index: sendGroup.index } : {}),
    ...(words?.annotations?.length ? { annotations: words.annotations } : {}),
  }
  // The row reads its file from this device until it is delivered (then under its committed address) or discarded.
  holdSentFile(message.id, file, previewUrl, dimensions ?? undefined, preview.release)
  const row = {
    message, readOnly: !!args.readOnly?.has(file),
    release: () => { dropSentFile(message.id) },
    /** `copy` goes in the file's place: the message becomes that file's, under the picture already on screen. */
    goAs: async (copy: File): Promise<File> => {
      if (copy === file) return file
      const size = await pictureSize(copy)
      row.message = { ...message, content: rowContent(copy, previewUrl, words?.caption), ...(size ? { image_dimensions: size } : {}) }
      replaceSentFile(message.id, copy)
      return copy
    },
  }
  return row
}

type BatchArgs = {
  files: File[]
  chatId: string
  senderId: string
  toUserIds: string[] | null
  isWhisper?: boolean
  replyToMessageId?: string | null
  isSticker?: true
  caption?: string
  annotations?: TurnAnnotation[]
  /** The files among them sent read-only: the commit makes each a file nobody can change. */
  readOnly?: ReadonlySet<File>
  /** The photos among them that go as a smaller copy still being made: their rows do not wait for it. */
  smaller?: ReadonlyMap<File, () => Promise<File>>
  outbox: Pick<OutboxWiring, 'stageAttachment' | 'commitAttachment' | 'failAttachmentUpload'> & { outbox: Pick<OutboxWiring['outbox'], 'discard'> }
  appendMessage: (message: MessageItem) => void
}
type StagedRow = ReturnType<typeof placeholderRow>
/** #2581 Files sent at once are one message: their rows share one id and say how many files the send holds. */
type SendGroup = { id: string; size: number; index: number }

/** Each file's send: every SEND_GROUP_MAX_FILES files in a row are one send; a file left on its own is no send of several. */
function sendGroupsOf(count: number): (SendGroup | undefined)[] {
  const groups: (SendGroup | undefined)[] = []
  for (let start = 0; start < count; start += SEND_GROUP_MAX_FILES) {
    const size = Math.min(SEND_GROUP_MAX_FILES, count - start)
    const id = crypto.randomUUID()
    for (let index = 0; index < size; index++) groups.push(size > 1 ? { id, size, index } : undefined)
  }
  return groups
}

/**
 * Puts one row per file on screen, owned by the outbox, and returns the last row's id once they are there. Several files
 * are one send (#2581), up to SEND_GROUP_MAX_FILES of them, then the next send: their rows share a group and the text rides on the
 * last file, so the conversation shows one message per send. Each is declared, then the send's files are committed
 * together, and their bytes go up behind the message; a file that cannot be declared fails on its own row.
 * Throws only when no row was kept: the files then still belong to whoever passed them.
 */
export async function sendAttachmentBatch(args: BatchArgs): Promise<string | undefined> {
  if (!args.files.length) return undefined
  if (args.isSticker && args.files.length !== 1) throw new Error('A sticker send takes one attachment')
  await Promise.all(args.files.map(sniffFileMimeType))
  // The text is the message's, written under all of it: it rides on the last file, whatever kind it is.
  const captionIndex = args.files.length - 1
  const words: Words = { caption: args.caption, ...(args.annotations?.length ? { annotations: args.annotations } : {}) }
  const sendGroups = sendGroupsOf(args.files.length)
  // gugu#4903 Every picture is measured before any row is drawn, and the rows are drawn together: the send takes its
  // final shape in its first frame.
  const sizes = await Promise.all(args.files.map(pictureSize))
  const rows: StagedRow[] = []
  try {
    for (const [fileIndex, file] of args.files.entries()) {
      const row = placeholderRow(file, sizes[fileIndex], fileIndex === captionIndex ? words : undefined, args, sendGroups[fileIndex])
      rows.push(row)
      // Durable ownership precedes visibility; uploading does not block the lane.
      await args.outbox.stageAttachment(row.message)
    }
    for (const row of rows) args.appendMessage(row.message)
  } catch (error) {
    // A partially staged batch never leaves an upload marker with no upload task behind.
    for (const row of rows) {
      await args.outbox.outbox.discard(row.message.id)
      row.release()
    }
    throw error
  }
  const endpoint = attachmentsEndpoint()
  endpoint.catch(() => undefined) // each row reports it through its own upload
  const timings = rows.map(row => attachmentSendTiming(row.message.id, args.chatId))
  const going = args.files.map((file, index) => goingFile(file, rows[index], args.smaller?.get(file)))
  const prepared = prepareAll(going, endpoint, { chat_id: args.chatId, as: args.senderId, is_whisper: args.isWhisper }, timings)
  // The words go with the files that are sent: a file the server refuses fails on its own row and goes later on its own,
  // so the words ride on the last file of the last send that the server took (its own row, if it took none).
  const lastSend = args.files.length - (sendGroups.at(-1)?.size ?? 1)
  void (async () => {
    let captioned = captionIndex
    // Commits keep the files' order; the outbox writes a send's files together once none of them is still being prepared.
    for (const [index, row] of rows.entries()) {
      if (index === lastSend) captioned = await lastTaken(prepared, lastSend) ?? captionIndex
      await commitWhenPrepared(args, going[index], row, prepared[index], timings[index], index === captioned ? words : undefined, sendGroups[index])
    }
  })().catch((error: unknown) => rendererLogger('chat/send').error({ chatId: args.chatId, error: String(error) }, 'attachment failure not recorded'))
  return rows.at(-1)?.message.id
}

/** A picture or video is drawn at its own size from the row's first frame. */
function pictureSize(file: File) {
  return resolveFileMimeType(file).startsWith('video/') ? videoSize(file) : inferAttachmentKind(file) === 'image' ? imageSize(file) : Promise.resolve(undefined)
}

/** The file a row sends: the one picked, or its smaller copy once made. A copy that failed is made again when asked again. */
function goingFile(file: File, row: StagedRow, smaller?: () => Promise<File>): () => Promise<File> {
  let going: Promise<File> | undefined
  return () => going ??= (smaller ? smaller().then(row.goAs) : Promise.resolve(file)).catch((error: unknown) => {
    going = undefined
    throw error
  })
}

/** The last of the files from `from` on whose declaring the server took, if any. */
async function lastTaken(prepared: Promise<PreparedChatAttachment>[], from: number): Promise<number | undefined> {
  const index = (await Promise.allSettled(prepared.slice(from))).findLastIndex(result => result.status === 'fulfilled')
  return index === -1 ? undefined : from + index
}

async function commitWhenPrepared(args: BatchArgs, going: () => Promise<File>, row: StagedRow, preparing: Promise<PreparedChatAttachment>, timing: AttachmentSendTiming, words: Words | undefined, sendGroup: SendGroup | undefined): Promise<void> {
  // Declares the same file again under the same row, signed in afresh (it may be much later): a resend after it failed,
  // or after the commit found the upload's permit lapsed.
  const uploadAgain = () => {
    const again = attachmentSendTiming(row.message.id, args.chatId)
    const [retried] = prepareAll([going], attachmentsEndpoint(), { chat_id: args.chatId, as: args.senderId, is_whisper: args.isWhisper }, [again])
    void commitWhenPrepared(args, going, row, retried, again, words, sendGroup)
      .catch((failure: unknown) => rendererLogger('chat/send').error({ chatId: args.chatId, error: String(failure) }, 'attachment failure not recorded'))
  }
  try {
    const prepared = await preparing
    const file = await going()
    await args.outbox.commitAttachment(row.message, prepared, {
      message_id: row.message.id, chat_id: args.chatId, sender_user_id: args.senderId,
      file_name: file.name || 'file', content_type: resolveFileMimeType(file),
      reply_to_message_id: args.replyToMessageId ?? null, thread_root_id: null,
      is_thread_root: false, is_whisper: !!args.isWhisper,
      // No one named: no list, as a text sends none, so a reply to your own message goes where that message went.
      ...(args.toUserIds ? { to_user_ids: args.toUserIds } : {}),
      ...(words?.caption ? { caption: words.caption } : {}),
      ...(words?.annotations?.length ? { annotations: words.annotations } : {}),
      ...(sendGroup ? { send_group_id: sendGroup.id, send_group_size: sendGroup.size } : {}),
      ...(row.readOnly ? { read_only: true } : {}),
      ...(row.message.is_sticker ? { is_sticker: true } : {}),
    }, timing, undefined, uploadAgain)
  } catch (error) {
    rendererLogger('chat/send').error({ chatId: args.chatId, messageId: row.message.id, error: String(error) }, 'attachment send failed')
    await args.outbox.failAttachmentUpload(row.message.id, error, chatSendFailureReason(error, i18n.getFixedT(null, 'messaging')), uploadAgain)
  }
}
