/**
 * delivery-routing S2b —— 聊天消息的读者(pull/收件箱模型)。
 *
 * agent 的会话是一个读者:云端聊天是唯一耐久层(消息本体 + last_read_seq 水位 + 逐条精确读行),
 * 本机不保存聊天消费水位;归档只额外持久记录拒投 ID,不伪造已读。
 * 四个触发(nudge / 回合结束 / 会话唤醒完成 / 开机扫)
 * 都收敛到 pullAgentInbox:按 (chat, seq) 顺序拉出该交给这个 agent 的未读 —— 「这条消息唤醒谁」由云端
 * 唯一的谓词 chat.message_wakes_agent 回答(投递触发器与 pull_agent_inbox 共用),reader 不做资格判断 ——,逐条 admission
 * (每条消息保留自己完整的 <gugu_delivery> 段),按 transport 的交付边界进入注入口:idle-only 行逐条进入收件会话队列,
 * 由队列 drain 调用唯一 mergeDeliveryEnvelopes producer;next-tool-call 行没有 gugu 侧队列,在 steer admission
 * 处用同一 producer 合成当次可见批次。云端行受理后按 seq 序推进游标(mark_read_on_deliver);
 * App 行受理后按 key 确认。都先注入后确认,注入失败不会静默丢失。
 *
 * 去重 = 游标单调:floor 是水位,已消费排除靠精确读行(水位的 gap gate 只看「中间存在他人消息」,
 * whisper 也计入,可以永久停滞 —— 生产现状 #1529B,所以精确读行才是逐条消费事实;两者都在
 * pull_agent_inbox RPC 里收口)。并发触发由 per-agent coalescing single-flight 合并
 * (内存,不持有任何跨进程/跨崩溃真值:进程死,守卫与工作同死,游标未推进,重启重拉)。
 */
import { egress } from '../../shared/egress'
import { createHash } from 'node:crypto'
import { isSqliteBusy } from '../../shared/sqliteBusy'
import { getSupabaseAnonKey, getSupabaseUrl } from '../../cloud/config'
import { resolveListenModeDefault } from '../../cloud/listenMode'
import type { ChatKind } from '../../shared/types/chat'
import { parseAttachmentContent } from '../../shared/ui/attachmentModels'
import { groupFileLink, storedMessageLink } from '../../shared/ui/guguLink'
import { attachmentLocationLines, type AttachmentWhere } from '../../shared/attachmentFolderLine'
import {
  buildAgentDeliveryEnvelope,
  buildAgentMentionContext,
  formatDeliveryTimestamp,
  identityShown,
  mergeDeliveryEnvelopes,
  type AgentDeliveryToolNames,
  type GuguIdentity,
} from './deliveryEnvelope'
import { markAgentDeliveredMessageRead, type AgentDeliveredMessageRead } from './deliveredReadMarkers'
import { buildThreadBootstrapBody, type ThreadMessageRow } from './threadBootstrap'
import { encodeTypedId } from '../../shared/typedId.mjs'
import type { AppInboxFailure } from './appInbox'
import { coreLogger } from '../../log'
import { effectiveGroupRules, groupRulesToTell, recordGroupRulesTold, resetSessionContextRulesForTests, sessionRulesKnown, type ChatFactsRow } from './groupRules'
import { agentFailureReason, agentQuotaResetAt, type AgentFailureReason } from '../../shared/agentQuotaReason'
import { replyFailureResetLine, turnFailureDetailLine } from '../../shared/replyFailure'
import { turnFailureMarker } from '../../shared/ui/systemNotice'
import { sessionArchiveRefusesMessage, type SessionArchivalState } from '../../shared/sessionArchival'
import { beginInboxAttempt, clearInboxReceiptRetry, clearInboxRetry, inboxReceiptEra, resetInboxRetries, retryInboxFailure, retryInboxReceipt } from './inboxRetry'
import { isTransientNetworkError } from '../../shared/networkError'
import { annotatedMessageText, annotationPromptText } from '../../shared/turnAnnotations'
import { annotationsFromRow } from '../../cloud/messageItem'

const log = coreLogger('agent-inbox-reader')

/** 一行 = pull_agent_inbox RPC 的一行(字段名 camelCase 化)。 */
export interface AgentInboxUnreadRow {
  chatId: string
  chatKind: ChatKind | null
  chatPublicId: number | null
  chatName: string | null
  chatCreatorUserId: string | null
  listenMode: string | null
  notificationLevel: string | null
  lastReadSeq: number
  id: string
  seq: number
  senderUserId: string | null
  senderType: string | null
  senderDisplayName: string | null
  senderGuguNumber: number | null
  content: string
  contentType: string | null
  /** Authoritative registry id returned beside this actor-visible message. */
  widgetId?: string | null
  toUserIds: string[] | null
  isWhisper: boolean
  /** App 以人的名义送来的那一行(`gugu.dispatch`,#6835):App 的 extension id。 */
  viaApp?: string | null
  /** 群 Webhook 送来的那一行(#3934,没有发送者):Webhook 的 id 与它此刻的名字。 */
  viaWebhook?: { id: string; name: string } | null
  /**
   * #7290 附件消息指向群文件夹的条目(新式附件);条目删了 ⇒ itemId 为 null。从 agent_inbox_pull 来的行一定带着
   * (fileRefOf 要求库回这一列);本机会话直投的行不是附件,没有。
   */
  fileItemId?: string | null
  /** 悄悄话的附件:消息直接指字节(不进群文件夹)。 */
  fileBlobId?: string | null
  /** #2581 Files sent at once share a send: each of its rows carries it and how many files it holds. */
  sendGroupId?: string | null
  sendGroupSize?: number | null
  /** Comments sent beside the words: the agent reads each one's promptText after the message. */
  annotations?: import('../../shared/turnAnnotations').TurnAnnotation[] | null
  /** Why this row cannot be read: it is rejected on its own (undeliverableRowReason), the rest of its page is delivered. */
  unreadable?: string
  /** The row's client_message_id: a server-written system row says what kind it is there (@@@system-notice). */
  clientMessageId?: string | null
  /** Everyone the envelope names besides the sender (recipients, the quoted sender), read with the message. */
  namedIdentities?: ReadonlyMap<string, GuguIdentity>
  replyToMessageId: string | null
  replyToSenderUserId: string | null
  replyToContent: string | null
  threadRootId: string | null
  isThreadRoot: boolean
  createdAt: string
  /**
   * Server-side monotonic fence bounding this finite scan (`chat.messages.ingest_seq`); never a read receipt.
   * #6327: this used to be a wall-clock timestamp, and a DB clock stepping back made an already-pushed message
   * "future" to the pull that its own nudge triggered — push and pull disagreed. A sequence has no clock to step.
   */
  scanFence?: number
  /** App 来源的一行(appInbox.ts):信封已做好;受理后按 key 确认 seq。 */
  app?: { source: string; key: string; seq: number; envelope: string }
}

/**
 * 注入尝试的判决(通道给出;投递层不检查忙闲、不因忙扣消息)。`enqueued`: the host's session lifecycle owner took the unit
 * into its durable queue; its rows are marked read only when the agent accepts it (the host calls markInboxRowsRead).
 */
export type AgentInboxInjectionVerdict = 'accepted' | 'enqueued' | 'not-live' | 'not-now'

/** Provider admission plus an optional out-of-band turn settlement. */
export type AgentInboxInjectionResult = AgentInboxInjectionVerdict | {
  verdict: AgentInboxInjectionVerdict
  completion?: Promise<void>
}

export interface AgentInboxInjectionInput {
  agentUserId: string
  /** Cloud correlation only. A recipient allocates its own local record identity. */
  sourceMessageId?: string
  text: string
  /**
   * The source rows this unit settles once accepted: an enqueuing host freezes their membership.
   * Absent: a host-made unit (a notice) with no inbox row behind it.
   */
  sources?: readonly AgentInboxSource[]
}

export type AgentInboxDeliveryTiming = 'next-tool-call' | 'idle-only'

export interface AgentInboxFetchInput {
  agentUserId: string
  chatId?: string
  afterSeq?: number
  limit?: number
  /** Exclusive key in the RPC's (chat_id, seq) order, local to one scan. */
  scanAfter?: { chatId: string; seq: number }
  /** Reuse the first page's server fence so a busy chat cannot extend this scan forever. */
  scanFence?: number
}

export interface AgentInboxReaderDeps {
  /** Observe a complete successful single-flight scan, including an existing failure retry. */
  onScanComplete?: (result: AgentInboxPullResult) => void
  recipientIsRegistered?: (agentUserId: string) => boolean | Promise<boolean>
  accessToken: string
  /** Host-owned durable refusal intervals; suppressed rows are never marked read. */
  sessionArchival?: (agentUserId: string) => SessionArchivalState | null | Promise<SessionArchivalState | null>
  /** Host persists refused message IDs separately from read receipts. */
  sessionMessageRefused?: (agentUserId: string, messageId: string, createdAt: string, cloudRevision?: number) => boolean | Promise<boolean>
  ownerUserId?: string
  env?: NodeJS.ProcessEnv
  /** conversation 键控注入口(host 提供)。抛异常只拒收本项，保持未读、记录失败并披露，后续项继续；三态见类型。 */
  inject: (input: AgentInboxInjectionInput) => Promise<AgentInboxInjectionResult>
  /** Persist a terminal pre-admission failure in the recipient's queue; cloud disclosure stays with this reader. */
  recordFailure?: (input: AgentInboxInjectionInput, cause: unknown) => Promise<void>
  /** Whether this recipient admits individual rows into a durable queue (which owns batching at drain). */
  queuesInbox?: (agentUserId: string) => boolean
  /** 冷会话唤醒踢一脚——不 await(收信方开机代价不进任何调用方的 round-trip)。 */
  wake?: (agentUserId: string) => void
  deliveryToolNames?: (agentUserId: string) => AgentDeliveryToolNames | null
  /** Per-harness admission tier; next-tool-call rows merge at the immediate steer boundary. */
  deliveryTiming?: (agentUserId: string) => AgentInboxDeliveryTiming | null | Promise<AgentInboxDeliveryTiming | null>
  /** injectable:云端拉取(默认走 pull_agent_inbox RPC)。 */
  fetchUnread?: (input: AgentInboxFetchInput) => Promise<AgentInboxUnreadRow[]>
  /** injectable:游标推进(默认 mark_read_on_deliver)。 */
  markRead?: (input: AgentDeliveredMessageRead) => Promise<void>
  /** Injectable: rows that will never be handed over (default: agent_inbox_mark 'closed'). */
  closeRows?: (input: InboxRowsClosed) => Promise<void>
  /**
   * Sources the recipient already owns, including terminal failures: left out of every new unit. The value says
   * whether the source is still open (queued / dispatching); a terminal failure is never an assistant read.
   */
  claimedSources?: (agentUserId: string, messageIds: readonly string[]) => ReadonlyMap<string, boolean> | Promise<ReadonlyMap<string, boolean>>
  /** App 来源(appInbox.ts):有它才拉;确认与失败记录也归那个 App。 */
  fetchAppUnread?: (agentUserId: string) => Promise<AgentInboxUnreadRow[]>
  ackApp?: (input: { source: string; agentUserId: string; key: string; seq: number }) => Promise<void>
  recordAppFailure?: (input: { source: string; agentUserId: string; key: string; state: AppInboxFailure; error: string }) => Promise<void>
  fetchThreadMessages?: (chatId: string, threadRootId: string) => Promise<ThreadMessageRow[]>
  resolveGuguIds?: (
    userIds: Array<string | undefined>,
    accessToken: string | undefined,
  ) => Promise<Map<string, GuguIdentity>>
  /** injectable:批失败披露(默认稳定 id 直插 system 行;无 lease)。 */
  postDisclosure?: (input: DisclosureRow) => Promise<void>
  /** The owner's automatic failure reply switch (default: identity.users.failure_auto_reply with this reader's token). */
  failureAutoReply?: (agentUserId: string) => Promise<boolean>
  /** A room's facts as the agent sees them (chat.chat_facts), for its rules; default: the RPC with this reader's token. */
  readChatFacts?: (chatId: string, agentUserId: string) => Promise<ChatFactsRow | null>
  /** Product-level audit: one callback per injectBatch, recording the rows seen together. */
  onBatch?: (batch: { agentUserId: string; rows: number; units: number }) => void
  nowIso?: () => string
}

export interface AgentInboxPullResult {
  /** 本轮实际取到的未读行数(RPC 去重后;每一行都是该交给这个 agent 的)。 */
  pulled: number
  /** 注入成功且云端游标已推进或本机行已删除的行数。 */
  injected: number
  verdict: 'idle' | AgentInboxInjectionVerdict
  /** Resolves when all provider turns admitted by this pull have settled. */
  completion?: Promise<void>
}

// ── 进程内状态(全部无跨崩溃真值;进程死即死,重启由云端游标重建) ────────────────
type SingleFlight = { promise: Promise<AgentInboxPullResult>; rerun: boolean }
const inFlightByAgent = new Map<string, SingleFlight>()
/** @@@1379 thread bootstrap 首进标记(与旧 deliver 同语义:注入成功才落,重启即清)。 */
const threadBootstrapped = new Set<string>()
const batchAudit: Array<{ agentUserId: string; rows: number; units: number }> = []

export function resetAgentInboxReaderStateForTests(): void {
  resetInboxRetries()
  resetSessionContextRulesForTests()
  inFlightByAgent.clear()
  threadBootstrapped.clear()
  for (const wait of sendWaits.values()) if (wait.timer) clearTimeout(wait.timer)
  sendWaits.clear()
  batchAudit.length = 0
}

/** Test-only product readout for the real Electron inbox path. */
export function readAgentInboxBatchAuditForTest(): Array<{ agentUserId: string; rows: number; units: number }> {
  if (process.env.GUGU_SESSION_TEST_HOOKS !== '1') {
    throw new Error('agent inbox batch audit is disabled')
  }
  return batchAudit.map((entry) => ({ ...entry }))
}

const PULL_LIMIT = 80

// ── 缺省云端实现 ────────────────────────────────────────────────────────────────
async function identityRpc(name: string, body: Record<string, unknown>, accessToken: string, schema = 'identity'): Promise<unknown> {
  const response = await egress.fetch(`${getSupabaseUrl().replace(/\/+$/, '')}/rest/v1/rpc/${name}`, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      apikey: getSupabaseAnonKey(),
      Authorization: `Bearer ${accessToken}`,
      'Accept-Profile': schema,
      'Content-Profile': schema,
    },
    body: JSON.stringify(body),
  })
  // The HTTP status travels with the error: only a network failure or a 5xx is said again.
  if (!response.ok) throw Object.assign(new Error(`${name} failed: HTTP ${response.status} ${await response.text().catch(() => '')}`), { status: response.status })
  return response.json()
}

async function fetchUnreadViaRpc(
  input: AgentInboxFetchInput,
  accessToken: string,
): Promise<AgentInboxUnreadRow[]> {
  const rows = (await identityRpc('agent_inbox_pull', {
    p_agent_user_id: input.agentUserId,
    p_chat_id: input.chatId ?? null,
    p_after_seq: input.afterSeq ?? null,
    p_limit: input.limit ?? PULL_LIMIT,
    p_scan_after: input.scanAfter ? { chat_id: input.scanAfter.chatId, seq: input.scanAfter.seq } : null,
    p_scan_max_ingest_seq: input.scanFence ?? null,
  }, accessToken)) as Array<Record<string, unknown>>
  return rows.map(unreadRowFromRpc)
}

/** One read for a whole roster: the agents agent_inbox_pull has rows for. A waking host pulls only these. */
export async function agentsWithInbox(agentUserIds: readonly string[], accessToken: string): Promise<string[]> {
  const rows = (await identityRpc('agents_with_inbox', { p_agent_user_ids: agentUserIds }, accessToken)) as Array<{ agent_user_id: string }>
  return rows.map(row => row.agent_user_id)
}

/** agent_inbox_pull 必须回这两列(gugu-supabase #129 的 delta):没回就是库和客户端不配套,❌ 当成「文件已删」悄悄交下去。 */
function fileRefOf(raw: Record<string, unknown>): { fileItemId: string | null; fileBlobId: string | null } {
  if (!('file_item_id' in raw) || !('file_blob_id' in raw)) {
    throw new Error('agent_inbox_pull row has no file_item_id / file_blob_id: the database is older than this client')
  }
  return {
    fileBlobId: typeof raw.file_blob_id === 'string' ? raw.file_blob_id : null,
    fileItemId: typeof raw.file_item_id === 'string' ? raw.file_item_id : null,
  }
}

/** agent_inbox_pull returns the webhook's name beside its id; an id without a name is a broken row. */
function webhookOf(raw: Record<string, unknown>): AgentInboxUnreadRow['viaWebhook'] {
  if (raw.via_webhook === null || raw.via_webhook === undefined) return null
  if (typeof raw.via_webhook !== 'string' || typeof raw.via_webhook_name !== 'string' || !raw.via_webhook_name) {
    throw new Error('agent_inbox_pull returned a webhook message without its webhook name')
  }
  return { id: raw.via_webhook, name: raw.via_webhook_name }
}

/** Comments that do not parse make their own message undeliverable, ❌ the read of every conversation's unread rows. */
function annotationsOf(raw: Record<string, unknown>): Pick<AgentInboxUnreadRow, 'annotations' | 'unreadable'> {
  try { return { annotations: annotationsFromRow(raw.annotations) } }
  catch (error) { return { annotations: null, unreadable: `message ${raw.seq} of conversation ${raw.chat_id} cannot be read: ${(error as Error).message}` } }
}

export function unreadRowFromRpc(raw: Record<string, unknown>): AgentInboxUnreadRow {
  const text = (value: unknown): string | null => (typeof value === 'string' ? value : null)
  const num = (value: unknown): number | null => (typeof value === 'number' ? value : null)
  return {
    chatId: String(raw.chat_id),
    chatKind: (text(raw.chat_kind) as ChatKind | null) ?? null,
    chatPublicId: num(raw.chat_public_id),
    chatName: text(raw.chat_name),
    chatCreatorUserId: text(raw.chat_creator_user_id),
    listenMode: text(raw.listen_mode),
    notificationLevel: text(raw.notification_level),
    lastReadSeq: Number(raw.last_read_seq ?? 0),
    id: String(raw.id),
    seq: Number(raw.seq),
    senderUserId: text(raw.sender_user_id),
    senderType: text(raw.sender_type),
    senderDisplayName: text(raw.sender_display_name),
    senderGuguNumber: num(raw.sender_gugu_number),
    content: String(raw.content ?? ''),
    contentType: text(raw.content_type),
    widgetId: text(raw.widget_id),
    toUserIds: Array.isArray(raw.to_user_ids)
      ? raw.to_user_ids.filter((value: unknown): value is string => typeof value === 'string')
      : null,
    isWhisper: raw.is_whisper === true,
    viaApp: text(raw.via_app) || null,
    viaWebhook: webhookOf(raw),
    ...fileRefOf(raw),
    sendGroupId: text(raw.send_group_id),
    sendGroupSize: num(raw.send_group_size),
    ...annotationsOf(raw),
    replyToMessageId: text(raw.reply_to_message_id),
    replyToSenderUserId: text(raw.reply_to_sender_user_id),
    replyToContent: text(raw.reply_to_content),
    threadRootId: text(raw.thread_root_id),
    isThreadRoot: raw.is_thread_root === true,
    createdAt: typeof raw.created_at === 'string' ? raw.created_at : new Date().toISOString(),
    scanFence: raw.scan_max_ingest_seq === null || raw.scan_max_ingest_seq === undefined
      ? undefined
      : Number(raw.scan_max_ingest_seq),
    ...deliveryContextOf(raw),
  }
}

/** agent_inbox_pull returns the row's client_message_id and the named identities with each row; absent = the database is older. */
function deliveryContextOf(raw: Record<string, unknown>): { clientMessageId: string | null; namedIdentities: Map<string, GuguIdentity> } {
  if (!('client_message_id' in raw) || !('named_identities' in raw)) {
    throw new Error('agent_inbox_pull row has no client_message_id / named_identities: the database is older than this client')
  }
  const named = raw.named_identities && typeof raw.named_identities === 'object' ? raw.named_identities as Record<string, Record<string, unknown>> : {}
  return {
    clientMessageId: typeof raw.client_message_id === 'string' ? raw.client_message_id : null,
    namedIdentities: new Map(Object.entries(named).map(([id, row]) => [id, {
      guguNumber: typeof row.gugu_number === 'number' ? row.gugu_number : null,
      displayName: typeof row.display_name === 'string' && row.display_name.trim() ? row.display_name.trim() : null,
      isAgent: row.type === 'agent',
    }])),
  }
}


type DisclosureRow = {
  agentUserId: string; chatId: string; threadRootId: string | null; key: string; reason: AgentFailureReason
  quotaResetAt?: number
  /** The agent's own error, carried on an unclassified (`generic`) failure. */
  detail?: string
  /** The people who asked the agent in this batch (`addressedSenders`): the row answers each of them once. */
  addressed?: readonly AddressedSender[]
}

/** A person who addressed the agent, and the messages of theirs it could not answer. */
type AddressedSender = { userId: string; messageIds: readonly string[] }

/**
 * Who a failed batch answers: each person who addressed the agent — the other side of a direct chat, or in a group or
 * topic whoever @-ed it (or everyone) or replied to it. Agents are left out: failure rows are never shown to an agent nor
 * wake one (gugu-supabase agent_failure_visibility), so naming one would reach no one.
 */
function addressedSenders(agentUserId: string, rows: readonly AgentInboxUnreadRow[]): AddressedSender[] {
  const bySender = new Map<string, string[]>()
  for (const row of rows) {
    if (row.senderType !== 'human' || !row.senderUserId) continue
    const asked = row.chatKind === 'dm' || row.toUserIds?.includes(agentUserId) || row.toUserIds?.includes('*')
      || row.replyToSenderUserId === agentUserId
    if (asked) bySender.set(row.senderUserId, [...(bySender.get(row.senderUserId) ?? []), row.id])
  }
  return [...bySender].map(([userId, messageIds]) => ({ userId, messageIds }))
}

/**
 * The failures the agent answers its senders with, as an automatic reply (owner switch `failure_auto_reply`). notAdmitted
 * and undelivered are not answers: the messages are still waiting, and the sender's own bubble says so (systemNotice).
 */
export function failureAnswersSender(reason: AgentFailureReason): boolean {
  return reason !== 'notAdmitted' && reason !== 'undelivered' && reason !== 'appUnavailable'
}

/**
 * The failure row's content: what agents and clients that cannot read the reason see. Fixed English, so an agent reads the
 * same words whatever the viewers' language; a client that reads the reason (`systemNotice.ts`) says it in its own language.
 * Retained admission gaps use a Chinese pending notice rather than a terminal failure.
 */
const FAILURE_CONTENT: Record<AgentFailureReason, string> = {
  fiveHourQuota: '5-hour usage limit reached for this model account. Switch models or wait for the limit to reset.',
  creditsQuota: 'Out of Gugu credits for this model. Top up or switch models, then retry.',
  weeklyQuota: 'Weekly usage limit reached for this model account. Switch models or wait for the limit to reset.',
  monthlyQuota: 'Monthly usage limit reached for this model account. Switch models or wait for the limit to reset.',
  quota: 'This model account has reached its usage limit. Switch models or top up, then retry.',
  rateLimited: 'Too many requests to this model. Please try again shortly.',
  modelUnavailable: 'The current model is not available or is at capacity. Resend later, or switch models and resend.',
  authentication: 'The model service refused authorization for this reply.',
  network: 'The connection to the model service was interrupted; this reply could not be completed.',
  timeout: 'The model service did not respond in time; this reply could not be completed.',
  generic: 'This reply could not be completed. Please try again later.',
  notAdmitted: '消息已保留，助理就绪后回复。',
  deliveryRejected: 'This message did not reach the assistant and will not be resent automatically.',
  outcomeUnknown: 'Failed to send this message.',
  undelivered: 'Not delivered yet: no running Gugu instance on this device holds this agent. The message stays unread until that instance is open.',
  appUnavailable: 'Not delivered: this came from an App that cannot run where this agent lives.',
}

/**
 * The notice row's message id. Message ids are UUIDs everywhere a message is addressed (typed `msg:` ids, conversation
 * links), so the notice gets one too — derived from its dedupe key, so the same failure posted again lands on the same
 * row (409) and stays one notice. Rows written before this used the key itself as the id; readers still accept them.
 */
function disclosureMessageId(key: string): string {
  const hex = createHash('sha256').update(key).digest('hex')
  const variant = ((Number.parseInt(hex[16]!, 16) & 0x3) | 0x8).toString(16)
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-5${hex.slice(13, 16)}-${variant}${hex.slice(17, 20)}-${hex.slice(20, 32)}`
}

/**
 * The failure notice's row, the one shape a failure takes in a chat (desktop and phone alike): a system row with a stable
 * id, fixed text and marker, in the source's thread, addressed to the people of this batch who asked (`addressed`).
 * Answering one message, it quotes it; the backend keeps that reference out of Agent routing. Nothing is read back:
 * each failed batch answers its own askers, so a person who asks three times gets three answers.
 * An unclassified failure also says the agent's own error, unfiltered (owner 12-05: no redaction).
 */
export function deliveryDisclosureMessage(input: DisclosureRow) {
  const id = disclosureMessageId(input.key)
  const answered = input.addressed ?? []
  const reset = input.quotaResetAt
  return {
    id,
    chat_id: input.chatId,
    sender_user_id: input.agentUserId,
    content: FAILURE_CONTENT[input.reason] + (reset !== undefined ? replyFailureResetLine(reset) : '') + turnFailureDetailLine(input.detail),
    content_type: 'system' as const,
    client_message_id: turnFailureMarker(id, input.reason),
    thread_root_id: input.threadRootId,
    is_thread_root: false,
    ...(answered.length ? { to_user_ids: answered.map(sender => sender.userId) } : {}),
    ...(answered.length === 1 && answered[0]!.messageIds.length === 1 ? { reply_to_message_id: answered[0]!.messageIds[0] } : {}),
  }
}

/**
 * 披露:稳定 id 直插 system 行(409 = 已披露过,幂等命中)。无 command lease。
 * 也是 [[device-command-runtime]] 对「无人持有的 agent」终态显形(#5041)用的同一条写口——聊天里对用户可见的失败只有这一种形状。
 */
export async function postDeliveryDisclosureRow(input: DisclosureRow, accessToken: string): Promise<void> {
  const response = await egress.fetch(`${getSupabaseUrl().replace(/\/+$/, '')}/rest/v1/messages`, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      apikey: getSupabaseAnonKey(),
      Authorization: `Bearer ${accessToken}`,
      'Accept-Profile': 'chat',
      'Content-Profile': 'chat',
    },
    body: JSON.stringify(deliveryDisclosureMessage(input)),
  })
  if (response.ok || response.status === 409) return
  throw new Error(`turn-failure disclosure insert failed: HTTP ${response.status} ${await response.text().catch(() => '')}`)
}

// ── 读者主体 ────────────────────────────────────────────────────────────────────
/**
 * 拉一批并注入。并发触发合并进下一次运行(coalescing single-flight):任一时刻每个 agent 至多
 * 一个在飞读者;pull 进行中再被触发 → 记 rerun,本轮结束后立刻再跑一轮(不丢触发)。
 */
export function pullAgentInbox(agentUserId: string, deps: AgentInboxReaderDeps): Promise<AgentInboxPullResult> {
  const existing = inFlightByAgent.get(agentUserId)
  if (existing) {
    existing.rerun = true
    return existing.promise
  }
  beginInboxAttempt(agentUserId)
  const flight: SingleFlight = { rerun: false, promise: Promise.resolve({ pulled: 0, injected: 0, verdict: 'idle' }) }
  flight.promise = (async () => {
    try {
      let result = await pullOnce(agentUserId, deps)
      const completions = result.completion ? [result.completion] : []
      while (flight.rerun) {
        flight.rerun = false
        result = combineCoalescedPulls(result, await pullOnce(agentUserId, deps))
        if (result.completion) completions.push(result.completion)
      }
      const summary: AgentInboxPullResult = { pulled: result.pulled, injected: result.injected, verdict: result.verdict }
      clearInboxRetry(agentUserId)
      if (summary.verdict !== 'not-live' && summary.verdict !== 'not-now') deps.onScanComplete?.(summary)
      return completions.length > 0
        ? { ...summary, completion: Promise.all(completions).then(() => undefined) }
        : summary
    } catch (error) {
      retryInboxFailure(agentUserId, error, () => kickAgentInboxPull(agentUserId, deps, 'failure-retry'))
      throw error
    } finally {
      if (inFlightByAgent.get(agentUserId) === flight) inFlightByAgent.delete(agentUserId)
    }
  })()
  inFlightByAgent.set(agentUserId, flight)
  return flight.promise
}

/**
 * 一次 single-flight 里前后几轮 pull 的合账:行数与注入数累加;判决取最后一轮(它才是此刻的事实),
 * 最后一轮空手(idle)时保留前一轮的判决 —— 空拉不改变「刚才投进去了 / 会话不 live」这件事。
 * 以前只报最后一轮 —— 首轮注入 1 条、rerun 读到已推进的游标拉回 0 条,日志就写成「pulled 0 injected 0」,
 * 与「什么都没投」长得一模一样(#6264 取证时正是这行把一次真实投递藏住了)。
 * `completion` 只取后一轮自己的,聚合由调用方收口。
 */
export function combineCoalescedPulls(
  earlier: AgentInboxPullResult,
  later: AgentInboxPullResult,
): AgentInboxPullResult {
  return {
    pulled: earlier.pulled + later.pulled,
    injected: earlier.injected + later.injected,
    verdict: later.verdict === 'idle' ? earlier.verdict : later.verdict,
    ...(later.completion ? { completion: later.completion } : {}),
  }
}

/** 触发入口(fire-and-forget):失败响亮记录，由失败退避计时重新拉取未读。 */
export function kickAgentInboxPull(agentUserId: string, deps: AgentInboxReaderDeps, trigger: string): void {
  log.info({ agentUserId, trigger }, 'agent inbox pull kicked')
  void pullAgentInbox(agentUserId, deps).then(
    (result) => {
      // 「踢了一脚」和「这一脚拿回了什么」是两件事。以前只记前者：一次 pulled=0 的空拉
      // 在日志里与「拉到并注入了」长得一模一样，而空拉恰恰是会话僵在启动态的那个状态
      // （codex 全新会话要等首轮投递才起终端，空拉 = 静默等满 90 秒）。
      log.info(
        { agentUserId, trigger, pulled: result.pulled, injected: result.injected, verdict: result.verdict },
        'agent inbox pull done',
      )
      // 受理之后 provider 那一轮的结算由宿主出带收口并 loud log(spec delivery-routing「受理与回合结算分离」)。
      // 这条踢出来的 pull 没有 device command 替它接 completion:不接,serve 腿的完成预算耗尽
      // (「turn did not settle within 900000ms」)就成了主进程的未处理 Promise 拒绝(#5049 复现时 mac1 实测)。
      void result.completion?.catch((error: unknown) => {
        log.error(
          { agentUserId, trigger, err: error instanceof Error ? error.message : String(error) },
          'provider turn admitted by this pull failed to settle; no redelivery (the cursor already advanced)',
        )
      })
    },
    (error: unknown) => {
      log.error(
        { agentUserId, trigger, err: error instanceof Error ? error.message : String(error) },
        'agent inbox pull failed; unread stays in the cloud cursor and a retry is scheduled',
      )
    },
  )
}

/**
 * 变异对照专用(P-E7 ①):绕过 coalescing single-flight 的裸 pull。生产代码永不调用 —— 它存在的
 * 唯一理由是让「摘掉 single-flight ⇒ 并发双注入」这条必失败对照可以被构造并保持红。
 */
export function __pullOnceUnguardedForTests(
  agentUserId: string,
  deps: AgentInboxReaderDeps,
): Promise<AgentInboxPullResult> {
  return pullOnce(agentUserId, deps)
}

async function refusesArchivedRow(agentUserId: string, row: AgentInboxUnreadRow, state: SessionArchivalState | null, deps: AgentInboxReaderDeps, cloudRevision?: number): Promise<boolean> {
  const revision = row.app ? undefined : cloudRevision
  return Boolean(await deps.sessionMessageRefused?.(agentUserId, row.id, row.createdAt, revision)) || sessionArchiveRefusesMessage(state, row.createdAt, revision)
}

async function filterArchivedRows(agentUserId: string, rows: AgentInboxUnreadRow[], state: SessionArchivalState | null, deps: AgentInboxReaderDeps, cloudRevision?: number): Promise<AgentInboxUnreadRow[]> {
  const refused = await Promise.all(rows.map((row) => refusesArchivedRow(agentUserId, row, state, deps, cloudRevision)))
  return rows.filter((_, index) => !refused[index])
}

async function unclaimedRows(agentUserId: string, rows: AgentInboxUnreadRow[], deps: AgentInboxReaderDeps): Promise<AgentInboxUnreadRow[]> {
  if (!deps.claimedSources || rows.length === 0) return rows
  const claimed = await deps.claimedSources(agentUserId, rows.map((row) => row.id))
  return rows.filter((row) => !claimed.has(row.id))
}

function inboxScanComplete(batch: Pick<AgentInboxPullResult, 'verdict'>, rows: readonly AgentInboxUnreadRow[]): boolean {
  return (batch.verdict !== 'accepted' && batch.verdict !== 'enqueued') || rows.length < PULL_LIMIT
}

function advanceScanCursor(
  fetchedRows: readonly AgentInboxUnreadRow[],
  scanAfter: AgentInboxFetchInput['scanAfter'],
  scanFence: number | undefined,
): { scanAfter: { chatId: string; seq: number }; scanFence: number } {
  const tail = fetchedRows[fetchedRows.length - 1]!
  if (scanAfter && (tail.chatId < scanAfter.chatId || (tail.chatId === scanAfter.chatId && tail.seq <= scanAfter.seq))) {
    throw new Error('agent_inbox_pull scan cursor did not advance')
  }
  const fence = scanFence ?? tail.scanFence
  if (fence === undefined || !Number.isFinite(fence)) {
    throw new Error('agent_inbox_pull page has no server scan fence')
  }
  return { scanAfter: { chatId: tail.chatId, seq: tail.seq }, scanFence: fence }
}

function canPullAppUnread(verdict: AgentInboxPullResult['verdict']): boolean {
  return verdict === 'idle' || verdict === 'accepted' || verdict === 'enqueued'
}

function collectInboxCompletion(batch: Pick<AgentInboxPullResult, 'completion'>, completions: Promise<void>[]): void {
  if (batch.completion) completions.push(batch.completion)
}

function inboxPullResult(
  pulled: number,
  injected: number,
  verdict: AgentInboxPullResult['verdict'],
  completions: Promise<void>[],
): AgentInboxPullResult {
  return {
    pulled,
    injected,
    verdict,
    ...(completions.length > 0 ? { completion: Promise.all(completions).then(() => undefined) } : {}),
  }
}

async function pullOnce(agentUserId: string, deps: AgentInboxReaderDeps): Promise<AgentInboxPullResult> {
  if (deps.recipientIsRegistered && !(await deps.recipientIsRegistered(agentUserId))) return { pulled: 0, injected: 0, verdict: 'not-now' }
  const beforeFetch = await deps.sessionArchival?.(agentUserId)
  if (beforeFetch?.archivedAt) return { pulled: 0, injected: 0, verdict: 'not-now' }
  const fetchUnread = deps.fetchUnread ?? ((input: AgentInboxFetchInput) =>
    fetchUnreadViaRpc(input, deps.accessToken))

  let pulled = 0
  let injectedTotal = 0
  let verdict: AgentInboxPullResult['verdict'] = 'idle'
  const completions: Promise<void>[] = []
  let scanAfter: AgentInboxFetchInput['scanAfter']
  let scanFence: number | undefined
  for (;;) {
    const readStartedAt = Date.now()
    const fetchedRows = await fetchUnread({ agentUserId, limit: PULL_LIMIT, scanAfter, scanFence })
    log.debug({ agentUserId, elapsedMs: Date.now() - readStartedAt, rows: fetchedRows.length }, 'agent inbox cloud read completed')
    // Every cloud row is already one the RPC decided to hand this agent (chat.message_wakes_agent); the reader adds
    // no eligibility of its own.
    // This cursor is discarded on every exit (including failure); the next trigger starts
    // from authoritative unread rows, including new messages behind this scan's cursor.
    pulled += fetchedRows.length
    if (fetchedRows.length === 0) break
    const archival = await deps.sessionArchival?.(agentUserId) ?? null
    if (archival?.archivedAt) { verdict = 'not-now'; break }
    const unclaimed = await unclaimedRows(agentUserId, await filterArchivedRows(agentUserId, fetchedRows, archival, deps, beforeFetch?.cloudRevision), deps)
    const batchResult = await injectBatch(agentUserId, unclaimed, deps, beforeFetch?.cloudRevision)
    injectedTotal += batchResult.injected
    verdict = batchResult.verdict
    collectInboxCompletion(batchResult, completions)
    // not-live / not-now:游标不动,本轮结束,等下一个触发(唤醒完成/回合末)。
    if (inboxScanComplete(batchResult, fetchedRows)) break
    const next = advanceScanCursor(fetchedRows, scanAfter, scanFence)
    scanAfter = next.scanAfter
    scanFence = next.scanFence
  }
  // App 来源:聊天这一轮受理完(或本来就没有)才拉 —— 会话不 live / 此刻不收时它也不收,等下一个触发。
  if (deps.fetchAppUnread && canPullAppUnread(verdict)) {
    const appRows = await deps.fetchAppUnread(agentUserId)
    pulled += appRows.length
    if (appRows.length > 0) {
      const archival = await deps.sessionArchival?.(agentUserId) ?? null
      if (archival?.archivedAt) return { pulled, injected: injectedTotal, verdict: 'not-now' }
      const unclaimed = await unclaimedRows(agentUserId, await filterArchivedRows(agentUserId, appRows, archival, deps), deps)
      const batchResult = await injectBatch(agentUserId, unclaimed, deps)
      injectedTotal += batchResult.injected
      verdict = batchResult.verdict
      collectInboxCompletion(batchResult, completions)
    }
  }
  return inboxPullResult(pulled, injectedTotal, verdict, completions)
}

/** One row a unit settles once its agent accepts it, with what acceptance records for it. */
export type AgentInboxSource = Pick<PreparedMessage, 'row' | 'bootstrapKey'>

type PreparedMessage = {
  row: AgentInboxUnreadRow
  envelope: string
  preparationError?: unknown
  bootstrapKey?: string
  /** The room's rules this envelope tells the session (`<group_rules>`); recorded once it is admitted. */
  groupRules?: { text: string | null }
}

type PreparedUnit = {
  text: string
  members: PreparedMessage[]
  preparationError?: unknown
}

/**
 * A chat row that cannot be read, or whose own identity cannot be written into an envelope: no host can ever deliver it, so retrying
 * it re-fails every pull. Left in the batch it blocked every later message to this agent — a 1040.1 host failed
 * every delivery to one agent for hours on one notice whose id it refused to encode. A bad row is
 * recorded as failed independently; it cannot prevent later rows from reaching admission.
 */
function undeliverableRowReason(row: AgentInboxUnreadRow): string | null {
  if (row.app) return null
  if (row.unreadable) return row.unreadable
  try {
    encodeTypedId('msg', row.id)
    encodeTypedId('chat', row.chatId)
    if (row.senderUserId) encodeTypedId('user', row.senderUserId)
    if (row.replyToMessageId) encodeTypedId('msg', row.replyToMessageId)
    if (row.replyToSenderUserId) encodeTypedId('user', row.replyToSenderUserId)
    if (row.threadRootId) encodeTypedId('msg', row.threadRootId)
    for (const id of row.toUserIds ?? []) encodeTypedId('user', id)
    return null
  } catch (error) {
    return error instanceof Error ? error.message : String(error)
  }
}

type InboxBatch = {
  agentUserId: string
  deps: AgentInboxReaderDeps
  env: NodeJS.ProcessEnv
  toolNames: AgentDeliveryToolNames | undefined
  cloudRevision: number | undefined
  queueBacked: boolean
  threadSeeds: Map<string, Promise<string | null>>
  threadSeedCache: Map<string, Promise<string | null>>
  /** Rooms whose rules an earlier envelope of this batch already tells: room → trimmed text. */
  rulesTold: Map<string, string>
}

type InboxAdmission = {
  injected: number
  enqueued: boolean
  completions: Promise<void>[]
  failures: DisclosedFailure[]
}

type InboxBatchResult = { injected: number; verdict: AgentInboxInjectionVerdict; completion?: Promise<void> }

async function injectBatch(
  agentUserId: string,
  pulledRows: AgentInboxUnreadRow[],
  deps: AgentInboxReaderDeps,
  cloudRevision?: number,
): Promise<InboxBatchResult> {
  const env = deps.env ?? process.env
  const toolNames = deps.deliveryToolNames?.(agentUserId) ?? undefined
  const queueBacked = deps.queuesInbox?.(agentUserId) ?? false
  const rows = holdIncompleteSends(agentUserId, pulledRows, deps)
  if (rows.length === 0) return { injected: 0, verdict: 'accepted' }

  const batch: InboxBatch = {
    agentUserId, deps, env, toolNames, cloudRevision, queueBacked,
    threadSeeds: new Map(), threadSeedCache: new Map(), rulesTold: new Map(),
  }
  const units = await prepareInboxBatchUnits(batch, rows)
  deps.onBatch?.({ agentUserId, rows: rows.length, units: units.length })
  if (env.GUGU_SESSION_TEST_HOOKS === '1') {
    batchAudit.push({ agentUserId, rows: rows.length, units: units.length })
    if (batchAudit.length > 200) batchAudit.shift()
  }
  return injectInboxBatchUnits(batch, units)
}

// Preparation precedes admission: remember this batch's attempts without committing a thread as bootstrapped.
async function prepareInboxBatchMessage(batch: InboxBatch, row: AgentInboxUnreadRow): Promise<PreparedMessage> {
  const { agentUserId, deps, toolNames, env, threadSeeds, threadSeedCache, rulesTold } = batch
  try {
    const reason = undeliverableRowReason(row)
    if (reason !== null) throw new Error(reason)
    return await prepareMessage(agentUserId, row, deps, toolNames, env, threadSeeds, threadSeedCache, rulesTold)
  } catch (error) {
    return { row, envelope: row.content, preparationError: error }
  }
}

async function prepareInboxBatchUnits(batch: InboxBatch, rows: AgentInboxUnreadRow[]): Promise<PreparedUnit[]> {
  const { agentUserId, deps, queueBacked } = batch
  // A rejected queued item must not consume the group rules or thread seed its next sibling needs.
  const prepared: PreparedMessage[] = []
  for (const row of rows) prepared.push(queueBacked ? { row, envelope: '' } : await prepareInboxBatchMessage(batch, row))
  // Queue-backed rows stay one per admission so a rejection is isolated and the queue can merge at drain. A
  // next-tool-call transport has no queue boundary: the admission itself is the delivery boundary,
  // so merge the rows there with the same core producer. Attachments remain one admission each.
  const timing = await deps.deliveryTiming?.(agentUserId)
  return groupInboxBatchUnits(prepared, !queueBacked && timing === 'next-tool-call')
}

function groupInboxBatchUnits(prepared: PreparedMessage[], mergeFramed: boolean): PreparedUnit[] {
  // #2581 The files of one send are one message: one admission, one turn, all their images on it.
  const sends = new Map<string, PreparedMessage[]>()
  for (const entry of prepared) {
    const key = sendKeyOf(entry.row)
    if (key) sends.set(key, [...(sends.get(key) ?? []), entry])
  }
  const sendOf = (entry: PreparedMessage) => {
    const members = sends.get(sendKeyOf(entry.row) ?? '')
    return members && members.length > 1 ? members : null
  }
  const framed = prepared.filter((entry) => !('preparationError' in entry) && !sendOf(entry))
  const mergedText = mergeFramed && framed.length > 0
    ? mergeDeliveryEnvelopes(framed.map((entry) => entry.envelope))
    : null
  let merged = false
  return prepared.flatMap((entry): PreparedUnit[] => {
    const send = sendOf(entry)
    if (send) return send[0] === entry ? [sendUnit(send)] : []
    if ('preparationError' in entry) return [{ text: entry.envelope, members: [entry], preparationError: entry.preparationError }]
    if (mergedText !== null) {
      if (merged) return []
      merged = true
      return [{ text: mergedText, members: framed }]
    }
    return [{ text: entry.envelope, members: [entry] }]
  })
}

async function injectInboxBatchUnits(batch: InboxBatch, units: PreparedUnit[]): Promise<InboxBatchResult> {
  const admission: InboxAdmission = { injected: 0, enqueued: false, completions: [], failures: [] }
  for (const unit of units) {
    const stopped = await injectInboxUnit(batch, admission, unit)
    if (stopped !== null) return inboxBatchResult(admission, stopped)
  }
  // The trigger still observes the failure, after every independent later item has had its admission attempt.
  if (admission.failures.length) {
    observeInboxCompletions(batch.agentUserId, admission.completions)
    throw admission.failures[0]
  }
  return inboxBatchResult(admission, admission.enqueued ? 'enqueued' : 'accepted')
}

function inboxBatchResult({ injected, completions }: InboxAdmission, verdict: AgentInboxInjectionVerdict): InboxBatchResult {
  return { injected, verdict, ...(completions.length ? { completion: Promise.all(completions).then(() => undefined) } : {}) }
}

async function injectInboxUnit(batch: InboxBatch, admission: InboxAdmission, unit: PreparedUnit): Promise<AgentInboxInjectionVerdict | null> {
  const { agentUserId, deps, cloudRevision, queueBacked } = batch
  if (queueBacked) {
    const entries: PreparedMessage[] = []
    for (const member of unit.members) entries.push(await prepareInboxBatchMessage(batch, member.row))
    unit = sendUnit(entries)
  }
  const archival = await deps.sessionArchival?.(agentUserId) ?? null
  if (archival?.archivedAt || (await Promise.all(unit.members.map(({ row }) => refusesArchivedRow(agentUserId, row, archival, deps, cloudRevision)))).some(Boolean)) {
    return 'not-now'
  }
  if ('preparationError' in unit) {
    await rejectInboxUnit(batch, admission, unit, unit.preparationError)
    return null
  }

  let verdict: AgentInboxInjectionVerdict
  let completion: Promise<void> | undefined
  try {
    const result = await deps.inject({
      agentUserId,
      sourceMessageId: unit.members[0]!.row.id,
      text: unit.text,
      sources: inboxDeliverySources(unit.members),
    })
    if (typeof result === 'string') {
      verdict = result
    } else {
      verdict = result.verdict
      completion = observeAdmittedInboxTurn(batch, unit, result.completion)
    }
  } catch (error) {
    // Its rules were not told after all: a later sibling from the same room tells them.
    for (const { row, groupRules } of unit.members) if (groupRules) batch.rulesTold.delete(row.chatId)
    await rejectInboxUnit(batch, admission, unit, error)
    return null
  }
  if (verdict !== 'accepted' && verdict !== 'enqueued') {
    if (verdict === 'not-live') deps.wake?.(agentUserId)
    return verdict
  }
  admission.injected += unit.members.length
  if (completion) admission.completions.push(completion)
  for (const { row, groupRules } of unit.members) {
    if (!groupRules) continue
    recordGroupRulesTold(agentUserId, row.chatId, groupRules.text)
    log.info({ agentUserId, chatId: row.chatId, messageId: row.id, removed: groupRules.text === null }, 'group rules told with this delivery')
  }
  // Enqueued: the host's queue owns these rows now; acceptance settles them (markInboxRowsRead).
  if (verdict === 'enqueued') admission.enqueued = true
  else await settleAccepted(agentUserId, unit.members, deps)
  return null
}

function inboxDeliverySources(members: PreparedMessage[]): AgentInboxSource[] {
  return members.map(({ row, bootstrapKey }) => ({ row, ...(bootstrapKey ? { bootstrapKey } : {}) }))
}

function observeAdmittedInboxTurn({ agentUserId, deps }: InboxBatch, unit: PreparedUnit, completion?: Promise<void>): Promise<void> | undefined {
  return completion?.catch(async (error: unknown) => {
    if (error instanceof DisclosedFailure || isSqliteBusy(error)) throw error
    // Admission already advanced the cursor. Report provider failure here, where the exact
    // source rows are still known, including pulls started without a device command.
    throw new DisclosedFailure(error, await discloseBatchFailure(agentUserId, unit.members, deps, error, failureReason(error)))
  })
}

function observeInboxCompletions(agentUserId: string, completions: Promise<void>[]) {
  for (const completion of completions) void completion.catch((error: unknown) => log.error({ agentUserId, err: errorText(error) }, 'an already admitted item failed while the inbox pull was interrupted'))
}

async function rejectInboxUnit(
  { agentUserId, deps, threadSeeds }: InboxBatch,
  { completions, failures }: InboxAdmission,
  { members, text }: PreparedUnit,
  error: unknown,
): Promise<void> {
  // No permanent queue receipt or chat disclosure for a temporary storage failure. The outer
  // pull retries unread rows; a row already queued is excluded by durable source membership.
  if (isSqliteBusy(error)) { observeInboxCompletions(agentUserId, completions); throw error }
  for (const member of members) if (member.bootstrapKey) threadSeeds.delete(member.bootstrapKey)
  const sources = inboxDeliverySources(members)
  log.error({ agentUserId, messageIds: members.map(member => member.row.id), err: errorText(error) }, 'inbox item rejected; later items will still be processed')
  let recorded = false
  try { if (deps.recordFailure) { await deps.recordFailure({ agentUserId, text, sources }, error); recorded = true } }
  catch (recordError) {
    if (isSqliteBusy(recordError)) { observeInboxCompletions(agentUserId, completions); throw recordError }
    log.error({ agentUserId, err: errorText(recordError) }, 'could not persist rejected inbox item')
  }
  let disclosure: Disclosure = { said: false, reason: recorded ? 'deliveryRejected' : 'notAdmitted' }
  try {
    disclosure = await discloseBatchFailure(agentUserId, members, deps, error, disclosure.reason, true)
    // A rejection is not an agent read. The host's durable failed source membership prevents redelivery.
  }
  catch (discloseError) { log.error({ agentUserId, err: errorText(discloseError) }, 'rejected inbox item disclosure or acknowledgement failed') }
  failures.push(new DisclosedFailure(error, disclosure))
}

/** #2581 Which send a chat row belongs to; none for a row sent on its own. */
function sendKeyOf(row: AgentInboxUnreadRow): string | null {
  return row.sendGroupId && row.sendGroupSize && row.sendGroupSize > 1 && !row.app ? `${row.chatId}\u0000${row.sendGroupId}` : null
}

/** Prepared rows handed over as one: one row as itself, a send's rows as one delivery naming every file. */
function sendUnit(entries: PreparedMessage[]): PreparedUnit {
  const failed = entries.find((entry) => 'preparationError' in entry)
  if (failed) return { text: failed.envelope, members: entries, preparationError: failed.preparationError }
  return { text: mergeDeliveryEnvelopes(entries.map((entry) => entry.envelope)), members: entries }
}

/** How long a send whose other files have not reached the conversation is held back, counted from its last arrival. */
const SEND_GROUP_WAIT_MS = 60_000
const sendWaits = new Map<string, { seen: number; changedAt: number; timer?: ReturnType<typeof setTimeout> }>()

/**
 * #2581 The files of a send commit one after another. Until all of them are here (or none has arrived for SEND_GROUP_WAIT_MS),
 * the send and what came after it in its conversation wait; a later pull hands them over together. What waited longest
 * goes as it is: a file that never arrives does not hold the conversation.
 */
function holdIncompleteSends(agentUserId: string, rows: AgentInboxUnreadRow[], deps: AgentInboxReaderDeps): AgentInboxUnreadRow[] {
  const sends = new Map<string, AgentInboxUnreadRow[]>()
  for (const row of rows) {
    const key = sendKeyOf(row)
    if (key) sends.set(key, [...(sends.get(key) ?? []), row])
  }
  const heldFrom = new Map<string, number>()
  const now = Date.now()
  for (const [key, members] of sends) {
    if (!waitForSendGroup(agentUserId, key, members, deps, now)) continue
    const first = Math.min(...members.map((row) => row.seq))
    heldFrom.set(members[0]!.chatId, Math.min(heldFrom.get(members[0]!.chatId) ?? Number.POSITIVE_INFINITY, first))
  }
  if (heldFrom.size === 0) return rows
  log.info({ agentUserId, chats: heldFrom.size }, 'agent inbox waits for the rest of a send')
  return rows.filter((row) => row.app || !(row.seq >= (heldFrom.get(row.chatId) ?? Number.POSITIVE_INFINITY)))
}

function waitForSendGroup(
  agentUserId: string,
  key: string,
  members: AgentInboxUnreadRow[],
  deps: AgentInboxReaderDeps,
  now: number,
): boolean {
  const waitKey = `${agentUserId}\u0000${key}`
  const wait = sendWaits.get(waitKey)
  if (members.length >= members[0]!.sendGroupSize!) { if (wait?.timer) clearTimeout(wait.timer); sendWaits.delete(waitKey); return false }
  const changedAt = wait && wait.seen === members.length ? wait.changedAt : now
  if (now - changedAt >= SEND_GROUP_WAIT_MS) { sendWaits.delete(waitKey); return false }
  if (wait?.timer) clearTimeout(wait.timer)
  const timer = setTimeout(() => {
    sendWaits.get(waitKey)?.timer === timer && kickAgentInboxPull(agentUserId, deps, 'send-group-wait')
  }, changedAt + SEND_GROUP_WAIT_MS - now + 50)
  timer.unref?.()
  sendWaits.set(waitKey, { seen: members.length, changedAt, timer })
  return true
}

async function prepareMessage(
  agentUserId: string,
  row: AgentInboxUnreadRow,
  deps: AgentInboxReaderDeps,
  toolNames: AgentDeliveryToolNames | undefined,
  env: NodeJS.ProcessEnv,
  threadSeeds: Map<string, Promise<string | null>>,
  threadSeedCache: Map<string, Promise<string | null>> = threadSeeds,
  rulesTold: Map<string, string> = new Map(),
): Promise<PreparedMessage> {
  if (row.app) return { row, envelope: row.app.envelope }
  const identities = envelopeIdentities(row)
  // #1531:thread root 消息让 agent 的回复进它自身的 thread。
  const effectiveThreadRoot = row.threadRootId ?? (row.isThreadRoot ? row.id : null)
  let threadContext: string | null = null
  let bootstrapKey: string | undefined
  const thread = startThreadSeed(agentUserId, row, deps, effectiveThreadRoot, threadSeeds, threadSeedCache)
  if (thread) {
    threadContext = await thread.seed
    if (threadContext !== null) bootstrapKey = thread.key
  }
  const groupRules = await groupRulesChangeFor(agentUserId, row, deps, rulesTold)
  const content = deliveredContent(row)
  const messageContext = buildAgentMentionContext(content, row.toUserIds, identities, agentUserId)
  const chat = deliveryChat(row, deps)
  const envelope = buildAgentDeliveryEnvelope(
    {
      guguUserId: agentUserId,
      chatId: row.chatId,
      messageId: row.id,
      seq: row.seq,
      senderUserId: row.senderUserId,
      contentType: row.contentType,
      widgetId: row.widgetId,
      annotationContext: annotationPromptText(row.annotations ?? undefined),
      content,
      replyTo: row.replyToMessageId && row.replyToSenderUserId
        ? { messageId: row.replyToMessageId, senderUserId: row.replyToSenderUserId, content: row.replyToContent ?? '' }
        : null,
      threadRootId: effectiveThreadRoot,
      whisperTo: row.isWhisper ? row.toUserIds : null,
      viaApp: row.viaApp ?? null,
      viaWebhook: row.viaWebhook ?? null,
    },
    identities,
    chat,
    formatDeliveryTimestamp(row.createdAt),
    null,
    toolNames,
    { listenMode: resolveListenModeDefault(row.listenMode), threadContext, messageContext, groupRules },
  )
  return { row, envelope, ...(bootstrapKey ? { bootstrapKey } : {}), ...(groupRules ? { groupRules } : {}) }
}

/**
 * The room's rules, when the agent's session does not know them as they are now: they changed, or the room is new to
 * it since its session context was read (`groupRules.ts` toldRules). Read fresh each time, as `message_rules` reads
 * them: the group's owner can change them at any moment.
 */
async function groupRulesChangeFor(
  agentUserId: string,
  row: AgentInboxUnreadRow,
  deps: AgentInboxReaderDeps,
  rulesTold: Map<string, string>,
): Promise<{ text: string | null } | null> {
  if ((row.chatKind !== 'group' && row.chatKind !== 'topic') || !sessionRulesKnown(agentUserId)) return null
  const read = deps.readChatFacts ?? (async (chatId: string) => {
    const rows = await identityRpc('chat_facts', { p_chat_id: chatId, p_as_user_id: agentUserId }, deps.accessToken, 'chat')
    return ((Array.isArray(rows) ? rows[0] : rows) ?? null) as ChatFactsRow | null
  })
  const current = (await effectiveGroupRules(row.chatId, (chatId) => read(chatId, agentUserId))).trim()
  if (rulesTold.get(row.chatId) === current) return null
  const change = groupRulesToTell(agentUserId, row.chatId, current)
  if (change) rulesTold.set(row.chatId, current)
  return change
}

/** Who the envelope can name: the sender, then everyone else it names (recipients, the quoted author) that the row identifies. */
function envelopeIdentities(row: AgentInboxUnreadRow): Map<string, GuguIdentity> {
  const identities = new Map<string, GuguIdentity>()
  if (row.senderUserId) {
    identities.set(row.senderUserId, {
      guguNumber: row.senderGuguNumber,
      displayName: row.senderDisplayName,
      isAgent: row.senderType === 'agent',
    })
  }
  // Everyone the envelope names besides the sender: whom it is for, and whose message it quotes (that can be the
  // agent itself, quoted back by its owner) — else the envelope can only give their bare id.
  const namedIds = [...new Set(
    [...(row.toUserIds ?? []), row.replyToSenderUserId].filter((id): id is string => !!id && id !== row.senderUserId && id !== '*'),
  )]
  for (const id of namedIds) {
    const identity = row.namedIdentities?.get(id)
    if (identity) identities.set(id, identity)
  }
  return identities
}

/**
 * The row's thread seed when it is still to fetch: started (or reused from the cache) and recorded in both maps, before
 * anything awaits; null when there is no thread, no fetcher, or the thread is already bootstrapped or seeded.
 */
function startThreadSeed(
  agentUserId: string,
  row: AgentInboxUnreadRow,
  deps: AgentInboxReaderDeps,
  effectiveThreadRoot: string | null,
  threadSeeds: Map<string, Promise<string | null>>,
  threadSeedCache: Map<string, Promise<string | null>>,
): { key: string; seed: Promise<string | null> } | null {
  const fetchThreadMessages = deps.fetchThreadMessages
  if (effectiveThreadRoot && fetchThreadMessages) {
    const key = `${agentUserId}:${row.chatId}:${effectiveThreadRoot}`
    if (!threadBootstrapped.has(key) && !threadSeeds.has(key)) {
      const seed = threadSeedCache.get(key) ?? (async () => {
        try {
          const threadRows = await fetchThreadMessages(row.chatId, effectiveThreadRoot)
          const senders = [...new Set(threadRows.flatMap((entry) => entry.senderUserId ?? []))]
          const labels = deps.resolveGuguIds
            ? await deps.resolveGuguIds(senders, deps.accessToken).catch((error: unknown) => {
                log.warn({ err: error instanceof Error ? error.message : String(error) }, 'thread-bootstrap identity resolve failed')
                return new Map<string, GuguIdentity>()
              })
            : new Map<string, GuguIdentity>()
          const context = buildThreadBootstrapBody(threadRows, {
            selfAgentUserId: agentUserId,
            labelFor: (id) => identityShown(labels, id) ?? encodeTypedId('user', id),
          })
          return context
        } catch (error) {
          // A failed attempt belongs to this batch only; the next pull can try again.
          log.warn(
            { chatId: row.chatId, threadRootId: effectiveThreadRoot, err: error instanceof Error ? error.message : String(error) },
            'thread-bootstrap fetch failed; delivering without seed',
          )
          return null
        }
      })()
      threadSeedCache.set(key, seed)
      threadSeeds.set(key, seed)
      return { key, seed }
    }
  }
  return null
}

/** The readable message and attachment references. The envelope carries the agent's annotation context separately. */
function deliveredContent(row: AgentInboxUnreadRow): string {
  // Only an attachment message is one: a text that reads like an envelope is delivered as written.
  const attachment = row.contentType === 'attachment'
    ? parseAttachmentContent(row.content, { id: row.id, file_item_id: row.fileItemId, file_blob_id: row.fileBlobId }) : null
  // An attachment reaches its agent as a reference: what it is, then how to fetch it. Bytes move only when the agent calls
  // download_file on the machine it runs on: with the folder file's link, or, for bytes kept outside the folder (a whisper),
  // the message's own link. A deleted item says there are none.
  const itemId = attachment?.source.kind === 'item' ? attachment.source.itemId : null
  const where: AttachmentWhere | null = attachment?.source.kind === 'gone' ? 'gone'
    : itemId ? { fetch: groupFileLink(itemId) }
    : attachment?.source.kind === 'message' && row.fileBlobId ? { fetch: storedMessageLink(row.chatId, row.id) } : null
  return annotatedMessageText(`${row.content}${attachmentLocationLines(itemId, where)}`, row.annotations)
}

/** The chat as the envelope describes it; ownDm marks a DM or AI chat whose sender is the agent's owner. */
function deliveryChat(row: AgentInboxUnreadRow, deps: AgentInboxReaderDeps) {
  return { publicId: row.chatPublicId, name: row.chatName, kind: row.chatKind,
    ownDm: row.chatKind === 'dm' && !!deps.ownerUserId && row.senderUserId === deps.ownerUserId }
}

/**
 * What an accepted unit records, once: its rows read (in chat order), its threads bootstrapped, and the outcome. An injection runs it at admission; an enqueuing host at its agent's acceptance.
 */
async function settleAccepted(agentUserId: string, sources: readonly AgentInboxSource[], deps: AgentInboxReaderDeps): Promise<void> {
  await advanceCursor(agentUserId, sources.map((source) => ({ ...source, envelope: '' })), deps, Date.now())
  for (const source of sources) {
    if (source.bootstrapKey) threadBootstrapped.add(source.bootstrapKey)
  }
}

/** What a host owes the cloud about these rows, named so that each debt is retried on its own (`retryInboxReceipt`). */
const owed = (what: 'read' | 'closed', agentUserId: string, sources: readonly AgentInboxSource[]): string =>
  `${what}:${agentUserId}:${sources.map(source => source.row.id).join(',')}`

/** Between two rows of one batch the account may have signed out: the rest is not this sign-in's to say. It throws,
 * so the rows stay owed (an accepted row stays unsettled) and the sign-in that owns them says them. */
function stillSignedIn(era: number): void {
  if (era !== inboxReceiptEra()) throw new Error('The account signed out before the rest of this batch was said')
}

// supabase-js answers a request that got no response with status 0, keeping only the transport error's text.
const transient = (error: unknown): boolean => {
  const status = (error as { status?: unknown } | null)?.status
  return (typeof status === 'number' && (status === 0 || status >= 500)) || isTransientNetworkError(error)
}

/**
 * An enqueuing host's agent accepted these rows: settle them exactly as an accepted injection does. This runs outside
 * any pull, so a receipt that failed on the network or a 5xx is said again by its owner (`again`, bounded:
 * `retryInboxReceipt`). Any other refusal is not retried.
 */
export async function markInboxRowsRead(agentUserId: string, sources: readonly AgentInboxSource[], deps: AgentInboxReaderDeps, again: () => void): Promise<void> {
  const debt = owed('read', agentUserId, sources), era = inboxReceiptEra()
  try {
    await settleAccepted(agentUserId, sources, deps)
    clearInboxReceiptRetry(debt)
  } catch (error) {
    if (transient(error)) retryInboxReceipt(debt, error, again, era)
    throw error
  }
}

/**
 * An enqueuing host could not deliver these rows: say so in their chats, as a failed injection does. `final`: the host
 * will never deliver them (their row failed), so once said they are settled too, as a turn that failed
 * after admission is; otherwise (a start that failed, retried later) they stay unread for that delivery.
 */
export async function discloseInboxRowsFailed(agentUserId: string, sources: readonly AgentInboxSource[], deps: AgentInboxReaderDeps,
  outcome: { kind: 'retained' } | { kind: 'failed'; cause: unknown } | { kind: 'unknown' } | { kind: 'turnFailed'; cause: unknown }): Promise<Disclosure> {
  // The agent took the rows (they are read) and the turn it ran for them failed: said as that turn's failure, as a
  // reader-injected unit's failed completion is.
  if (outcome.kind === 'turnFailed') return discloseBatchFailure(agentUserId, sources, deps, outcome.cause, failureReason(outcome.cause))
  // A start that failed keeps its rows queued for the retry: said as retained, left unread for that delivery.
  if (outcome.kind === 'retained') return discloseBatchFailure(agentUserId, sources, deps, undefined, 'notAdmitted')
  // A failed row never reached the agent, so it is not an agent read: it stays unread, and the host's failed source membership
  // keeps it from being resent. Said as not delivered, unless the cause names something the person can act on.
  if (outcome.kind === 'failed') {
    return discloseBatchFailure(agentUserId, sources, deps, outcome.cause, agentFailureReason(errorText(outcome.cause)) ?? 'deliveryRejected', true)
  }
  // Handed over, never resent, outcome unknown: said truthfully, then closed. A close that cannot land (an identity
  // removed by the archive may not mark its inbox) was logged and must not stop the unit from settling; one that failed
  // on the network or a 5xx is said again (bounded), since no pull will ever bring the chance back.
  // The sign-in this work began under, read before anything is awaited: once the account has signed out, what is left
  // of it does nothing more (the next sign-in says what is still owed).
  const era = inboxReceiptEra()
  const said = await discloseBatchFailure(agentUserId, sources, deps, undefined, 'outcomeUnknown')
  if (era !== inboxReceiptEra()) return said
  const debt = owed('closed', agentUserId, sources)
  const close = (): Promise<void> => closeInboxRows(agentUserId, sources, deps, 'unknown').then(() => clearInboxReceiptRetry(debt), (error: unknown) => {
    if (isSqliteBusy(error)) throw error
    log.error({ agentUserId, err: error instanceof Error ? error.message : String(error) }, 'inbox rows with an unknown outcome could not be closed')
    if (transient(error)) retryInboxReceipt(debt, error, () => void close(), era)
  })
  await close()
  return said
}

export interface InboxRowsClosed { agentUserId: string; messageIds: readonly string[]; reason: 'unknown' | 'let-go' }

/**
 * THESE ROWS WILL NEVER BE HANDED OVER (THEIR OUTCOME IS UNKNOWN, OR A PERSON LET THEIR FAILED ROW GO). THEY ARE CLOSED,
 * NOT READ: NO LATER PULL HANDS THEM OVER AGAIN, AND THE SENDER IS NOT TOLD THE AGENT READ WHAT IT NEVER GOT.
 * Their chats were already told. An App's rows have no read state: its own cursor moves, as before.
 */
export async function closeInboxRows(agentUserId: string, sources: readonly AgentInboxSource[], deps: AgentInboxReaderDeps,
  reason: InboxRowsClosed['reason']): Promise<void> {
  const messageIds = sources.filter(source => !source.row.app).map(source => source.row.id)
  // One call a row: the cloud function holds one row's lock and nothing else, so it cannot deadlock with another writer.
  const era = inboxReceiptEra()
  const close = deps.closeRows ?? (async (input: InboxRowsClosed) => {
    for (const messageId of input.messageIds) {
      stillSignedIn(era)
      await identityRpc('agent_inbox_mark', { p_agent_user_id: input.agentUserId, p_message_id: messageId, p_what: 'closed', p_reason: input.reason }, deps.accessToken)
    }
  })
  if (messageIds.length) await close({ agentUserId, messageIds, reason })
  await advanceCursor(agentUserId, sources.filter(source => source.row.app).map((source) => ({ ...source, envelope: '' })), deps)
}

/**
 * 游标推进(at-least-once 的「after」支):只推进**这次注入受理过**的行,按每 chat 的 seq 升序;
 * 某一条推进失败就停止该 chat 的后续推进(保序),披露并向触发方抛错;游标保持原位,后续触发会重拉,重复以稳定 id 显形。
 */
async function advanceCursor(
  agentUserId: string,
  members: PreparedMessage[],
  deps: AgentInboxReaderDeps,
  /** When the session admitted these rows: the read receipt the sender waits for is timed from here. */
  admittedAt?: number,
): Promise<void> {
  const markRead = deps.markRead
    ?? ((input: AgentDeliveredMessageRead) => markAgentDeliveredMessageRead(input, { accessToken: deps.accessToken }))
  const byChat = new Map<string, PreparedMessage[]>()
  const appSeqs = new Map<string, number>()
  const appKey = (app: NonNullable<AgentInboxUnreadRow['app']>) => `${app.source}\n${app.key}`
  for (const member of members) {
    const list = byChat.get(member.row.chatId) ?? []
    list.push(member)
    byChat.set(member.row.chatId, list)
    if (member.row.app) {
      const key = appKey(member.row.app)
      appSeqs.set(key, Math.max(appSeqs.get(key) ?? member.row.app.seq, member.row.app.seq))
    }
  }
  const era = inboxReceiptEra()
  for (const [chatId, chatMembers] of byChat) {
    const ordered = [...chatMembers].sort((a, b) => a.row.seq - b.row.seq)
    for (const member of ordered) {
      try {
        stillSignedIn(era)
        if (member.row.app) {
          const seq = appSeqs.get(appKey(member.row.app))
          if (seq === undefined) continue
          appSeqs.delete(appKey(member.row.app))
          if (!deps.ackApp) throw new Error('an App inbox row has no ackApp handler')
          await deps.ackApp({ source: member.row.app.source, agentUserId, key: member.row.app.key, seq })
        } else {
          await markRead({ chatId, messageId: member.row.id, agentUserId })
          if (admittedAt !== undefined) {
            log.debug({ agentUserId, chatId, messageId: member.row.id, sinceAdmissionMs: Date.now() - admittedAt }, 'agent read receipt written')
          }
        }
      } catch (error) {
        if (isSqliteBusy(error)) throw error
        log.error(
          { agentUserId, chatId, messageId: member.row.id, err: error instanceof Error ? error.message : String(error) },
          'cursor advance failed after accepted injection; the tail of this chat will be re-pulled (duplicates stay visible by stable id)',
        )
        // The agent has these rows: a read receipt that did not land is the host's own failure, never said in the chat.
        // The cloud row stays unread, so a later pull settles it (an enqueuing host's duplicate retries its read marker).
        throw error
      }
    }
  }
}

/**
 * 批失败披露:按来源 chat 分别落一条 system 行,文案按批如实说(❌ 不伪装成单条失败)。
 * 这一行是写进对话、给对话里所有人(别的成员、别的设备)看的持久记录 ⇒ ❌ 内部编号(owner 10-11 定,#7103):
 * 稳定 id 只进去重键与日志。原因说「咕咕这边出错了」—— 走到这里时手上没有原因码(注入口抛的是
 * 「has no local session-page runtime」这类宿主自己的错),❌ 为它另开一条递原因的通道。
 */
async function discloseBatchFailure(
  agentUserId: string,
  members: readonly Pick<PreparedMessage, 'row'>[],
  deps: AgentInboxReaderDeps,
  completionError: unknown,
  reason: AgentFailureReason,
  beforeAdmission = false,
): Promise<Disclosure> {
  const post = deps.postDisclosure ?? ((input: DisclosureRow) => postDeliveryDisclosureRow(input, deps.accessToken))
  const quotaResetAt = agentQuotaResetAt(reason, errorText(completionError))
  const detail = failureDetail(reason, completionError)
  const byChat = new Map<string, Pick<PreparedMessage, 'row'>[]>()
  const byApp = new Map<string, { source: string; key: string }>()
  for (const member of members) {
    if (member.row.app) {
      const { source, key } = member.row.app
      byApp.set(`${source}\n${key}`, { source, key })
      continue
    }
    const list = byChat.get(member.row.chatId) ?? []
    list.push(member)
    byChat.set(member.row.chatId, list)
  }
  // Said only when every chat (and every App's) got its row: an App that failed leaves it unsaid.
  let said = byChat.size + byApp.size > 0
  // The owner's switch: off, the agent answers no one in the chat, and its owner sees the failure at the composer.
  const autoReply = await failureAutoReplyOn(agentUserId, reason, byChat.size, deps)
  // App 来源:失败交给那个 App 记(它自己的界面上给主人看),❌ 写成一条回复。没受理(游标没动、会重投)与受理了但那一轮失败分开记。
  for (const { source, key } of byApp.values()) {
    const state: AppInboxFailure = completionError === undefined || beforeAdmission ? 'undelivered' : 'turn_failed'
    try {
      if (!deps.recordAppFailure) throw new Error('an App inbox row has no recordAppFailure handler')
      await deps.recordAppFailure({ source, agentUserId, key, state, error: reason })
    } catch (error) {
      said = false
      log.error(
        { agentUserId, source, key, state, err: error instanceof Error ? error.message : String(error) },
        'an App could not record a delivery failure; the command row carries it',
      )
    }
  }
  for (const [chatId, chatMembers] of byChat) {
    const ids = chatMembers.map((member) => beforeAdmission ? member.row.id : encodeTypedId('msg', member.row.id))
    // A failed turn is said as failed, whatever the agent said before it failed: whether it answered is the delivery's
    // fact, never the turn's outcome (owner 11-30: 「失败不就是失败, 和有没有回复有毛线关系」; turn-identity contract C6).
    // The row is public: saying it about whispers alone would tell the chat who was whispered to (the rule
    // `discloseUndeliverable` follows). Left unsaid, the command records reply_notice=context and the owner sees it at the composer.
    // The owner's switch off: the agent answers no one in the chat either, and the owner sees it the same way.
    const unsaid = chatMembers.every((member) => member.row.isWhisper) ? 'turn failure on whispers kept out of the public chat; shown to the owner'
      : autoReply ? null : 'automatic failure reply is off for this agent; shown to the owner'
    if (unsaid) {
      said = false
      log.warn({ agentUserId, chatId, messageIds: ids, reason }, unsaid)
      continue
    }
    const key = `${beforeAdmission ? 'delivery-rejected' : 'turn-failure'}:batch:${createHash('sha256').update([agentUserId, ...ids].join(',')).digest('hex').slice(0, 32)}`
    try {
      const publicRows = chatMembers.map(member => member.row).filter(row => !row.isWhisper)
      await post({ agentUserId, chatId, threadRootId: chatMembers[0]!.row.threadRootId, key, reason, quotaResetAt, detail,
        addressed: failureAnswersSender(reason) ? addressedSenders(agentUserId, publicRows) : [],
      })
      log.warn({ agentUserId, chatId, messageIds: ids, key }, 'turn-failure said in the source chat')
    } catch (error) {
      said = false
      log.error(
        { agentUserId, chatId, err: error instanceof Error ? error.message : String(error) },
        'turn-failure disclosure post failed; this failure remains undisclosed',
      )
    }
  }
  return { said, reason }
}

/**
 * Whether the agent answers the people it cannot reply to (identity.users.failure_auto_reply, set on its detail page).
 * A read that fails is logged and taken as the product default, on: a lost setting must not silence the agent.
 */
async function failureAutoReplyOn(agentUserId: string, reason: AgentFailureReason, chats: number, deps: AgentInboxReaderDeps): Promise<boolean> {
  if (chats === 0 || !failureAnswersSender(reason)) return true
  try {
    if (deps.failureAutoReply) return await deps.failureAutoReply(agentUserId)
    const query = new URLSearchParams({ select: 'failure_auto_reply', id: `eq.${agentUserId}` })
    const response = await egress.fetch(`${getSupabaseUrl().replace(/\/+$/, '')}/rest/v1/users?${query}`, {
      headers: { apikey: getSupabaseAnonKey(), Authorization: `Bearer ${deps.accessToken}`, 'Accept-Profile': 'identity' },
    })
    if (!response.ok) throw new Error(`HTTP ${response.status} ${await response.text().catch(() => '')}`)
    const rows = await response.json() as Array<{ failure_auto_reply?: unknown }>
    const value = Array.isArray(rows) ? rows[0]?.failure_auto_reply : undefined
    if (typeof value !== 'boolean') throw new Error('no failure_auto_reply on the agent row')
    return value
  } catch (error) {
    log.error({ agentUserId, err: errorText(error) }, 'failure auto-reply setting unreadable; answering as the default (on)')
    return true
  }
}

/** An error's message, also for a serialized one (session-life reports `{ name, message }`, not an Error). */
function errorText(error: unknown): string {
  if (error instanceof Error) return error.message
  const message = error && typeof error === 'object' && 'message' in error ? error.message : null
  return typeof message === 'string' ? message : String(error)
}

/** 受理后那一轮失败的原因,按上游的错误说。没受理的(notAdmitted / deliveryRejected / outcomeUnknown)由调用处按阶段直接给。 */
function failureReason(completionError: unknown): AgentFailureReason {
  return agentFailureReason(errorText(completionError)) ?? 'generic'
}

/** An unclassified failure says the agent's own error; a classified one is said by its reason alone. */
function failureDetail(reason: AgentFailureReason, completionError: unknown): string | undefined {
  return reason === 'generic' && completionError !== undefined ? errorText(completionError) : undefined
}

/** What a batch failure's disclosure did: whether its row is in the chat, and the reason it was told with. */
type Disclosure = { said: boolean; reason: AgentFailureReason }

/**
 * A batch's failure once the host has disclosed it (编号 17): whether its row went into the chat (#7125 同一次失败只说一次 —
 * the host puts up no second notice for a said failure), and the reason it was classified with, so the delivery command
 * records that same reason and nothing downstream classifies the raw error again. One per failure, wrapping what was
 * thrown (its message kept): the same error object thrown for two batches is not the same failure (148 评审).
 */
export class DisclosedFailure extends Error {
  readonly disclosedInChat: boolean
  readonly reason: AgentFailureReason
  constructor(failure: unknown, disclosure: Disclosure) {
    super(errorText(failure), { cause: failure })
    this.name = 'DisclosedFailure'
    this.disclosedInChat = disclosure.said
    this.reason = disclosure.reason
  }
}

/** This failure was said in the chat it came from: the host shows nothing more for it. */
export function isSaidInChat(failure: unknown): boolean {
  return failure instanceof DisclosedFailure && failure.disclosedInChat
}
