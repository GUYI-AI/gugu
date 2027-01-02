// @@@send-outbox — chat messages (text, cards, files, forwards, new topics) as the outbox kind `chatMessage`. The outbox
// (lib/outbox) owns persistence, lanes, retries, the deadline and the account; this file only says what a chat send is:
//   · lane = the chat: messages of one chat go in order, other chats are not held up;
//   · a file still uploading keeps its place in the lane (its row waits for its commit, so does what was sent after it);
//   · a send that follows another (the files sent with a text, a forwarded source, a topic's source) waits for it;
//   · the id is the message id (client_message_id): every send of the same row converges on one message.
// The chat store reads each write as an OutboxRecord, the shape its optimistic rows are drawn from.

import type { OutboxRecord } from '../lib/imRepository'
import { i18n } from '@/i18n'
import { OUTBOX_TIMEOUT_MS, OutboxRejected, OutboxTimeout, failureOf, type Outbox, type OutboxFailure, type OutboxItem } from '../lib/outbox'
import { chatSendTimings, finishChatSendTiming } from '../lib/chatSendTiming'
import { folderRuleSendRefusal } from '../lib/files/folderRuleRefusal'
import { chatSendFailureReason } from '../components/chat/chatSendFailureNotice'
import { AttachmentsError } from '@gugu/core/cloud/attachmentsApi'
import { transferRefusalReason } from '@gugu/core/cloud/transferBudget'

const CHAT_MESSAGE = 'chatMessage'
/** Failure codes of a file refused for what it is: the same bytes get the same answer. */
const FOLDER_RULE = 'folder-rule'
const TOO_LARGE = 'too-large'
const finalCode = (error: unknown): string | undefined => folderRuleSendRefusal(error) ? FOLDER_RULE
  : error instanceof AttachmentsError && (error.code === 'too_large' || error.status === 413) ? TOO_LARGE : undefined
/** A native publication hashes and records the file on this device first; it gets longer than a request. */
const NATIVE_PUBLICATION_MS = 10 * 60_000

/** What is stored: the record without the outbox's own state. */
export type ChatSend = Omit<OutboxRecord, 'clientMessageId' | 'dependsOn' | 'dependencyDiscarded' | 'resendRefused' | 'state' | 'attempts' | 'lastError' | 'updatedAt'> & {
  /** The file's bytes are being declared: the row holds its lane until its commit. */
  uploading?: true
}

/** Thrown by `deliver` when the row's uploaded bytes can no longer be sent: the row fails as one whose file must go up again. */
export class UploadAgainError extends OutboxRejected {
  /** `held`: this run still holds the file, so the person can resend it; otherwise it must be selected again. */
  constructor(readonly held: boolean) {
    super(held ? i18n.t('composer.failureReason.timeout', { ns: 'messaging' }) : i18n.t('outbox.selectFileAgain', { ns: 'messaging' }), 'needs-file')
  }
}

const needsFile = (item: OutboxItem<ChatSend>) => item.state === 'failed' && item.failure?.reason === 'needs-file'
/** Refused for what the file is, so why stays said and sending it again is not offered. */
const refusedForGood = (item: OutboxItem<ChatSend>) => item.failure?.code === FOLDER_RULE || item.failure?.code === TOO_LARGE

export function recordOf(item: OutboxItem<ChatSend>): OutboxRecord {
  const { uploading, ...payload } = item.payload
  return {
    ...payload,
    // A row whose bytes must go up again is an upload again, whatever it was committing.
    ...(needsFile(item) ? { operation: { kind: 'upload' as const } } : {}),
    clientMessageId: item.id,
    ...(item.dependsOn[0] ? { dependsOn: item.dependsOn[0] } : {}),
    ...(item.failure?.reason === 'dependency' ? { dependencyDiscarded: true } : {}),
    ...(refusedForGood(item) ? { resendRefused: true } : {}),
    state: item.state === 'failed' ? 'failed' : uploading ? 'uploading' : item.state === 'sending' ? 'sending' : 'pending',
    attempts: item.attempts,
    lastError: item.failure?.message ?? null,
    updatedAt: payload.enqueuedAt,
  }
}

function sendOf(record: OutboxRecord, uploading: boolean): ChatSend {
  const { clientMessageId: _id, dependsOn: _dependsOn, dependencyDiscarded: _discarded, resendRefused: _refused, state: _state, attempts: _attempts, lastError: _error, updatedAt: _updated, ...send } = record
  return uploading ? { ...send, uploading: true } : send
}

export interface ChatOutboxDeps {
  /** Before each attempt, outside its deadline: the session made ready, the DM peer resolved. */
  prepare?(record: OutboxRecord): Promise<OutboxRecord>
  /** Sends the record; idempotent on its id. Returns the authoritative row. */
  deliver(record: OutboxRecord, signal: AbortSignal): Promise<unknown>
  /** Durable completion: the confirmed message written where it is read, before the write leaves the outbox. */
  ack?(record: OutboxRecord, delivered: unknown): Promise<unknown>
  /** Every change of a write → its optimistic row. */
  onState(record: OutboxRecord): void
  /** Confirmed: side effects (watermark, preview). The write has left the outbox. */
  onSent(record: OutboxRecord, acknowledged: unknown): void | Promise<void>
  onDiscarded(record: OutboxRecord): void
  /** The position a new row takes in its conversation (kept in the record until it is confirmed). */
  position?(record: OutboxRecord): Promise<OutboxRecord>
}

export interface ChatOutbox {
  dispose(): void
  /** Durable enqueue: resolves once on disk, not when delivered. */
  enqueue(record: OutboxRecord): Promise<void>
  retry(clientMessageId: string): Promise<void>
  /** A file row that keeps its place while its bytes are declared. */
  stageUpload(record: OutboxRecord): Promise<void>
  commitUpload(record: OutboxRecord): Promise<boolean>
  has(clientMessageId: string): boolean
  /** `reason`: what the failed row says; absent, the file must be selected again. */
  failUpload(clientMessageId: string, error: unknown, reason?: string): Promise<void>
  /** A failed upload whose bytes this run still holds goes back to uploading; false when it is no longer a failed upload. */
  resumeUpload(clientMessageId: string): Promise<boolean>
  discard(clientMessageId: string): Promise<void>
  /** The account's chat writes once loaded; uploads interrupted by a restart now need their file again. */
  restore(): Promise<OutboxRecord[]>
  pendingFor(chatId: string): OutboxRecord[]
  /** Resolves when confirmed; rejects when it fails or is discarded. */
  delivered(clientMessageId: string): Promise<void>
}

export function createChatOutbox(outbox: Outbox, deps: ChatOutboxDeps): ChatOutbox {
  const chatItem = (id: string) => {
    const item = outbox.get<ChatSend>(id)
    return item?.kind === CHAT_MESSAGE ? item : undefined
  }
  const unregister = registerChatMessageKind(outbox, deps)

  async function put(record: OutboxRecord, uploading: boolean): Promise<void> {
    const positioned = deps.position ? await deps.position(record) : record
    await outbox.enqueue(CHAT_MESSAGE, sendOf(positioned, uploading), { id: record.clientMessageId, ...(record.dependsOn ? { dependsOn: [record.dependsOn] } : {}) })
    const timing = chatSendTimings.get(record.clientMessageId); if (timing) timing.enqueue = performance.now()
  }

  return {
    dispose: unregister,
    enqueue: (record) => put(record, record.state === 'uploading'),
    stageUpload: (record) => put(record, true),
    has: (id) => !!chatItem(id),
    async retry(id) {
      const item = chatItem(id)
      if (!item || item.state !== 'failed' || item.failure?.reason === 'dependency' || needsFile(item) || item.payload.operation?.kind === 'upload') return
      await outbox.retry(id)
    },
    ...chatUploadActions(outbox, chatItem),
    async discard(id) {
      finishChatSendTiming(id)
      if (chatItem(id)) await outbox.discard(id)
    },
    restore: () => restoreChatOutbox(outbox, chatItem),
    pendingFor: (chatId) => (outbox.items() as OutboxItem<ChatSend>[])
      .filter((item) => item.kind === CHAT_MESSAGE && item.payload.chatId === chatId)
      .map(recordOf),
    delivered: async (id) => { await outbox.settled(id) },
  }
}

type ChatItemLookup = (id: string) => OutboxItem<ChatSend> | undefined

/** Another file of this row's send is still being prepared (its bytes declared, or a forward's copies still being queued). */
function sendStillPreparing(outbox: Outbox, item: OutboxItem<ChatSend>): boolean {
  const group = item.payload.preview?.send_group_id
  return !!group && (outbox.items() as OutboxItem<ChatSend>[]).some(other => other.id !== item.id && other.kind === CHAT_MESSAGE
    && other.lane === item.lane && other.payload.preview?.send_group_id === group && other.payload.uploading && other.state !== 'failed')
}

function registerChatMessageKind(outbox: Outbox, deps: ChatOutboxDeps): () => void {
  return outbox.register<ChatSend, unknown>({
    name: CHAT_MESSAGE,
    lane: (send) => `chat:${send.chatId}`,
    // gugu#4903 A file of a send waits while another file of it is still being prepared: the send is written together.
    ready: (item) => !item.payload.uploading && !sendStillPreparing(outbox, item),
    timeoutMs: (item) => item.payload.operation?.kind === 'nativeAttachment' ? NATIVE_PUBLICATION_MS : OUTBOX_TIMEOUT_MS,
    prepare: deps.prepare && (async (item) => {
      const record = recordOf(item)
      const prepared = await deps.prepare!(record)
      return prepared === record ? item : { ...item, payload: sendOf(prepared, false) }
    }),
    async send(item, signal) {
      const delivered = await deps.deliver(recordOf(item), signal)
      const timing = chatSendTimings.get(item.id); if (timing) timing.response = performance.now()
      return delivered
    },
    complete: deps.ack && ((item, delivered) => deps.ack!(recordOf(item), delivered)),
    failure: (error): OutboxFailure => {
      if (error instanceof OutboxTimeout) return { reason: 'unreachable', message: i18n.t('outbox.deliveryTimeout', { ns: 'messaging', seconds: OUTBOX_TIMEOUT_MS / 1000 }), unserved: true }
      // A file refused by a folder rule when it is committed says what the rule's author wrote, as a refused upload does.
      const refused = folderRuleSendRefusal(error)
      if (refused) return { ...failureOf(error), message: refused, code: FOLDER_RULE }
      if (finalCode(error) === TOO_LARGE) return { reason: 'rejected', message: chatSendFailureReason(error, i18n.getFixedT(null, 'messaging')), code: TOO_LARGE }
      // A folder file forwarded after it was deleted: said in words, as a forwarded message whose file is gone is.
      if (error instanceof AttachmentsError && error.code === 'workspace_item_not_found') return { ...failureOf(error), message: i18n.t('forward.fileGone', { ns: 'messaging' }) }
      // Retrying a missing configuration or an exhausted allowance cannot make the transfer succeed.
      const refusal = transferRefusalReason(error)
      if (refusal) return { reason: 'rejected', message: refusal }
      return failureOf(error)
    },
    blocked: (item, source) => i18n.t(source.failure?.reason === 'dependency' ? 'outbox.sourceDiscarded' : item.payload.operation?.kind === 'forward' ? 'outbox.sourceNotSent' : 'outbox.followedNotSent', { ns: 'messaging' }),
    onState: (item) => deps.onState(recordOf(item)),
    onAck: (item, acknowledged) => {
      finishChatSendTiming(item.id, true)
      // Side effects have no deadline (a summary refresh): never awaited by the lane; their failure reports itself.
      void Promise.resolve(deps.onSent(recordOf(item), acknowledged)).catch((error) => console.error('[chatOutbox] onSent side effects failed', error))
    },
    onDiscard: (item) => deps.onDiscarded(recordOf(item)),
  })
}

function chatUploadActions(outbox: Outbox, chatItem: ChatItemLookup): Pick<ChatOutbox, 'commitUpload' | 'failUpload' | 'resumeUpload'> {
  return {
    async commitUpload(record) {
      const item = chatItem(record.clientMessageId)
      if (!item?.payload.uploading || item.state === 'failed') return false
      return !!await outbox.edit(record.clientMessageId, { ...sendOf(record, false), enqueuedAt: item.payload.enqueuedAt, preview: { ...record.preview, local_timeline: item.payload.preview?.local_timeline } })
    },
    async failUpload(id, error, reason) {
      if (!chatItem(id)) return
      const code = finalCode(error)
      await outbox.fail(id, { reason: 'needs-file', message: reason ?? i18n.t('outbox.selectFileAgain', { ns: 'messaging' }), ...(code ? { code } : {}) })
    },
    async resumeUpload(id) {
      const item = chatItem(id)
      if (!item || item.state !== 'failed' || item.failure?.reason === 'dependency') return false
      const kind = item.payload.operation?.kind
      if (!needsFile(item) && kind !== 'upload' && kind !== 'nativeAttachment') return false
      if (!await outbox.edit(id, { ...item.payload, operation: { kind: 'upload' }, uploading: true })) return false
      await outbox.retry(id)
      return true
    },
  }
}

async function restoreChatOutbox(outbox: Outbox, chatItem: ChatItemLookup): Promise<OutboxRecord[]> {
  await outbox.loaded()
  const records: OutboxRecord[] = []
  for (const item of outbox.items() as OutboxItem<ChatSend>[]) {
    if (item.kind !== CHAT_MESSAGE) continue
    // An upload's bytes lived only in the run that was sending them: whatever it failed with then, now the file must
    // be selected again — unless the file itself was refused, which selecting it again would not change.
    const selectAgain = i18n.t('outbox.selectFileAgain', { ns: 'messaging' })
    if (!refusedForGood(item) && (item.payload.uploading || needsFile(item)) && item.failure?.message !== selectAgain) await outbox.fail(item.id, { reason: 'needs-file', message: selectAgain })
    records.push(recordOf(chatItem(item.id) ?? item))
  }
  return records
}
