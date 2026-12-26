#!/usr/bin/env node
import { serverNow, withServerClock } from '@gugu/core/shared/serverClock'
import { egress, EgressError } from '@gugu/core/shared/egress'
import { egressErrorText } from '../foundation/egress/error-text'
import { conversationLink, groupFileLink, parseConversationLink, parseGroupFileLink } from '@gugu/core/shared/ui/guguLink'
import { compareByName } from '@gugu/core/shared/ui/chatModels'
import { resolveReplyDelivery } from '@gugu/core/shared/replyDelivery'
import { markdownLiteral } from '@gugu/core/shared/markdownLiteral'
import { prependMentions } from '@gugu/core/shared/prependMentions'
import { mapWithConcurrency } from '@gugu/core/shared/mapWithConcurrency'
import { readSendReceipt } from './message-delivery-blocks.mjs'
import { getLocalTimeZone } from '../../src/session/shared/core/automations/timezone'
import { withMcpSessionTimestamps, withMcpTimestamps } from '../../preinstalled-apps/workspace/tool-timestamp.mjs'

import { requireAgentFileAccess } from '@gugu/core/local/state/agentFileBoundary'
import { createHash, randomUUID } from 'node:crypto'
import { TOOL_OUTPUT_BYTE_BUDGET } from './mcp-tool-description-budget.mjs'
import { chmod, mkdir, readFile, rm, writeFile } from 'node:fs/promises'
import { existsSync, openAsBlob } from 'node:fs'
import { FileUnreadableError, readUploadFile, uploadFileInfo } from '../uploadFileRead'
import { basename, dirname, isAbsolute, join, resolve as resolvePath } from 'node:path'
import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js'
import { ListToolsRequestSchema } from '@modelcontextprotocol/sdk/types.js'
import { toJsonSchemaCompat } from '@modelcontextprotocol/sdk/server/zod-json-schema-compat.js'
import { z } from 'zod'
import { tokenizeMarkdownMath } from '../../../../packages/core/src/shared/markdownMath.mjs'
import { findRosterNameHits } from '../../../../packages/core/src/shared/rosterNameMatching.mjs'
import { findMentionSpans } from '../../../../packages/core/src/shared/mentionToken.mjs'
import { EXTENSION_ARCHIVE_MIME, resolveAttachmentMimeType } from '../../../../packages/core/src/shared/imageMime.mjs'
import { fileStoreDirectory, recordFileOrigin, saveToFileStore, storeFileBytes } from '@gugu/core/local/files/fileSnapshots'
import { ATTACHMENT_PENDING_WAIT_MS, AttachmentUploadPendingError, fileRefKey, isFileIntegrityError } from '@gugu/core/shared/fileResolver'
import { TYPED_ID_KINDS, decodeIdentityAddress, decodeTypedId, encodeTypedId } from '../../../../packages/core/src/shared/typedId.mjs'
import { matchIdPrefix, messageSeqOf, uuidPrefixRange } from '../../../../packages/core/src/shared/idPrefix'
import { WORKSPACE_TEXT_MAX_BYTES, workspaceUploadKind } from '../../../../packages/core/src/shared/workspaceUpload.mjs'
import { parseAttachmentContent } from '../../../../packages/core/src/shared/ui/attachmentModels'
import { parseWidgetMessage } from '../../../../packages/core/src/shared/ui/widgetModels'
import { messageReferenceBlocks } from '@gugu/session-shared/markdown/dialect'
import { ATTACHMENTS_FOLDER, attachmentFolderLine, READ_ONLY_FILE_HOW_TO_CHANGE, SHARED_READ_ONLY_COPY } from '../../../../packages/core/src/shared/attachmentFolderLine'
import { namesNoOneRefusal, RECIPIENTS_REQUIRED_RULE } from '../../../../packages/core/src/cloud/recipientsRequired'
import { accountAttachmentsEndpoint, AttachmentsError, attachmentSizeLimit, commitAttachment, contentRequestId, placeAttachment, retryableAttachmentError, SEND_GROUP_MAX_FILES, sendAttachments, sendFileAsOwner, shareAttachment, withUploadedAttachment } from '../../../../packages/core/src/cloud/attachmentsApi'
import { blobSha256 } from '../../../../packages/core/src/shared/fileDigest'
import { expressionBackendError, expressionRpcFault } from '../../../../packages/core/src/shared/ui/agentExpressionCompatibility'
import { saveAgentSticker, manageAgentStickers, prepareAgentStickerImage } from '../../../../packages/core/src/shared/ui/agentStickerWrites'
import { fileBlob } from '../../../../packages/core/src/shared/fileResolver'
import { searchAgentStickers, readAgentSticker, stickerNameForSend, withoutUnsetSendOptions } from '../../../../packages/core/src/shared/ui/agentStickerLibrary'
import { assertStickerReuseGroup, confirmedStickerReceipt, resolveStickerReuse, STICKER_REUSE_DESCRIPTION } from '../../../../packages/core/src/shared/ui/stickerExpressions'
import { createGroupWithInvitations } from '../../../../packages/core/src/cloud/groupChat'
import { createGroupAdmin, setGroupAvatar } from '../../../../packages/core/src/cloud/groupAdmin'
import { AGENT_AVATAR_MAX_BYTES, replacedAgentAvatarPath, setOwnedAgentAvatar } from '../../../../packages/core/src/cloud/agentAvatar'
import { imagePixelSize } from '../../../../packages/core/src/shared/imagePixelSize'
import { createGroupWebhooks, groupWebhookUrl } from '../../../../packages/core/src/cloud/groupWebhooks'
import { createGroupBots } from '../../../../packages/core/src/cloud/groupBots'
import { permanentlyRemove } from '../../../../packages/core/src/cloud/agentIdentityRemoval'
import { describeToolFamilies, registerGuguTool } from './register-gugu-tool.mjs'
import { currentGuguToolInvocation } from '../../shared/mcp/tool-call-context.mjs'
import { GENERATE_VIDEO_TOOL, videoGenerationArgs } from './gugu-video-generation'
import { GENERATE_IMAGE_TOOL, imageContentType, imageGenerationArgs } from './gugu-image-generation'
import {
  agentStatusFilterSchema,
  listWindowShape,
  matchesAgentStatus,
  pinnedFilterSchema,
  windowResult,
} from './list-window.mjs'
import { GUGU_MCP_SERVER_NAME } from './gugu-mcp-name.mjs'
import { readTranscriptionAudio, TRANSCRIBE_AUDIO_TOOL, TRANSCRIPT_CONTENT_TYPE, transcriptionArgs, transcriptionFilename } from './gugu-audio-transcription'
import { chatActivityTool } from './chat-activity.mjs'
import { createLogger } from '../lib/logger'
import { effectiveGroupRules, recordSessionContextRules } from '../../../../packages/core/src/local/agent/groupRules'
import { agentInstructionsBlock, instructionsTold, readAgentInstructions, recordInstructionsTold } from '../../../../packages/core/src/local/agent/agentInstructions'
import { anySignal } from '@gugu/core/shared/anySignal'
import { marketExpertCopy } from '../../src/session/shared/extensions/market-experts'

const log = createLogger('gugu-mcp-host')

/**
 * @typedef {Object} GuguImContext
 * @property {string} supabaseUrl
 * @property {string} anonKey
 * @property {string} agentId
 * @property {string} guguHome
 * @property {(signal?: AbortSignal) => Promise<string>} getAccessToken
 * @property {((action: object, signal?: AbortSignal) => Promise<unknown>)=} runHostAction
 */
const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i

// ── id 边界（id 收敛第三刀，见 typedId.mjs）─────────────────────────────────────────
// 存储层是裸 UUID；agent 看到的 identity id 一律 `user:<id>`（人和 agent 同表同列，一种标签），消息 id 一律
// `msg:<id>`。入参在 dispatchTool 解码（裸 id / 类型不符当场报错），出参在同一处按字段名编码。chat_id 不动：它
// 本就接受可读的 public_id。编解码只在这一处，双向强制。
const USER_ID_FIELDS = new Set([
  'actor_user_id', 'user_id', 'sender_user_id', 'owner_user_id', 'peer_user_id', 'friend_user_id', 'source_sender_user_id', 'agent_user_id',
  'creator_user_id', 'author_id', 'inviter_user_id', 'inviter_account_user_id', 'invitee_user_id', 'decision_user_id',
  'userId', 'agentUserId',
])
const USER_ID_LIST_FIELDS = new Set(['to_user_ids', 'member_user_ids', 'from_user_ids'])
/** `*` in to_user_ids is @all, as the composer's @all writes it: the one way a message addresses everyone. */
const ALL = '*'
const MESSAGE_ID_FIELDS = new Set([
  'reuse_sticker_from',
  'reply_to_message_id', 'thread_root_id', 'source_message_id', 'owner_request_message_id', 'message_id', 'client_message_id', 'around',
])
const MESSAGE_ID_LIST_FIELDS = new Set(['source_message_ids'])
/** def.messageRows 的工具(history/search):行的 `id` 就是消息 id。集合从 TOOL_DEFS 派生,❌ 不再手维护侧表。 */
let MESSAGE_ROW_TOOLS = new Set()

function decodeIdList(kind, list, field) {
  if (list == null) return list
  if (!Array.isArray(list)) return list
  // Blank / non-string entries are left for the handler's own validation, whose messages name the
  // parameter contract; only real ids are decoded here.
  return list.map((value, index) =>
    typeof value === 'string' && value.trim() ? decodeTypedId(kind, value, `${field}[${index}]`) : value,
  )
}

/**
 * `to_user_ids` 收**三种** typed 地址,和 `session_message` 的 `to` 同一条链(#4631 把「收件人怎么写」
 * 统一成 typed address 时,这一格是唯一还只收裸 UUID 的;#5048 加上咕咕号短写法):
 *   · `user:<uuid>`  —— 当场解成裸 UUID(存储形态);
 *   · `gugu:<号>`    —— 语法在这儿验(`decodeIdentityAddress`,唯一入口),归一成 `gugu:<n>` 留到发送那一刻,
 *                      由 `identity.search_users` 解析成 canonical id(见 `resolveRecipientAddresses`);
 *   · `session:<id>` —— 原样留到发送那一刻,由宿主的本机名录解析成该会话的 canonical
 *                      `identity.users.id`(见 `resolveRecipientAddresses`)。
 * 为什么不在这儿解析:这一层是同步的 id 边界,而 `session:` 要问的那个身份是**发送那一刻**才
 * 一定存在的 —— spawn 刚落地时 child 还没供给身份,回执却必须现在就把地址交出去;`gugu:` 要问的是
 * 云端名录,同样是异步的。
 */
function decodeRecipientList(list, field) {
  if (list == null || !Array.isArray(list)) return list
  return list.map((value, index) => {
    if (typeof value !== 'string' || !value.trim()) return value
    const trimmed = value.trim()
    if (trimmed.startsWith('session:') || trimmed === ALL) return trimmed
    const address = decodeIdentityAddress(trimmed, `${field}[${index}]`)
    return address.kind === 'user' ? address.id : `gugu:${address.number}`
  })
}

/**
 * 咕咕号 → identity 行。名录 = `identity.search_users`(与「添加好友」搜索同一条 SECURITY DEFINER RPC,
 * ❌ 不另开更宽的查人路径):查得到的是人和 owner 自己的 agent,别人的 agent 查不到。RPC 还会按昵称
 * 子串命中别人,号只认相等。查不到就 fail loud —— 这是 `profile_lookup` 与 `gugu:` 寻址共用的唯一解析点。
 */
async function lookupGuguNumber(number, deps) {
  const rows = await deps.restRpc('search_users', { p_query: String(number) }, 'identity')
  let hit = (Array.isArray(rows) ? rows : []).find((row) => Number(row?.gugu_number) === number)
  if (!hit) {
    // search_users 按设计不返回调用者自己(`u.id <> auth.uid()`),而这里的 JWT 是 owner 的 ⇒ owner 自己的号
    // 在那条路上永远查不到 —— 可 owner 正是 agent 最常写的收件人(mac1 实测 2026-09-05:agent 给 owner
    // 发 gugu:<号> 被拒「not visible」)。补的只是「自己那一行」:按 JWT sub 精确读一行,❌ 不是更宽的查人路径。
    const me = parseJwtPayload(await deps.context.getAccessToken())?.sub
    if (typeof me === 'string' && me) {
      const own = await deps.restGet(
        `users?id=eq.${enc(me)}&gugu_number=eq.${number}&select=id,display_name,type,gugu_number`,
        'identity',
      )
      // 只认「就是自己这一行、号相等」:别的行一概不算命中(这条路的合同就是这么窄)。
      hit = (Array.isArray(own) ? own : []).find((row) => row?.id === me && Number(row?.gugu_number) === number)
    }
  }
  if (!hit) {
    throw new Error(`no person or agent of your owner with Gugu number ${number} is visible to you (unassigned, another account’s agent, or mistyped)`)
  }
  return hit
}

/** `profile_lookup` 的入参:数字,或 typed 身份短址(agent 从信封 / 名录里抄来的原样)。 */
function guguNumberArg(value) {
  if (typeof value === 'string' && value.trim().startsWith('gugu:')) {
    return decodeIdentityAddress(value, 'gugu_number').number
  }
  const number = Math.trunc(Number(value))
  if (!Number.isFinite(number) || number <= 0) {
    throw new Error('gugu_number must be a positive integer, or the typed address gugu:<number>')
  }
  return number
}

function userIdArg(value) {
  const address = decodeIdentityAddress(value, 'gugu_number')
  if (address.kind !== 'user' || !UUID_RE.test(address.id)) {
    throw new Error('gugu_number user:<uuid> address must contain a canonical identity UUID')
  }
  return address.id
}

function friendUserIdArg(value) {
  const address = decodeIdentityAddress(value, 'friend_user_id')
  if (address.kind !== 'user' || !UUID_RE.test(address.id)) {
    throw new Error('friend_user_id must be the canonical user:<uuid> address from owner_friends_list')
  }
  return address.id
}

async function lookupUserId(id, deps) {
  const rows = await deps.restGet(
    `users?id=eq.${enc(id)}&select=id,display_name,type,gugu_number`,
    'identity',
  )
  const matches = Array.isArray(rows) ? rows.filter((row) => row?.id === id) : []
  if (matches.length !== 1) {
    throw new Error(`no person or agent with user address user:${id} is visible to you`)
  }
  return matches[0]
}

/**
 * `session:<id>` → 那条会话的 canonical `identity.users.id`(裸 UUID)。
 *
 * ⛔ **落库的必须是裸 UUID。** 悄悄话可见性(chat.message_visible_to)拿 `<uuid> = ANY(to_user_ids)` 直接判;
 * 一旦把 typed id 写进那一列,那条查询会**静默**查不到,症状长得像「消息没送到」。所以解析发生在
 * 建 row **之前**,row 里再也见不到 typed 形态。
 *
 * 解析源是宿主的本机会话名录(`session_peers` 同一条 host action):它按 conversationId 给出
 * canonical id。查不到就 fail loud —— ❌ 不静默丢掉一个收件人,那正好是「发了但没人醒」。
 */
export async function resolveRecipientAddresses(list, deps, field = 'to_user_ids') {
  if (!Array.isArray(list)) return list
  const needsSessions = list.some((v) => typeof v === 'string' && v.startsWith('session:'))
  const needsNumbers = list.some((v) => typeof v === 'string' && v.startsWith('gugu:'))
  if (!needsSessions && !needsNumbers) return list
  const addressable = []
  if (needsSessions) {
    if (!deps.context.runHostAction) {
      throw new Error(`${field}: session:<id> addressing needs the local session host bridge, which this caller has none of; pass user:<uuid> or gugu:<number> (from message_members) instead`)
    }
    const peers = await deps.context.runHostAction({ action: 'peers' })
    for (const row of Array.isArray(peers) ? peers : []) {
      const conversationId = row?.sessionId
      const userId = row?.identity?.users?.id
      if (typeof conversationId === 'string' && typeof userId === 'string' && userId) addressable.push({ conversationId, userId })
    }
  }
  // #5048 咕咕号短址:一号一次名录往返,同号去重;号不存在在这里就响,❌ 不静默丢掉一个收件人。
  const byNumber = new Map()
  if (needsNumbers) {
    const numbers = new Set(
      list.filter((v) => typeof v === 'string' && v.startsWith('gugu:')).map((v) => decodeIdentityAddress(v, field).number),
    )
    for (const number of numbers) byNumber.set(number, (await lookupGuguNumber(number, deps)).id)
  }
  return list.map((value, index) => {
    if (typeof value !== 'string') return value
    if (value.startsWith('session:')) {
      // Written whole or as its first 8+ characters: the same matcher as every short id (idPrefix.ts).
      const conversationId = matchIdPrefix({
        kind: 'session', id: decodeTypedId('session', value, `${field}[${index}]`), rows: addressable, keyOf: (row) => row.conversationId, noun: 'sessions',
        notFound: (written) => `${field}: ${written} is not an addressable session on this machine — it has no gugu identity yet (a just-spawned child gets one as it starts up) or it was deleted. ` +
          `session_peers lists what is addressable; message_members lists this chat's members.`,
      })
      const userId = addressable.find((row) => row.conversationId === conversationId).userId
      if (!UUID_RE.test(userId)) throw new Error(`${field}: host resolved ${value} to a non-UUID identity ${JSON.stringify(userId)}`)
      return userId
    }
    if (value.startsWith('gugu:')) {
      const userId = byNumber.get(decodeIdentityAddress(value, `${field}[${index}]`).number)
      if (!UUID_RE.test(userId)) throw new Error(`${field}: gugu number lookup resolved ${value} to a non-UUID identity ${JSON.stringify(userId)}`)
      return userId
    }
    return value
  })
}

/** agent → host: typed ids back to storage form; bare ids and wrong kinds fail loud by parameter name. */
function decodeImArgs(args) {
  if (!args || typeof args !== 'object' || Array.isArray(args)) return args
  const out = { ...args }
  for (const field of USER_ID_LIST_FIELDS) {
    // The direct callTool route sees the raw protocol value; a JSON-serialized array is accepted there
    // exactly as the SDK schema's preprocess accepts it, so it is normalized before its ids are decoded.
    if (!(field in out)) continue
    const normalized = normalizeRecipientInput(out[field])
    out[field] = field === 'to_user_ids'
      ? decodeRecipientList(normalized, field)
      : decodeIdList('user', normalized, field)
  }
  // `#N` (a seq in the named chat) is not a typed id: it passes to resolveMessagePrefixes. client_message_id is the agent's own key.
  const seqRef = (field, value) => field !== 'client_message_id' && messageSeqOf(value) !== null
  for (const field of MESSAGE_ID_FIELDS) {
    if (typeof out[field] === 'string' && out[field].trim() && !seqRef(field, out[field])) out[field] = decodeTypedId('msg', out[field], field)
  }
  for (const field of MESSAGE_ID_LIST_FIELDS) {
    if (Array.isArray(out[field])) {
      out[field] = out[field].map((value, index) => seqRef(field, value) ? value : decodeIdList('msg', [value], `${field}[${index}]`)[0])
    } else if (field in out) out[field] = decodeIdList('msg', out[field], field)
  }
  return out
}

/**
 * Owner 2026-11-16: a message id may be written as its first 8+ characters (idPrefix.ts, the same matcher as session ids).
 * It is matched against the messages this agent can read — in chatId when the tool names a chat — and only the full id
 * goes on. A full id (or anything that is not a prefix) is returned as written for the exact paths to judge.
 * `#N` names the message at seq N of chatId: the same single read (messages_by_id_as takes `#<seq>` with a chat).
 */
async function fullMessageId(deps, id, chatId = null, chatLabel = chatId) {
  const seq = messageSeqOf(id)
  if (seq !== null) {
    // The seq of a chat names one message in it.
    if (!chatId) throw new Error(`#${seq} names a message by its seq in a chat: pass that chat's chat_id, or the msg: id`)
    const [row] = await messagesAs(deps, `#${seq}`, { chatId })
    if (!row) throw new Error(`No message #${seq} you can read in chat ${chatLabel}; message_history lists messages with their seq`)
    return row.id
  }
  // A stored message id is opaque text (`turn-failure:batch:<hash>`): only the start of a UUID is a prefix.
  if (typeof id !== 'string' || !uuidPrefixRange(id)) return id
  const rows = await messagesAs(deps, id, { chatId })
  return matchIdPrefix({
    kind: 'msg', id, rows, keyOf: (row) => row.id, noun: 'messages',
    describe: (row) => `${JSON.stringify(String(row.content ?? '').slice(0, 40))}, ${row.created_at}`,
    notFound: (written) => `No message matches ${written} ${chatId ? `in chat ${chatLabel}` : 'among the messages you can read'}; message_history lists message ids`,
  })
}

/**
 * Every id argument of an IM tool written short, before its handler: message ids (client_message_id is the agent's own
 * key, never looked up), and recipients written `user:`/`aid:` + a prefix — matched among the members of the chat the
 * message goes to, however chat_id names it (the owner's address names the private chat with them), the ones a message
 * there can address (the same matcher, idPrefix.ts). A short recipient never reaches the database as written.
 */
async function resolveMessagePrefixes(args, deps) {
  const prefixed = (value) => typeof value === 'string' && uuidPrefixRange(value) !== null
  const short = (value) => prefixed(value) || messageSeqOf(value) !== null
  const fields = [...MESSAGE_ID_FIELDS].filter((field) => field !== 'client_message_id' && short(args[field]))
  const lists = [...MESSAGE_ID_LIST_FIELDS].filter((field) => Array.isArray(args[field]) && args[field].some(short))
  const recipients = Array.isArray(args.to_user_ids) && args.to_user_ids.some(prefixed)
  if (!fields.length && !lists.length && !recipients) return args
  const address = typeof args.chat_id === 'string' ? args.chat_id.trim() : ''
  const chatId = address && !/^(aid|user|gugu):/.test(address) ? await requireChat(args, deps) : null
  const out = { ...args }
  for (const field of fields) out[field] = await fullMessageId(deps, out[field], chatId, address)
  for (const field of lists) out[field] = await Promise.all(out[field].map((value) => fullMessageId(deps, value, chatId, address)))
  // With no chat_id the send itself is refused (requireChat); there is nothing to match the prefix among.
  if (recipients && address) {
    // The owner's address names the private chat of this agent and its owner: those two are its members, known without
    // opening it (a write the owner reads in this session or its terminal never opens that chat).
    const members = chatId
      ? (await memberRowsOfMyChat(chatId, deps)).map((row) => String(row.user_id))
      : [String(deps.context.agentId), await currentAuthUserId(deps)]
    out.to_user_ids = out.to_user_ids.map((id) => prefixed(id) ? matchIdPrefix({
      kind: 'user', id, rows: members, keyOf: (member) => member, noun: 'members',
      notFound: (written) => `to_user_ids: no member of chat ${address} matches ${written}; message_members lists them (someone outside the chat takes the whole id)`,
    }) : id)
  }
  return out
}

function encodeIdIfBare(kind, value) {
  return typeof value === 'string' && value && !value.includes(':') ? encodeTypedId(kind, value) : value
}

function encodeImValue(value, { messageRows }) {
  if (Array.isArray(value)) return value.map((item) => encodeImValue(item, { messageRows }))
  if (!value || typeof value !== 'object') return value
  const out = {}
  for (const [key, entry] of Object.entries(value)) {
    if (USER_ID_FIELDS.has(key)) out[key] = encodeIdIfBare('user', entry)
    else if (USER_ID_LIST_FIELDS.has(key) && Array.isArray(entry)) out[key] = entry.map((v) => v === ALL ? v : encodeIdIfBare('user', v))
    else if (MESSAGE_ID_FIELDS.has(key)) out[key] = encodeIdIfBare('msg', entry)
    else if (MESSAGE_ID_LIST_FIELDS.has(key) && Array.isArray(entry)) out[key] = entry.map((v) => encodeIdIfBare('msg', v))
    else if (key === 'id' && messageRows) out[key] = encodeIdIfBare('msg', entry)
    else if (key === 'identity' && entry && typeof entry === 'object' && entry.users && typeof entry.users === 'object') {
      // session_peers rows group the canonical identity under identity.users.id — same key, same tag.
      out[key] = { ...entry, users: { ...entry.users, id: encodeIdIfBare('user', entry.users.id) } }
    }
    else out[key] = encodeImValue(entry, { messageRows })
  }
  return out
}

/** What lets anyone into a group stays with the owner (@@@sandbox-seat). */
const withoutJoinToken = (key, value) => key === 'join_token' ? undefined : value

/** host → agent: encode ids in whatever the handler returned (JSON text, or the `sent (id=…)` receipt). */
function encodeImOutput(name, out, sandboxed) {
  if (typeof out !== 'string') return out
  const messageRows = MESSAGE_ROW_TOOLS.has(name)
  const trimmed = out.trim()
  if (trimmed.startsWith('{') || trimmed.startsWith('[')) {
    try {
      return JSON.stringify(encodeImValue(JSON.parse(trimmed, sandboxed ? withoutJoinToken : undefined), { messageRows }))
    } catch {
      return out
    }
  }
  return out.replace(/\(id=([0-9a-f-]{36})(?=[,)])/gi, (_m, id) => `(id=${encodeTypedId('msg', id)}`)
}

// ── Supabase REST / Storage 原语（profile 选 schema：chat / identity） ──
function restHeaders(context, accessToken, profile, extra = {}) {
  const h = {
    apikey: context.anonKey,
    Authorization: `Bearer ${accessToken}`,
    'Content-Type': 'application/json',
    ...extra,
  }
  if (profile) {
    h['Accept-Profile'] = profile
    h['Content-Profile'] = profile
  }
  return h
}
export async function restGet(context, path, profile = 'chat', fetchImpl = egress.fetch) {
  const accessToken = await context.getAccessToken()
  let res
  try {
    res = await cloudRequest(fetchImpl, `${context.supabaseUrl}/rest/v1/${path}`, {
      headers: restHeaders(context, accessToken, profile),
    })
  } catch (error) {
    if (error instanceof RpcHttpError) throw error
    const status = Number(error?.status)
    if (Number.isInteger(status) && status >= 400 && status <= 599) {
      throw new RpcHttpError(status, { accessToken })
    }
    throw error
  }
  if (!res.ok) {
    const detail = rpcErrorDetail(await res.text().catch(() => ''))
    throw new RpcHttpError(res.status, { accessToken, detail })
  }
  return res.json()
}
async function restInsert(context, table, row, profile = 'chat', fetchImpl = egress.fetch) {
  const accessToken = await context.getAccessToken()
  const res = await cloudRequest(fetchImpl, `${context.supabaseUrl}/rest/v1/${table}`, {
    method: 'POST',
    headers: restHeaders(context, accessToken, profile, { Prefer: 'return=minimal' }),
    body: JSON.stringify(row),
  })
  if (!res.ok) throw restWriteError(`INSERT ${table}`, res.status, await res.text())
}
/** Keep PostgREST's structured refusal fields separate from the HTTP error summary. */
export function restWriteError(what, status, body) {
  const error = new Error(`${what} → ${status} ${body}`)
  try {
    const parsed = JSON.parse(body)
    for (const key of ['code', 'hint', 'details']) if (typeof parsed?.[key] === 'string') error[key] = parsed[key]
    if (typeof parsed?.message === 'string') error.dbMessage = parsed.message
  } catch { /* not JSON: the raw text above is all there is */ }
  error.status = status
  return error
}
/**
 * #2383 收件人合不合格由库判(chat.messages 的 BEFORE INSERT 触发器,gugu-supabase#240):退群或身份已移除的
 * 归档 agent 照收、只给它记 refusal;从来不是成员的 id 才拒,带 hint recipient_not_member、details 列出这些 id。
 * 发送者自己没权限仍是 RLS 的 42501,不会走到这里。把这种拒绝还原成给 agent 看得懂的一句,其余原样抛。
 */
async function recipientRefusal(error, chatId, deps) {
  // An agent's group or topic message that is no reply to someone else's and names no one (gugu-backend
  // 20261220120000): the database's own words say what to pass, so they go to the agent as they are, the one place that
  // sentence is written.
  const namesNoOne = namesNoOneRefusal(error)
  if (namesNoOne) return new Error(namesNoOne)
  // The direct DB refusal has GW001 and the recipient in DETAIL. Attachments exposes the
  // same information through its existing recipient_not_member response.
  const viaAttachments = error instanceof AttachmentsError
  const notMember = error?.code === 'GW001' || error?.hint === 'recipient_not_member'
    || (viaAttachments && error.code === 'recipient_not_member')
  // Mixed-version servers still send the precise old membership message for whispers.
  const legacyMessage = viaAttachments && error.code === 'invalid' ? error.message
    : error?.code === '23514' ? error.dbMessage : undefined
  const oldWhisper = !notMember && typeof legacyMessage === 'string'
    ? /^A whisper goes to a member of this chat: (\S+) is not a member of \S+$/.exec(legacyMessage) : null
  if (!notMember && !oldWhisper) return error
  const ids = oldWhisper ? [oldWhisper[1]] : String(error.details ?? '').split(',').map((id) => id.trim()).filter(Boolean)
  return new Error(`Recipients are not members of chat ${chatId}: ${ids.map((id) => `user:${id}`).join(', ')}. ${await addressableMembers(chatId, deps)}`)
}
/** Who a refused send can go to instead, so the agent corrects the address from the refusal itself rather than guessing. */
async function addressableMembers(chatId, deps) {
  const ids = (await memberRowsOfMyChat(chatId, deps)).map((row) => String(row.user_id)).filter((id) => id !== deps.context.agentId)
  const names = new Map((await restGetInBatches(ids, (batch) =>
    deps.restGet(`users?id=in.(${batch.map(enc).join(',')})&select=id,display_name`, 'identity'))).map((user) => [user.id, user.display_name]))
  const shown = ids.slice(0, 30).map((id) => names.get(id) ? `${names.get(id)} (user:${id})` : `user:${id}`)
  const more = ids.length > shown.length ? ` and ${ids.length - shown.length} more (message_members lists them all)` : ''
  return `Members you can address: ${shown.join(', ') || 'none besides you'}${more}. Send again to one of these addresses.`
}
async function restPatch(context, path, body, profile = 'chat', fetchImpl = egress.fetch, returning = false) {
  const accessToken = await context.getAccessToken()
  const res = await cloudRequest(fetchImpl, `${context.supabaseUrl}/rest/v1/${path}`, {
    method: 'PATCH',
    headers: restHeaders(context, accessToken, profile, { Prefer: returning ? 'return=representation' : 'return=minimal' }),
    body: JSON.stringify(body),
  })
  if (!res.ok) throw new Error(`PATCH ${path} → ${res.status} ${await res.text()}`)
  return returning ? res.json() : undefined
}
export async function restRpc(context, name, body, profile = 'chat', fetchImpl = egress.fetch, signal) {
  const accessToken = await context.getAccessToken(signal)
  const res = await cloudRequest(fetchImpl, `${context.supabaseUrl}/rest/v1/rpc/${name}`, {
    signal,
    method: 'POST',
    headers: restHeaders(context, accessToken, profile),
    body: JSON.stringify(body || {}),
  })
  if (!res.ok) {
    const raw = await res.text().catch(() => '')
    const detail = rpcErrorDetail(raw)
    throw new RpcHttpError(res.status, { accessToken, detail, expressionRpcFault: expressionRpcFault(profile, name, res.status, raw) })
  }
  // void RPC → PostgREST 回空 body(204)；空 body 上
  // res.json() 会抛 "Unexpected end of JSON input"。容忍空 body 回 null（#1216 secretary 实测抓到）。
  const t = await res.text()
  return t ? JSON.parse(t) : null
}

/**
 * The request never got an answer (the egress says why: dns, connect, proxy, proxy-auth, tls, timeout, reset). What the
 * runtime said about it means nothing to an agent or the person reading the task, so the error says what is wrong in
 * their terms and what to do (`egressErrorText`); the egress already logged the cause.
 */
class RpcTransportError extends Error {
  constructor(kind = 'connect') { super(egressErrorText(kind)); this.name = 'RpcTransportError'; this.kind = kind }
}

/** Every REST primitive below sends through here, so a request that got no answer reads the same from each of them. */
async function cloudRequest(fetchImpl, url, init) {
  try {
    return await fetchImpl(url, init)
  } catch (error) {
    if (error instanceof EgressError) throw new RpcTransportError(error.kind)
    throw error
  }
}

export class RpcHttpError extends Error {
  // @@@5856 detail 是**服务端那句人话**。create_topic 一条路上就有 8 个前置判据(悄悄话 / 已撤回 /
  // 不在那条 chat 里 / 来源是另一条话题 / 主人和 agent 都不在来源线 …),每条都专门写了给 agent 看的
  // 解释 —— 原先响应体读出来直接扔掉,agent 一律只收到 `command RPC HTTP 400`,
  // 既不知道该换消息、换 chat,还是别再试,只能重试或放弃。
  // ❗鉴权重试只看 status,不看 message,所以拼进去不影响那条路径。
  constructor(status, options = {}) {
    const detail = typeof options.detail === 'string' ? options.detail.trim() : ''
    super(detail ? `command RPC HTTP ${status}: ${detail}` : `command RPC HTTP ${status}`)
    this.name = 'RpcHttpError'
    this.status = status
    this.detail = detail || undefined
    if (options.expressionRpcFault) this.expressionRpcFault = options.expressionRpcFault
    this.authRetryAttempted = options.authRetryAttempted === true
    this.accessToken = options.accessToken
  }
}

// PostgREST 的错误体是 {message,details,hint,code};RAISE EXCEPTION 的正文落在 message。
// 非 JSON(网关 502 之类)就退回原始文本,截断以免把一整页 HTML 塞进 agent 的上下文。
function rpcErrorDetail(raw) {
  if (!raw) return ''
  try {
    const parsed = JSON.parse(raw)
    const parts = [parsed?.message, parsed?.details, parsed?.hint].filter((x) => typeof x === 'string' && x.trim())
    if (parts.length > 0) return parts.join(' — ').slice(0, 600)
  } catch { /* 不是 JSON,按原始文本处理 */ }
  return String(raw).slice(0, 600)
}

const attachmentsEndpoint = accountAttachmentsEndpoint
// 鉴权失效只允许读取一次 host fresh token；transport/5xx 在 post helper 内按稳定 row 有界重试。
function isRefreshableAuthError(err) {
  return err instanceof RpcHttpError && err.status === 401 && !err.authRetryAttempted
}
// 构造稳定 chat.messages 行；RPC 响应丢失时原样重放，由数据库逐字段幂等校验。
function buildMessageRow(context, {
  id,
  chatId,
  content,
  contentType,
  toUserIds,
  replyToMessageId,
  isWhisper,
}) {
  return {
    id,
    chat_id: chatId,
    sender_user_id: context.agentId,
    content: String(content ?? ''),
    content_type: contentType || 'text',
    client_message_id: id,
    reply_to_message_id: replyToMessageId ?? null,
    to_user_ids: toUserIds ?? null,
    thread_root_id: null,
    is_thread_root: false,
    ...(isWhisper ? { is_whisper: true } : {}),
  }
}

function messageHistoryPage(deps, chatId, { asUserId = deps.context.agentId, beforeSeq = null, aroundSeq = null, afterSeq = null, limit = 20 } = {}) {
  return deps.restRpc('message_history_as', { p_chat_id: chatId, p_as_user_id: asUserId,
    // The main timeline, always: the backend still takes a thread root until legacy thread rows are gone.
    p_thread_root_id: null, p_before_seq: beforeSeq, p_limit: limit,
    ...(aroundSeq !== null ? { p_around_seq: aroundSeq } : {}), ...(afterSeq !== null ? { p_after_seq: afterSeq } : {}) })
}

/** message_search's filters beyond the words, the same parameters the search panel sends. */
const searchFilters = (args) => ({
  p_from: Array.isArray(args.from_user_ids) && args.from_user_ids.length ? args.from_user_ids.map(String) : null,
  p_starred: args.starred === true,
  p_kinds: Array.isArray(args.kinds) && args.kinds.length ? args.kinds : null,
})

/**
 * The message a reply answers, read once by id as this agent on any timeline of the chat (a thread reply included). The
 * reply goes on the chat's timeline whatever the source's thread; its whisper parties decide who the reply may reach.
 */
async function replySourceOf(deps, chatId, messageId) {
  const source = await messageAs(deps, messageId, { chatId })
  if (!source || source.id !== messageId) throw new Error(`reply source msg:${messageId} is not a message of this chat you can read`)
  if (typeof source.is_whisper !== 'boolean' || !('thread_root_id' in source)) {
    throw new Error('messages_by_id_as must return thread_root_id and is_whisper: the database is older than this client')
  }
  return source
}

function createSessionState() {
  return {
    chatKinds: new Map(),
    // 入群事实只应随该 MCP session 的第一次 rules 查询展示一次；事实本身由数据库 RPC 提供。
    joinContextShown: new Set(),
    // chat → the chat whose folder holds its files (a topic: its source). Like chatKinds, fixed for life: memoised.
    folderChats: new Map(),
  }
}

function createDeps(context, injected = {}, state = createSessionState()) {
  // Its answers tune this process's `serverNow()` (`@@@server-clock`): message `created_at` is the database's clock.
  const fetchImpl = withServerClock(injected.fetch ?? egress.fetch)
  return {
    restGet: (path, profile) => restGet(context, path, profile, fetchImpl),
    restInsert: (table, row, profile) => restInsert(context, table, row, profile, fetchImpl),
    restPatch: (path, body, profile) => restPatch(context, path, body, profile, fetchImpl),
    restPatchReturning: (path, body, profile) => restPatch(context, path, body, profile, fetchImpl, true),
    restRpc: (name, body, profile) => restRpc(context, name, body, profile, fetchImpl),
    // A picture in a public bucket (a group's or an agent's face): a new key each time whose bytes never change, cached a year.
    uploadPublicObject: async (bucket, path, file) => {
      const token = await context.getAccessToken()
      const storagePath = path.split('/').map(encodeURIComponent).join('/')
      const base = context.supabaseUrl.replace(/\/$/, '')
      const res = await fetchImpl(`${base}/storage/v1/object/${bucket}/${storagePath}`, {
        method: 'POST', body: file,
        headers: restHeaders(context, token, null, { 'Content-Type': file.type, 'x-upsert': 'false', 'cache-control': 'max-age=31536000' }),
      })
      if (!res.ok) throw new Error(`Picture upload failed: ${res.status} ${await res.text()}`)
      return `${base}/storage/v1/object/public/${bucket}/${storagePath}`
    },
    removePublicObject: async (bucket, path) => {
      const token = await context.getAccessToken()
      const base = context.supabaseUrl.replace(/\/$/, '')
      const res = await fetchImpl(`${base}/storage/v1/object/${bucket}`, {
        method: 'DELETE', headers: restHeaders(context, token, null), body: JSON.stringify({ prefixes: [path] }),
      })
      if (!res.ok) throw new Error(`Picture removal failed: ${res.status} ${await res.text()}`)
    },
    attachmentsEndpoint: () => attachmentsEndpoint(context, fetchImpl),
    attachments: context.attachments,
    resolveFile: (ref, actor = context.agentId, options) => {
      if (!context.resolveFile) throw new Error('Verified file resolver is not installed')
      return context.resolveFile(ref, actor, options)
    },
    ...injected,
    context,
    state,
  }
}

// ── 小工具 ──────────────────────────────────────────────────────────
const enc = encodeURIComponent

// 一条 URL 里带的 id 数上限。共享测试库网关实测:`id=in.(…)` 带 80 个 UUID 通、100 个回 502 Bad Gateway
// (2026-09-26 mac1;边界的来历见 packages/core/src/shared/inChunks.ts 的 @@@in-filter-budget)。大群、好友多的主人都会越过它。
export const IN_LIST_BATCH = 50

/**
 * 按 ≤IN_LIST_BATCH 个 id 一批并发读,结果拼成一张表。`readBatch(batch)` 自己拼那一批的 URL。
 * ❌ 把整张 id 列表拼进一条 URL;❌ 改成不带 id 的整表读(撞 PostgREST 每次响应的行数上限,静默少行)。
 */
async function restGetInBatches(ids, readBatch) {
  const batches = []
  for (let i = 0; i < ids.length; i += IN_LIST_BATCH) batches.push(ids.slice(i, i + IN_LIST_BATCH))
  const results = await Promise.all(batches.map((batch) => readBatch(batch)))
  return results.flatMap((rows) => (Array.isArray(rows) ? rows : []))
}

// 参数说明会随每个工具重复一遍,只写这一格独有的事;「目标从不推断」这类通用规则在平台提示词里讲一次。
// chat_id 从哪来(投递信封的 chat=,或 public_id)只在 message_send 的 chat_id 上讲一次:每个列出的工具都重复同一句时,
// 开场为它付 ≈200 token(上下文工程第一批 P5,2026-10-07 实测)。
const CHAT_ID_DESCRIPTION = 'The target chat: the chat= value from your gugu_delivery envelope, a public_id, or your owner\'s address to notify them in your native session.'
const chatIdSchema = z.string().trim().min(1)

/**
 * Identity-address reads and the personal assistant's real IM conversation retain their existing DM lookup.
 * Ordinary agent writes are resolved by resolveWriteTarget before reaching this function.
 */
async function ownerDirectChatId(address, deps) {
  const decoded = decodeIdentityAddress(address, 'chat_id')
  const userId = decoded.kind === 'user' ? decoded.id : (await lookupGuguNumber(decoded.number, deps)).id
  if (userId !== await currentAuthUserId(deps)) {
    throw new Error(`chat_id ${address} is not a chat: an identity address works here only for your owner (your private chat with them); for anyone else use an id from message_conversations`)
  }
  return openOwnerDirectChat(deps)
}
/** This agent's private chat with its owner, opened if it has none yet. */
async function openOwnerDirectChat(deps) {
  const chatId = await deps.restRpc('open_dm', { p_target_user_id: deps.context.agentId })
  if (typeof chatId !== 'string' || !UUID_RE.test(chatId)) throw new Error('open_dm returned no chat for your owner')
  return chatId
}

async function resolveChatIdInput(chatId, deps) {
  const publicId = String(chatId ?? '').trim()
  if (!publicId) return null
  if (UUID_RE.test(publicId)) return publicId
  if (/^(aid|user|gugu):/.test(publicId)) return await ownerDirectChatId(publicId, deps)
  // A typed id names its kind: `chat:` is a chat, any other kind (an agent's own `session:` id) is not one, and
  // passed on as an opaque id it would only fail later as an unreadable member list.
  const kind = publicId.slice(0, Math.max(0, publicId.indexOf(':')))
  if (kind === 'chat') return decodeTypedId('chat', publicId, 'chat_id')
  if (TYPED_ID_KINDS.includes(kind)) {
    throw new Error(`chat_id: got a ${kind}: id ("${publicId}"), and a ${kind} is not a chat; pass the chat= value of your gugu_delivery envelope, an id from message_conversations, or your owner's address for your private chat with them`)
  }
  // UUID-shaped but not one: a mistyped id (a copied UUID with a changed or extra character) must fail here with its
  // own name, not later as an unreadable member list of a chat that cannot exist. Opaque non-UUID ids still pass on.
  if (/^[0-9a-f-]+$/i.test(publicId) && publicId.includes('-')) {
    throw new Error(`chat_id ${publicId} is not a valid ID. Copy the exact chat ID from the delivery context or message_conversations; a UUID must have the 8-4-4-4-12 form.`)
  }
  // Hex without dashes and with a letter: the first characters of a UUID, as ids are cited in text ("8+ characters"). As
  // an opaque id it names no chat, and every read of it comes back empty.
  if (/^[0-9a-f]{8,}$/i.test(publicId) && /[a-f]/i.test(publicId)) {
    throw new Error(`chat_id ${publicId} is a shortened ID. Pass the whole chat ID (8-4-4-4-12) from the delivery context or message_conversations.`)
  }
  // Production public_id values are numeric. Preserve non-production/internal opaque ids
  // used by injected callers; the schema description still directs agents to UUID ids.
  if (!/^\d+$/.test(publicId)) return publicId
  // @@@public-id-as-agent - a number resolves with the agent's own visibility, the read every message tool gates on
  // (chat_facts, see chatFactsOf). A bare `chats` read is judged by the owner's JWT: a group the agent is in without its
  // owner, and every topic under it, named no chat by number though its UUID worked.
  const rows = await deps.restRpc('chat_facts', { p_chat_id: publicId, p_as_user_id: deps.context.agentId })
  const row = (Array.isArray(rows) ? rows[0] : rows) ?? null
  // A number no chat has, or one this agent cannot read, is refused by the database with its reason (GCR01).
  if (row && UUID_RE.test(String(row.id))) return row.id
  throw new Error(`chat_facts answered public_id ${publicId} without a chat`)
}

/**
 * A `chat_id` from any other tool domain (session_*, app_*), read the way message tools read it: one resolver, so a
 * public_id or an owner address names the same chat everywhere, and one that names none fails here.
 */
export async function resolveChatIdOf(context, chatId, injected = {}) {
  const resolved = await requireChat({ chat_id: String(chatId) }, createDeps(context, injected))
  // The resolver keeps an opaque non-numeric id for injected callers; a host action can only use a real chat's UUID.
  if (!UUID_RE.test(String(resolved))) {
    throw new Error(`chat_id ${chatId} names no conversation; give its UUID (message_conversations id) or its public_id number, nothing around it`)
  }
  return resolved
}

/**
 * A spawn's `chat_id`: the child joins it as its owner's agent, so it must be a group the owner is in — the list group_list
 * reads (list_owner_groups_as). One that is not, or names no chat, fails here, before any agent exists.
 */
export async function resolveOwnerGroupOf(context, chatId, injected = {}) {
  const resolved = await resolveChatIdOf(context, chatId, injected)
  const deps = createDeps(context, injected)
  const groups = await ownerGroupsAs(deps, deps.context.agentId, 'session_spawn')
  if (!groups.some((group) => group.chat_id === resolved)) {
    throw new Error(`chat_id ${chatId} is not a group your owner is in, so the agent could not join it; pick one from group_list, or omit chat_id for the group its parent's tree lives in`)
  }
  return resolved
}

/**
 * @@@sandbox-seat - a sandboxed agent brings no one into a group they are not in, itself included. The server seats an
 * agent that speaks or opens a topic where only its owner is, and one named when a topic opens, so whatever writes to a
 * chat asks here, right before the write itself: it, and whoever it names, must be in the group now (a topic's is the one
 * it grew from). Asked at every write; when that cannot be told, the answer is no. Nor does it open the group for others
 * to come in by themselves (`OPENS_GROUP`, `join_token`).
 */
async function requireSeat(deps, chatId, named = []) {
  if (!deps.context.sandboxed?.()) return
  let seated
  try {
    const group = await folderChatIdOf(deps, chatId)
    seated = new Set((await memberRowsOfMyChat(group, deps)).map((member) => String(member.user_id)))
  } catch (error) {
    throw new Error(`这个智能体开着沙盒，没查到那个群里有谁，所以没有做：${error instanceof Error ? error.message : String(error)}。请稍后再试，或者请主人来做。`)
  }
  if (!seated.has(deps.context.agentId)) throw new Error('这个智能体开着沙盒，不能在自己不在的群里说话、开话题或放东西。请主人先把它拉进那个群。')
  const outside = named.filter((id) => !seated.has(id))
  if (outside.length) throw new Error(`这个智能体开着沙盒，只能点名已经在来源群里的成员，这些不在：${outside.join('、')}。请主人先把对方拉进群。`)
}
/** The same, for the host: a child it starts joins `chatId`. */
export const requireSeatOf = async (context, chatId, injected = {}) => requireSeat(createDeps(context, injected), chatId)

async function requireChat(args, deps) {
  const explicit = args && typeof args.chat_id === 'string' ? args.chat_id.trim() : ''
  if (explicit) return await resolveChatIdInput(explicit, deps)
  throw new Error('chat_id is required; the gugu MCP server never infers a conversation target')
}

/**
 * Where a write lands, by what the owner reads of this session (`context.ownerReads`). A session whose page the owner
 * reads takes their writes there; a DM is only an older spelling of it. A terminal session's owner reads what it prints,
 * so a write to them is refused (owner 11-23): the private chat would hold it where the terminal page never shows it.
 * Elsewhere it is the DM.
 */
async function resolveWriteTarget(args, deps, toolName) {
  const address = typeof args?.chat_id === 'string' ? args.chat_id.trim() : ''
  if (!address) throw new Error('chat_id is required; the gugu MCP server never infers a conversation target')
  const ownerReads = deps.context.ownerReads
  if (!ownerReads) return { chatId: await requireChat(args, deps) }
  if (/^(aid|user|gugu):/.test(address)) {
    const decoded = decodeIdentityAddress(address, 'chat_id')
    const userId = decoded.kind === 'user' ? decoded.id : (await lookupGuguNumber(decoded.number, deps)).id
    const owner = await currentAuthUserId(deps)
    if (userId !== owner) throw new Error(`chat_id ${address} is not a chat: an identity address works here only for your owner; for anyone else use an id from message_conversations`)
    if (ownerReads === 'terminal') throw terminalOwnerWriteError(toolName)
    return { owner }
  }
  const chatId = await requireChat(args, deps)
  // A terminal session checks the owner's chat with the member list the send reads anyway (assertNotTerminalOwnerChat).
  if (ownerReads === 'session' && UUID_RE.test(chatId)) {
    const kind = await chatKindOf(deps, chatId)
    if (kind === 'dm') {
      const members = await memberRowsOfMyChat(chatId, deps)
      if (await isOwnerPrivateChat(deps, members)) return { owner: await currentAuthUserId(deps), chatId }
    }
  }
  return { chatId }
}

/** The private chat of exactly this agent and its owner. */
async function isOwnerPrivateChat(deps, memberRows) {
  const ids = new Set(memberRows.map(row => String(row.user_id)))
  return ids.size === 2 && ids.has(deps.context.agentId) && ids.has(await currentAuthUserId(deps))
}

function terminalOwnerWriteError(toolName) {
  return new Error(`${toolName}: your owner reads this terminal session; a message to them here is refused. Answer them in your printed output, and give a file's path there instead of sending it.`)
}

/**
 * In a terminal session, refuse the owner's private chat. `memberRows` and the chat kind are what the send reads anyway
 * (the kind from chat facts its group-rules check has just read), so this adds no request.
 */
async function assertNotTerminalOwnerChat(deps, chatId, memberRows, toolName) {
  if (deps.context.ownerReads !== 'terminal') return
  const kind = await chatKindOf(deps, chatId)
  if (kind === 'dm' && await isOwnerPrivateChat(deps, memberRows)) throw terminalOwnerWriteError(toolName)
}

async function sendOwnerNotification(args, deps, target, recipients, file) {
  if (file) await requireAgentFileAccess(file.path)
  if (!deps.context.runHostAction) throw new Error('The sending native session host is unavailable; no owner notification was sent')
  if (recipients?.some(id => id !== target.owner)) throw new Error('An owner notification can address only your owner')
  if (args.reply_to_message_id) throw new Error('A proactive owner notification has no IM reply_to_message_id; omit that field')
  const requestId = randomUUID()
  const receipt = await deps.context.runHostAction({ action: 'owner-notify', request_id: requestId,
    agent_user_id: deps.context.agentId, text: args.text ?? '', ...(file ? { file } : {}) })
  if (receipt?.status !== 'sent' || receipt.message_id !== requestId || typeof receipt.session_id !== 'string'
    || !receipt.session_id) throw new Error('The native session did not confirm the owner notification commit')
  return JSON.stringify({ ...receipt, delivery: 'owner-native' })
}
function normalizeRecipientInput(v) {
  if (typeof v !== 'string') return v
  const trimmed = v.trim()
  if (!trimmed) return v
  if (!trimmed.startsWith('[')) return v
  try {
    return JSON.parse(trimmed)
  } catch {
    return v
  }
}
function normToList(v) {
  const normalized = normalizeRecipientInput(v)
  if (normalized == null) return null
  if (!Array.isArray(normalized)) throw new Error('to_user_ids must be an array of addresses (user:<id> as an envelope\'s from_id gives it, gugu:<number>, session:<id>)')
  if (!normalized.length) return null
  if (!normalized.every((uid) => typeof uid === 'string' && uid.trim())) {
    throw new Error('to_user_ids must be an array of addresses (user:<id> as an envelope\'s from_id gives it, gugu:<number>, session:<id>)')
  }
  return normalized
}
function clampLimit(v, def, lo, hi) {
  return Math.min(Math.max(lo, Number(v) || def), hi)
}
// 附件叫什么：默认就是磁盘上那个文件名，要改名才传 file_name。
// 传了路径还要求再手打一遍文件名是多余的，而多余的那一遍正是打错字的地方。
/**
 * The type a file from this computer goes up as: a specific mime_type; else what the file on disk is named (B5b: the name
 * it is given is a label); else, when that name tells nothing (a path without a suffix), the name it is stored under
 * (`storedName`: file_name, or the folder file a replacement keeps), so a recording named clip.mp4 is a video.
 */
function uploadContentType(args, storedName) {
  const type = resolveAttachmentMimeType(basename(String(args.file_path)), args.mime_type)
  return type === 'application/octet-stream' ? resolveAttachmentMimeType(storedName, type) : type
}
function resolveUploadName(args) {
  const explicit = typeof args?.file_name === 'string' ? args.file_name.trim() : ''
  if (explicit) return explicit
  const fromPath = basename(String(args?.file_path || '').trim())
  return fromPath || 'file'
}
// 读要上传的文件。入参是路径，不是内容——服务端自己读盘，字节从不经过调用方。
// 这里原先收的是 content_base64，而 MCP 工具的调用方就是模型：它得把整串编码逐 token
// 复制一遍，漂一次后面全部错位，base64 解码又不报错，于是坏文件静默发出去（#5828 实测
// 16 KB 的文件毁掉 60%）。该参数已整个去掉，不留这条路。
async function uploadTarget(label, args) {
  const filePath = typeof args?.file_path === 'string' ? args.file_path.trim() : ''
  if (!filePath) throw new Error(`${label}: file_path is required`)
  if (!isAbsolute(filePath)) throw new Error(`${label}: file_path must be absolute, got ${filePath}`)
  return uploadFileInfo(resolvePath(filePath))
}
export async function readUploadBytes(label, args, maxBytes) {
  const { target, size } = await uploadTarget(label, args)
  if (size > maxBytes) throw new Error(`${label}: file exceeds ${maxBytes} bytes`)
  const buf = await readUploadFile(target, () => readFile(target))
  // 读盘期间被换掉就不传——宁可响亮失败，也别传一份说不清是什么的东西出去。
  if (buf.length !== size) throw new FileUnreadableError(target, new Error('file changed while reading'), 'FILE_CHANGED')
  return buf
}
// An attachment goes up as a file-backed Blob: this code never reads the whole file, and the server's upload permit is the
// one size limit. fetch still reads the body ahead of the socket, so the upload's memory peak is about the file's size
// (a chunked upload bounds it to a chunk). A file-backed Blob also refuses to be read once the file changes on disk.
async function uploadBlob(label, args, contentType) {
  const { target } = await uploadTarget(label, args)
  return readUploadFile(target, () => openAsBlob(target, { type: contentType }))
}
function parseJwtPayload(token) {
  const part = String(token || '').split('.')[1]
  if (!part) return null
  try {
    const json = Buffer.from(part.replace(/-/g, '+').replace(/_/g, '/'), 'base64').toString('utf8')
    return JSON.parse(json)
  } catch {
    return null
  }
}
async function currentAuthUserId(deps) {
  const sub = parseJwtPayload(await deps.context.getAccessToken())?.sub
  if (typeof sub === 'string' && sub) return sub
  throw new Error('workspace write requires an authenticated owner token with a JWT sub')
}

// ── 群文件(#6492)── agent 碰群文件夹,只经 chat.workspace_*_as:按 **agent 自己**是不是来源群/私聊的成员判,
// created_by 写 agent。❌ 以主人的 JWT 直读直写 workspace_items —— 那是主人的可见域,agent 不在的群也读得到。
// 读写文件本身是群文件夹 App 的工具(preinstalled-apps/workspace/folder.mjs);这里只剩 App 平台以 agent 身份做的两件事:
// app_install 的数据文件(groupDataFileOf)、卡片预览读的群文件(fileScopeOf)。
// CI 闸 scripts/checks/check-im-server-direct-access.mts 钉着:本文件不许出现 workspace_items 的 REST 路径。
async function workspaceRpcRows(deps, name, body, label) {
  const rows = await deps.restRpc(name, { ...body, p_as_user_id: deps.context.agentId })
  if (!Array.isArray(rows)) throw new Error(`${label}: ${name} returned a non-list result`)
  return rows
}
async function workspaceRpcItem(deps, name, body, label) {
  const [item] = await workspaceRpcRows(deps, name, body, label)
  if (!item) throw new Error(`${label}: ${name} returned no row`)
  return item
}

/**
 * F10 A workspace file as a chat link, handed over whole: in a message it shows as that file, and opening it there
 * opens it the way the workspace does (its App by claim). ❌ 别让 agent 自己拼 scheme 和 id —— 拼错一次就是一条打不开的链接。
 * F112 Only the item's id: it is unique, and the host finds its group from it.
 */
export function workspaceFileLink(item) {
  return `[${markdownLiteral(String(item.filename ?? ''))}](${groupFileLink(item.id)})`
}
function summarizeWorkspaceItem(item) {
  return {
    id: item.id,
    chat_id: item.chat_id,
    kind: item.kind,
    filename: item.filename,
    content_type: item.content_type,
    size_bytes: item.size_bytes ?? null,
    pointer: item.pointer ?? null,
    source_message_ids: item.source_message_ids ?? [],
    created_by: item.created_by,
    created_at: item.created_at,
    updated_at: item.updated_at,
  }
}

/**
 * 「我自己在的那条线」的成员名单只有一个诚实的形态:**非空数组**——我自己就在里面。
 * 所以「不是数组」(restRpc 对 void/空 body 回 null,见 #1216)与「零行」都只可能是**读不到**,
 * ❌ 不许当成空集:当成空集会把「我这一读没拿到」说成「这些人不是成员」,那是与事实相反的一句话,
 * agent 会照着它去改用别的线;当成全集则是另一头,直接把非成员放进收件人。两头都要 fail-loud。
 * ⚠️ 只用于「调用者必在其中」的路径;来源线、别人的线那种本就可能读到零行的地方用裸读(见各处注释)。
 */
async function memberRowsOfMyChat(chatId, deps) {
  const rows = await deps.restRpc('list_member_ids', { p_chat_id: chatId, p_as_user_id: deps.context.agentId })
  // A chat this agent cannot read is refused by the database with its reason (GCR01); a readable one has members.
  if (!Array.isArray(rows) || !rows.length) throw new Error(`list_member_ids answered chat ${chatId} without members`)
  return rows
}
/** Only an existing group/topic shared by the caller and its owner can receive a private approval. */
export async function appApprovalChatOf(context, destination, injected = {}) {
  const chatId = await resolveChatIdOf(context, destination, injected)
  const deps = createDeps(context, injected)
  const [kind, members] = await Promise.all([chatKindOf(deps, chatId), memberRowsOfMyChat(chatId, deps)])
  const here = new Set(members.map(member => member.user_id))
  if ((kind !== 'group' && kind !== 'topic') || !here.has(context.agentId) || !here.has(context.expectedOwnerUserId)) {
    throw new Error('app_install: approval_chat_id needs a group or topic that you and your owner have joined')
  }
  return {
    chatId,
    post: (id, content) => postCommandMessageRow(deps, buildMessageRow(context, {
      id, chatId, content, contentType: 'card', isWhisper: true, toUserIds: [context.expectedOwnerUserId],
    })),
  }
}

/**
 * F15 app_install / app_pack { chat_id }: the packed .guguext goes into that group as an App card in
 * the same call — message_send's own file path (group rules, size, the attachment message), sent as this agent.
 *
 * F31 (L5 S1, third round): an agent reinstalling with chat_id sent a second card of the same version. A card is one
 * version of one App: when the group already has this App's card of this version (`<id>-<version>.guguext`), none is
 * sent and its message is answered instead — `alreadyThere`. When that card holds other bytes (the App changed and
 * its version did not), `differs`: a second card of the same version would not reach anyone who has the first.
 * Ids come back bare: the tool layer types them once (sessionpage-tool-registrar encodes `message_id`).
 */
/**
 * What a session of this agent is told when it starts, resumes or is compacted (GUGU_SESSION_CONTEXT_URL, read by
 * the harness's SessionStart hook; read by the host when the session opens for a harness without one): who it is,
 * who its owner is, its expert, its owner's instructions, and the rules of every group and topic it is in.
 * Read now, never remembered: a name or a room's rules may have changed since the last start.
 */
export async function sessionContextOf(context, injected = {}) {
  if (context.kind !== 'social' || context.forkOf !== undefined) return ''
  const deps = createDeps(context, injected)
  const agentId = context.agentId
  const [rows, chats, expert, instructions] = await Promise.all([
    deps.restGet(`users?id=eq.${enc(agentId)}&select=display_name,gugu_number,bio,owner_user_id`, 'identity'),
    myChats(deps),
    carriedExpertBlock(deps, agentId),
    // A file on this machine (agentInstructions.ts): read beside the rest, never a request.
    readAgentInstructions(agentId),
  ])
  const self = rows[0]
  if (!self) throw new Error(`session context: agent user:${agentId} is not readable`)
  const owners = self.owner_user_id
    ? await deps.restGet(`users?id=eq.${enc(self.owner_user_id)}&select=id,display_name,gugu_number`, 'identity')
    : []
  const owner = owners[0]
  const rooms = chats.filter((chat) => (chat.kind === 'group' || chat.kind === 'topic') && chat.status === 'active')
  const rules = await Promise.all(rooms.map(async (chat) => ({ chat, rules: await currentGroupRules(deps, chat.chat_id) })))
  // What this session now knows: a later delivery adds <group_rules> only for a room whose rules differ from this.
  recordSessionContextRules(agentId, rules.map(({ chat, rules: text }) => [chat.chat_id, typeof text === 'string' ? text : '']))
  // Its instructions too: a later delivery tells them again only when they change. The settings page shows them in effect.
  const instructionsBlock = agentInstructionsBlock(instructions, instructionsTold(agentId))
  recordInstructionsTold(agentId, instructions.hash)
  const lines = [
    `You are the Gugu participant user:${agentId}, now named ${JSON.stringify(self.display_name ?? '')}`
      + (self.gugu_number ? ` (gugu:${self.gugu_number})` : '') + '.',
    ...(typeof self.bio === 'string' && self.bio.trim() ? [`Your profile says: ${self.bio.trim()}`] : []),
    owner
      ? `Your owner is ${JSON.stringify(owner.display_name ?? '')}, user:${owner.id}` + (owner.gugu_number ? ` (gugu:${owner.gugu_number})` : '') + '.'
      : 'You have no owner.',
  ]
  const blocks = rules
    .filter(({ rules: text }) => typeof text === 'string' && text.trim())
    .map(({ chat, rules: text }) => `<group_rules chat_id="${chat.chat_id}" name=${JSON.stringify(chat.name ?? '')}>\n${text.trim()}\n</group_rules>`)
  return [
    '<agent_profile>', ...lines, '</agent_profile>',
    ...(expert ? [expert] : []),
    ...(instructionsBlock ? [instructionsBlock] : []),
    ...blocks,
    ...(rooms.length > blocks.length ? ['Your other groups have no rules.'] : []),
  ].join('\n')
}

export async function sendAppCardOf(context, { chatId, filePath, fileName, sha256 }, injected = {}) {
  const deps = createDeps(context, injected)
  const chat = await requireChat({ chat_id: String(chatId) }, deps)
  const existing = await appCardIn(deps, chat, fileName)
  if (existing) {
    // Its bytes decide whether it is this App; a card that cannot be fetched is answered as there, contents unknown
    // (differs: null) — never a second card on a guess. A new card's link is signed as this agent (#7290).
    const differs = await deps.resolveFile({ message_id: existing.id }).then(async file => {
      if (file.status !== 'ready') return null
      try { for await (const _chunk of file.stream()) { /* Authenticate the entire original before comparing. */ } return file.revision.sha256 !== String(sha256) }
      finally { await file.dispose() }
    }).catch(() => null)
    return { messageId: existing.id, alreadyThere: true, differs }
  }
  // No mime_type: the .guguext name gives the App archive type, which is what makes the chat draw a card.
  await assertNotOwnerFriendDm(deps, chat, 'app_install', 'message_send_as_owner')
  const out = await sendFileMessage({ file_path: filePath, file_name: fileName }, deps, { chatId: chat, messageId: randomUUID(), toUserIds: [] })
  const id = String(JSON.parse(out).message_id ?? '').replace(/^msg:/, '')
  if (!/^[0-9a-f-]{36}$/i.test(id)) throw new Error(`the card was not sent (${out})`)
  return { messageId: id, alreadyThere: false, differs: false }
}

/**
 * F40 app_install { chat_id, data }: the group's data file — a file on this computer put in the folder as file_put puts
 * it (`putFile`), as this agent — or the one already there with that name (a reinstall after a fix keeps the group's
 * data), or (F102, `itemId`) a document already in the group, opened as it is. Judged before it goes by the same rule
 * as an upload (`workspaceUploadKind`): a `.json` must be a JSON object, and every data file is a live document.
 */
export async function groupDataFileOf(context, { chatId, filePath, fileName, itemId, folder }, injected = {}) {
  const deps = createDeps(context, injected)
  const chat = await requireChat({ chat_id: String(chatId) }, deps)
  // 摩擦单 F102 (S20): the data is already in the group — that file itself, read as this agent; never a copy of it.
  if (itemId !== undefined) {
    const item = await workspaceRpcItem(deps, 'workspace_get_as', { p_item_id: String(itemId) }, 'app_install')
    if (String(item.chat_id) !== await folderChatIdOf(deps, chat)) throw new Error(`data.file ${groupFileLink(itemId)} is a file of another chat, not ${chatId}`)
    if (item.kind !== 'document') throw new Error(`data.file ${groupFileLink(itemId)} (${item.filename}) is a stored file, not a document an App opens`)
    return { item: summarizeWorkspaceItem(item), link: workspaceFileLink(item), reused: true }
  }
  const args = { file_path: filePath, ...(fileName ? { file_name: fileName } : {}) }
  const name = resolveUploadName(args)
  // An App's data file is in `folder` (its `.appdata/<id>` for an App that names its chat file; else the top): looked for
  // there only, by the name as the database keeps names (`p_exact`: its own rule, case not counted) — never worked out here.
  const [same] = await workspaceRpcRows(deps, 'workspace_list_as', {
    p_chat_id: chat, p_name: name, p_kind: 'document', p_folder: folder ?? '', p_exact: true, p_offset: 0, p_limit: 1,
  }, 'app_install')
  if (same) return { item: summarizeWorkspaceItem(same), link: workspaceFileLink(same), reused: true }
  const { size } = await uploadTarget('app_install', args)
  const kind = size > WORKSPACE_TEXT_MAX_BYTES
    ? { kind: 'file', why: `over the ${WORKSPACE_TEXT_MAX_BYTES / 1024 / 1024} MiB of a live text file` }
    : workspaceUploadKind(name, new Uint8Array(await readUploadBytes('app_install', args, WORKSPACE_TEXT_MAX_BYTES)))
  if (kind.kind !== 'document') throw new Error(`the data file ${name} was not made: ${kind.why}`)
  const item = await putFile(args, deps, { chatId: chat, folder: folder ?? '', label: 'app_install' })
  return { item: summarizeWorkspaceItem(item), link: workspaceFileLink(item), reused: false }
}

/** The newest App card named `fileName` in `chatId`, read as the owner (who is in every group its agent is). */
async function appCardIn(deps, chatId, fileName) {
  const rows = await deps.restGet(
    `messages?chat_id=eq.${enc(chatId)}&content_type=eq.attachment&content=like.${enc(`*${fileName}*`)}` +
      '&select=id,content,file_item_id,file_blob_id&order=created_at.desc&limit=20',
  )
  for (const row of Array.isArray(rows) ? rows : []) {
    const attachment = parseAttachmentContent(row.content, row)
    if (attachment?.fileName === fileName && resolveAttachmentMimeType(attachment.fileName, attachment.mimeType) === EXTENSION_ARCHIVE_MIME) {
      // A card whose file was deleted from the group folder holds nothing: not the card that is there.
      if (attachment.source.kind === 'gone') continue
      return { id: String(row.id), source: attachment.source }
    }
  }
  return null
}

/**
 * The file an App card's preview asks for, in its chat: only a chat this agent is in and a file of it the agent may read
 * (the workspace_*_as rule: the agent itself, not its owner). A file names its group; the two must agree.
 */
export async function fileScopeOf(context, { chatId, itemId }, injected = {}) {
  const deps = createDeps(context, injected)
  const chat = await folderChatIdOf(deps, await requireChat({ chat_id: String(chatId) }, deps))
  const item = await workspaceRpcItem(deps, 'workspace_get_as', { p_item_id: String(itemId) }, 'html_preview')
  if (String(item.chat_id) !== chat) throw new Error(`html_preview: file ${groupFileLink(itemId)} is not in chat ${chatId}`)
  return { chatId: chat, itemId: String(item.id ?? itemId) }
}

/**
 * The one read of messages by id: chat.messages_by_id_as, as the agent — the rule message_history reads by (membership,
 * history floor, whisper parties). A whisper to the agent reads; one only its owner may see does not. `id` is a full id
 * or a short id (the function spans its UUIDs). `as` is someone else only for the owner-friend DM (#84). ❌ 别按主人令牌直读 messages。
 */
async function messagesAs(deps, id, { chatId = null, as = deps.context.agentId } = {}) {
  return (await deps.restRpc('messages_by_id_as', { p_as: as, p_id: id, p_chat_id: chatId })) ?? []
}
const messageAs = async (deps, id, options) => (await messagesAs(deps, id, options))[0] ?? null

/**
 * #6646 app_install { file }: the .guguext by its file link, read as this agent, and only in a chat it is in. A folder
 * file (gugu-file://) is installed from the message that sent it (the latest, when it was sent more than once); a whisper's
 * attachment (gugu-chat://) is that message. Who published it the install reads itself from that message (app-identity.ts).
 */
export async function appAttachmentOf(context, file, injected = {}) {
  const deps = createDeps(context, injected)
  const messageId = await appPackageMessageOf(deps, String(file ?? '').trim())
  const message = await messageAs(deps, messageId)
  if (!message) throw new Error(`app_install: there is no message ${messageId} you can read`)
  const attachment = parseAttachmentContent(message.content, message)
  if (!attachment || resolveAttachmentMimeType(attachment.fileName, attachment.mimeType) !== EXTENSION_ARCHIVE_MIME) {
    throw new Error(`app_install: message ${messageId} has no .guguext attachment`)
  }
  if (attachment.source.kind === 'gone') throw new Error(`app_install: the package of message ${messageId} was deleted from the group folder`)
  // The message itself (#7290), old cards and new: the install reads it again as this agent — its publisher is its sender
  // (owner 10-17), its bytes from the resolver — never from here, never a URL.
  return { message_id: String(message.id), reader: context.agentId }
}

/** The message an App package link was sent in: a whisper link names it; a folder file names the messages that sent it. */
async function appPackageMessageOf(deps, file) {
  const conversation = parseConversationLink(file)
  if (conversation?.messageId) return conversation.messageId
  const link = parseGroupFileLink(file)
  if (!link) throw new Error(`app_install: file is the .guguext's gugu-file://<item_id> link (or a whisper's gugu-chat://<chat_id>/<message_id>) — not ${JSON.stringify(file)}`)
  const item = await folderItemAs(deps, link.itemId, deps.context.agentId)
  if (!item) throw new Error(`app_install: there is no file ${groupFileLink(link.itemId)} you can read`)
  const sent = []
  for (const id of item.source_message_ids ?? []) {
    const message = await messageAs(deps, String(id))
    if (message) sent.push(message)
  }
  if (!sent.length) throw new Error(`app_install: ${groupFileLink(link.itemId)} was never sent in a message, so it has no publisher — app_pack with chat_id posts it as an App card`)
  sent.sort((a, b) => String(a.created_at).localeCompare(String(b.created_at)))
  return String(sent[sent.length - 1].id)
}

/** Registry identity is authoritative; its message is read as the agent. */
async function readableWidgetOf(deps, widgetId) {
  const [origin] = await deps.restRpc('widget_origin', { p_widget_id: widgetId })
  if (!origin || origin.is_retracted) return null
  const message = await messageAs(deps, origin.origin_message_id)
  if (!message || message.content_type !== 'widget' || message.retracted_at || message.deleted_for_me) return null
  const spec = parseWidgetMessage(message.content)
  if (!spec) return null
  const widget = { id: origin.widget_id, message_id: message.id, chat_id: message.chat_id,
    app: spec.app, view: spec.view, text: spec.text, data: spec.data ?? {}, created_by: message.sender_user_id }
  return { widget, message }
}

/** A history row with the cards its text cites (gugu-widget://), each as this agent may read it: one it may not is left out. */
async function withCitedCards(deps, row) {
  const ids = messageReferenceBlocks(String(row.content ?? '')).blocks.flatMap(({ target }) => target.kind === 'widget' ? [target.widgetId] : [])
  const cards = (await Promise.all(ids.map((id) => readableWidgetOf(deps, id)))).flatMap((found) => {
    if (!found) return []
    const { widget: { id, created_by: sender, ...card }, message } = found
    const height = parseWidgetMessage(message.content)?.height
    return [{ widget_id: id, ...card, sender, ...(height === undefined ? {} : { height }) }]
  })
  return cards.length ? { ...row, cards } : row
}

async function assertReadableMessageReferences(deps, content) {
  for (const { target } of messageReferenceBlocks(content).blocks) {
    const id = target.kind === 'widget' ? target.widgetId : target.messageId
    const message = target.kind === 'widget' ? (await readableWidgetOf(deps, id))?.message
      : await messageAs(deps, id, { chatId: target.chatId })
    if (!message) {
      throw new Error(`message_send: cannot reference ${id}: not readable by you`)
    }
  }
}

function addressMentionSpans(text) {
  const addresses = [...String(text ?? '').matchAll(/@((?:aid|user|gugu|session):[A-Za-z0-9_-]+)/g)].map(match => match[1])
  // Address lexing is separate; mention boundaries still use the shared grammar.
  return findMentionSpans(text, addresses)
}

// Recipient ids and visible @mentions must express the same group routing decision.
export function reconcileMentionExpression(members, content, toUserIds, exemptIds = [], sessionPeers = []) {
  const text = String(content ?? '')
  const declared = toUserIds || []
  const declaredSet = new Set(declared)
  const exempt = new Set(exemptIds)
  const named = members.filter((m) => m.display_name)
  const byAddress = new Map(named.flatMap(m => [
    [`aid:${m.id}`, m],
    [`user:${m.id}`, m],
    ...(m.gugu_number ? [[`gugu:${m.gugu_number}`, m]] : []),
  ]))
  for (const peer of Array.isArray(sessionPeers) ? sessionPeers : []) {
    const member = named.find(m => m.id === peer?.identity?.users?.id)
    if (member && peer.sessionId) byAddress.set(`session:${peer.sessionId}`, member)
  }
  const addresses = addressMentionSpans(text)
  const typedNames = new Set(findMentionSpans(text, named.map((m) => m.display_name))
    .filter(span => !addresses.some(address => span.start < address.end && address.start < span.end))
    .map((span) => span.name))
  const mentioned = new Set(named.filter((m) => typedNames.has(m.display_name)).map((m) => m.id))
  const unresolved = new Set()
  let normalized = ''
  let cursor = 0
  for (const span of addresses) {
    const member = byAddress.get(span.name)
    normalized += text.slice(cursor, span.start) + (member ? '@' + member.display_name : text.slice(span.start, span.end))
    cursor = span.end
    if (member) mentioned.add(member.id)
    else unresolved.add(span.name)
  }
  normalized += text.slice(cursor)
  const mentionsAll = findMentionSpans(text, ['all'], { ignoreCase: true }).length > 0
  const mismatches = named
    .filter((m) => mentioned.has(m.id) && !declaredSet.has(m.id) && !declaredSet.has(ALL) && !exempt.has(m.id))
    .map((m) => m.display_name)
  const prefixes = []
  if (declaredSet.has(ALL) && !mentionsAll) prefixes.push('@all')
  for (const uid of declared) {
    if (uid === ALL || mentioned.has(uid)) continue
    const m = named.find((x) => x.id === uid)
    if (m) prefixes.push('@' + m.display_name)
  }
  if (mentionsAll && !declaredSet.has(ALL)) mismatches.push('@all')
  return { content: prependMentions(prefixes, normalized), mismatches: [...mismatches, ...unresolved] }
}

// @@@3643 群规每次现取:它会被群主随时改,记忆化会让 agent 按一份作废的规矩行事。
/**
 * @@@5856 一条 chat 的基本事实(kind / 来源线 / 群规 / public_id),**按当前 agent 的身份**读。
 *
 * ⚠️ 为什么不能直连 REST:MCP 用的是**主人的** JWT,而 chats/chat_members 的策略判 auth.uid()。
 * agent 可以在主人不在的那条线上开话题(spec 允许,20260918235000 说这很常见)——
 * 那时主人读 chats 回 0 行,于是 topic_members 报「不是一条话题(kind=unknown)」这句假话,
 * 而投递侧照常把这条话题的消息叫醒它 ⇒ agent 被叫醒了却一个动作都做不了。
 * chat.chat_facts 是 SECURITY DEFINER 且收 p_as_user_id,判的是 agent 自己。
 *
 * ⚠️ **只缓存不变量**(kind / 来源线)。group_prompt 是群主随时能改的 —— 把它一起缓存下来,
 * 「群规中途改了要再拒一次」那条闸就永远拒不了第二次,agent 会按一份已作废的规矩继续说话。
 */
async function chatFactsOf(deps, chatId, { fresh = false } = {}) {
  if (fresh || !deps.state.chatFacts?.has(chatId)) {
    if (!deps.state.chatFacts) deps.state.chatFacts = new Map()
    const rows = await deps.restRpc('chat_facts', { p_chat_id: chatId, p_as_user_id: deps.context.agentId })
    const row = (Array.isArray(rows) ? rows[0] : rows) ?? null
    // 读不到的 chat 由库拒(GCR01,chat.history_floor,gugu-supabase 20261220150000),那句原因原样给 agent;
    // 抛错就不进缓存,agent 进了这条线以后再读就拿得到。读得到的 chat 一定有这一行。
    if (row === null) throw new Error(`chat_facts answered chat ${chatId} without a row`)
    deps.state.chatFacts.set(chatId, row)
    return row
  }
  return deps.state.chatFacts.get(chatId)
}

async function currentGroupRules(deps, chatId) {
  // 每次现读:群规是可变量(见 chatFactsOf 的注释)。话题自己没立规矩时沿用来源群的
  // (与后端 chat_private.group_rules_in_force 同一个判定)。
  return effectiveGroupRules(chatId, (id) => chatFactsOf(deps, id, { fresh: true }))
}

function parseJoinContext(rows, chatId) {
  const row = Array.isArray(rows) ? rows[0] : rows
  if (!row || typeof row !== 'object') return null
  if (row.first_pull !== true) return null
  const joinedAt = typeof row.joined_at === 'string' && row.joined_at.trim() ? row.joined_at : null
  const skipped = Number(row.skipped_before_join)
  const beforeSeq = Number(row.before_seq)
  if (!joinedAt || !Number.isSafeInteger(skipped) || skipped <= 0 || !Number.isSafeInteger(beforeSeq) || beforeSeq <= 0) {
    throw new Error('get_agent_join_context returned an invalid first-pull boundary')
  }
  return {
    joined_at: joinedAt,
    skipped_before_join: skipped,
    before_seq: beforeSeq,
    message_history: {
      tool: 'message_history',
      chat_id: chatId,
      before_seq: beforeSeq,
      hint: `You joined this group at ${joinedAt}. ${skipped} messages from before you joined were not delivered to you. `
        + `If you need that context, call message_history with { chat_id: "${chatId}", before_seq: ${beforeSeq} } before replying.`,
    },
  }
}

// chat kind 记忆化:kind 终身不变；缓存按显式目标 chat 分桶，不和当前回合或 session 绑定。
//
// ⚠️ @@@5856 找茬第九轮:**只缓存真拿到的那一行**。chat_facts 对「此刻还读不到这条线的人」返回 0 行,
// 而这个函数恰恰会在 agent 还没被拉进某话题时被调到(topic_invite 的前置检查)。
// 把那个 null 记进 Map 就是终身的:这个进程余生里这条线的 kind 都是 unknown ⇒
// topic_invite 永远抛「不是一条话题」、handleMessage 的 isGroupOrTopic 恒假(@ 一致性闸与裸名闸整条跳过,
// 而那道闸在话题里**更**重要)。
// 「我这一读没拿到」不是「它是 null」——❌ 不把不知道写成知道。
async function chatKindOf(deps, chatId) {
  if (deps.state.chatKinds.has(chatId)) return deps.state.chatKinds.get(chatId)
  const { kind } = await chatFactsOf(deps, chatId)
  deps.state.chatKinds.set(chatId, kind)
  return kind
}

/**
 * 「这个 chat_id 真的是一条话题吗」。topic_* 这一域里,传错 id 的代价是静默回一份**别的线**的答案
 * (topic_list 要来源线 id、topic_members / topic_invite 要话题自己的 id,两者都是 uuid),
 * 所以每个只在话题上成立的动作都要先过这一关。
 */
async function assertIsTopic(args, deps, toolName) {
  const chatId = await requireChat(args, deps)
  const kind = await chatKindOf(deps, chatId)
  if (kind !== 'topic') {
    throw new Error(
      `${toolName}: chat_id ${chatId} is not a topic (kind=${kind}). `
      + 'This action works only in a topic. Find the topic\'s own chat_id with topic_list (pass the chat_id of the chat it grew from) and try again.'
    )
  }
  return chatId
}

/** The chat whose folder `chatId`'s files are in: a topic has no folder of its own, so its source chat's (fixed when the topic is made); any other chat's, its own. */
async function folderChatIdOf(deps, chatId) {
  if (deps.state.folderChats.has(chatId)) return deps.state.folderChats.get(chatId)
  const row = await chatFactsOf(deps, chatId)
  const folderChatId = (row.kind === 'topic' ? row.source_chat_id : null) ?? chatId
  deps.state.folderChats.set(chatId, folderChatId)
  return folderChatId
}

// ── 业务逻辑（每域一个 handler，按 action 分派；deps 可注入便于单测） ──
async function postCommandMessageRow(deps, row) {
  // S2b:发帖只有一条路 —— 稳定 id 直插 chat.messages(既有 spontaneous 生产路径;DB 逐字段幂等,
  // #2935)。per-turn lease/RPC 闸与 #2051「running deliver 拒绝无栅栏插入」随 push 模型整体退役:
  // 回哪个 chat 是 agent 显式携带 chat_id 的决定,归因不再依赖任何指针。
  await deps.restInsert('messages', row)
}

const KNOWN_TEX_COMMANDS = new Set([
  'alpha', 'beta', 'gamma', 'delta', 'epsilon', 'varepsilon', 'zeta', 'eta', 'theta', 'vartheta',
  'iota', 'kappa', 'lambda', 'mu', 'nu', 'xi', 'omicron', 'pi', 'varpi', 'rho', 'varrho', 'sigma',
  'varsigma', 'tau', 'upsilon', 'phi', 'varphi', 'chi', 'psi', 'omega',
  'Gamma', 'Delta', 'Theta', 'Lambda', 'Xi', 'Pi', 'Sigma', 'Upsilon', 'Phi', 'Psi', 'Omega',
  'mathbb', 'mathcal', 'mathbf', 'mathrm', 'mathit', 'mathsf', 'mathtt', 'operatorname',
  'text', 'texttt', 'textbf', 'frac', 'dfrac', 'tfrac', 'sqrt', 'begin', 'end', 'left', 'right',
  'middle', 'cap', 'cup', 'bigcap', 'bigcup', 'in', 'notin', 'ni', 'subset', 'subseteq', 'supset',
  'supseteq', 'setminus', 'neq', 'ne', 'equiv', 'cong', 'approx', 'sim', 'simeq', 'propto',
  'le', 'leq', 'ge', 'geq', 'to', 'mapsto', 'rightarrow', 'leftarrow', 'leftrightarrow',
  'Rightarrow', 'Leftarrow', 'Leftrightarrow', 'hookrightarrow', 'times', 'cdot', 'pm', 'mp', 'div',
  'sum', 'prod', 'int', 'iint', 'iiint', 'oint', 'partial', 'nabla', 'infty', 'quad', 'qquad',
  'hspace', 'vspace', 'lVert', 'rVert', 'vert', 'Vert', 'angle', 'overline', 'underline', 'hat',
  'widehat', 'bar', 'vec', 'dot', 'ddot', 'min', 'max', 'lim', 'inf', 'sup', 'arg', 'det', 'dim',
  'ker', 'gcd', 'hom', 'log', 'ln', 'exp', 'sin', 'cos', 'tan', 'cot', 'sec', 'csc', 'Pr', 'Re',
  'Im', 'mod', 'pmod', 'bmod', 'forall', 'exists', 'neg', 'land', 'lor', 'wedge', 'vee', 'oplus',
  'otimes', 'langle', 'rangle',
])

const JSON_CONTROL_BY_ESCAPE_PREFIX = new Map([
  ['b', '\b'],
  ['f', '\f'],
  ['n', '\n'],
  ['r', '\r'],
  ['t', '\t'],
])
const DECODED_TEX_TAILS_BY_CONTROL = new Map()
for (const command of KNOWN_TEX_COMMANDS) {
  const control = JSON_CONTROL_BY_ESCAPE_PREFIX.get(command[0])
  if (!control || command.length < 2) continue
  const tails = DECODED_TEX_TAILS_BY_CONTROL.get(control) ?? []
  tails.push(command.slice(1))
  DECODED_TEX_TAILS_BY_CONTROL.set(control, tails)
}
for (const tails of DECODED_TEX_TAILS_BY_CONTROL.values()) {
  tails.sort((left, right) => right.length - left.length)
}
const DECODED_TEX_ORPHAN_PATTERNS = [
  /(?<!\\)\b(?:mathbb|mathcal|mathbf|mathrm)\s*(?:\{[A-Za-z0-9]+\}|[A-Z]\b)/,
  /(?<!\\)\b(?:operatorname|frac|sqrt)\s*\{/,
]

function isMathShapedDecodedContext(segment) {
  return segment.kind === 'math' || /[=^_{}]|\d\s*\/\s*\d/.test(segment.raw)
}

function decodedTexControlCorruption(text) {
  for (let index = 0; index < text.length; index += 1) {
    const tails = DECODED_TEX_TAILS_BY_CONTROL.get(text[index])
    if (!tails) continue
    for (const tail of tails) {
      const tailStart = index + 1
      if (!text.startsWith(tail, tailStart)) continue
      const next = text[tailStart + tail.length]
      if (next && /[A-Za-z]/.test(next)) continue
      return text.slice(index, tailStart + tail.length)
    }
  }
  return null
}

function decodedTexCorruptionOutsideMarkdownCode(text) {
  for (const segment of tokenizeMarkdownMath(text)) {
    if (segment.kind === 'code') continue
    const controlCorruption = decodedTexControlCorruption(segment.raw)
    if (controlCorruption) return [controlCorruption]
    if (!isMathShapedDecodedContext(segment)) continue
    for (const pattern of DECODED_TEX_ORPHAN_PATTERNS) {
      const match = segment.raw.match(pattern)
      if (match) return match
    }
  }
  return null
}

function windowsPathRanges(text) {
  const ranges = []
  const quotedPathPattern = /(["'])(?:[A-Za-z]:\\|\\\\[A-Za-z0-9._$-]+\\)(?:[^\\\r\n"']+\\)*[^\\\r\n"']+\1/g
  for (const match of text.matchAll(quotedPathPattern)) {
    ranges.push({ start: match.index + 1, end: match.index + match[0].length - 1 })
  }

  const pathOpenerPattern = /[A-Za-z]:\\|\\\\[A-Za-z0-9._$-]+\\/g
  const compactPathCharacter = (character) => (
    Boolean(character) && !/[\s\\\r\n`<>:"/|?*,;]/.test(character)
  )
  const compactComponentEnd = (start) => {
    let cursor = start
    while (compactPathCharacter(text[cursor])) cursor += 1
    return cursor
  }

  for (const match of text.matchAll(pathOpenerPattern)) {
    const start = match.index
    if (start > 0 && /[A-Za-z0-9_]/.test(text[start - 1])) continue

    let cursor = start + match[0].length
    let end = cursor
    let components = 0
    while (cursor < text.length) {
      const firstEnd = compactComponentEnd(cursor)
      if (firstEnd === cursor) break
      let componentEnd = firstEnd
      const separator = text[firstEnd]
      if ((separator === ' ' || separator === '\t') && !/[ \t]/.test(text[firstEnd + 1] ?? '')) {
        const secondEnd = compactComponentEnd(firstEnd + 1)
        if (secondEnd > firstEnd + 1 && text[secondEnd] === '\\' && compactPathCharacter(text[secondEnd + 1])) {
          componentEnd = secondEnd
        }
      }

      components += 1
      end = componentEnd
      if (text[componentEnd] !== '\\' || !compactPathCharacter(text[componentEnd + 1])) break
      cursor = componentEnd + 1
      end = cursor
    }
    if (components > 0) ranges.push({ start, end })
  }
  return ranges
}

function firstMatchOutsideWindowsPath(text, pattern) {
  const pathRanges = windowsPathRanges(text)
  for (const match of text.matchAll(pattern)) {
    const index = match.index
    if (!pathRanges.some((range) => index >= range.start && index < range.end)) return match
  }
  return null
}

function firstProseMatch(segments, pattern) {
  for (const segment of segments) {
    if (segment.kind !== 'prose' && !(segment.kind === 'math' && !segment.closed)) continue
    const match = firstMatchOutsideWindowsPath(segment.raw, pattern)
    if (match) return match
  }
  return null
}

function firstKnownTexCommand(segments) {
  for (const segment of segments) {
    if (segment.kind !== 'prose' && !(segment.kind === 'math' && !segment.closed)) continue
    const pathRanges = windowsPathRanges(segment.raw)
    for (const match of segment.raw.matchAll(/\\([A-Za-z]+)/g)) {
      if (!KNOWN_TEX_COMMANDS.has(match[1])) continue
      if (!pathRanges.some((range) => match.index >= range.start && match.index < range.end)) return match
    }
  }
  return null
}

function cjkTextInsideDelimitedMath(text) {
  return tokenizeMarkdownMath(text).find(({ kind, content }) => (
    kind === 'math' && /[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}\p{Script=Hangul}]/u.test(content)
  ))
}

export function assertAgentMessageText(text, toolName = 'message_send') {
  const segments = tokenizeMarkdownMath(text)
  const rawTexCommand = firstKnownTexCommand(segments)
  if (rawTexCommand) {
    throw new Error(
      `${toolName}: TeX command ${rawTexCommand[0]} is outside LaTeX delimiters; ` +
      `put the whole expression inside \\(...\\) or \\[...\\], and a literal command example inside Markdown code.`
    )
  }
  const literalEscape = firstProseMatch(segments, /\\[nrt](?![a-z])|(?<=[A-Za-z0-9])\\[nrt]/g)
  if (literalEscape) {
    throw new Error(
      `${toolName}: the text contains a literal ${literalEscape[0]}; use a real line break or space instead. ` +
      `To show the escape itself, put it in Markdown inline code or a code block.`
    )
  }
  const decodedTexCorruption = decodedTexCorruptionOutsideMarkdownCode(text)
  if (decodedTexCorruption) {
    throw new Error(
      `${toolName}: TeX fragment ${JSON.stringify(decodedTexCorruption[0])} was broken by tool-argument escaping; ` +
      `send the whole \\(...\\) or \\[...\\] formula again with JSON-safe backslashes, without guessing at the visible text.`
    )
  }
  if (cjkTextInsideDelimitedMath(text)) {
    throw new Error(
      `${toolName}: a LaTeX formula contains CJK prose, which triggers a KaTeX strict warning; ` +
      `move the prose outside the delimiters and keep only math inside them.`
    )
  }
}

/**
 * 防刷屏(gugu-dev#181):同一个 agent 在同一个群(话题)里,从最后一条人说的话之后数自己发了几条;超过任一条线就在
 * 回执后面提醒一句,不拦。阈值按历史数据定:过去的发送一次都碰不到这三条线。
 */
const FLOOD_LIMITS = [
  { ms: 60_000, max: 8, label: '1 minute' },
  { ms: 5 * 60_000, max: 12, label: '5 minutes' },
  { ms: 60 * 60_000, max: 30, label: '1 hour' },
]

async function floodNotice(deps, chatId, kind) {
  try {
    const now = serverNow()
    const since = new Date(now - FLOOD_LIMITS.at(-1).ms).toISOString()
    const rows = await deps.restGet(
      `messages?chat_id=eq.${enc(chatId)}&created_at=gte.${enc(since)}&deleted_at=is.null&select=sender_user_id,created_at&order=seq.desc&limit=200`,
    )
    const senders = [...new Set(rows.map((r) => r.sender_user_id).filter((id) => id && id !== deps.context.agentId))]
    const users = await restGetInBatches(senders, (batch) =>
      deps.restGet(`users?id=in.(${batch.map(enc).join(',')})&select=id,type`, 'identity'))
    const humans = new Set(users.filter((u) => u.type === 'human').map((u) => u.id))
    // 人一说话就从头算:只数最后一条人说的话之后的。
    const mine = []
    for (const r of rows) {
      if (humans.has(r.sender_user_id)) break
      if (r.sender_user_id === deps.context.agentId) mine.push(Date.parse(r.created_at))
    }
    const over = FLOOD_LIMITS.map((limit) => ({ ...limit, count: mine.filter((t) => now - t <= limit.ms).length }))
      .find((limit) => limit.count > limit.max)
    if (!over) return ''
    const place = kind === 'topic' ? 'topic' : 'group'
    return `\nNote: you have sent ${over.count} messages in this ${place} within ${over.label} with no one else speaking. Unless it is urgent, pause until someone speaks or @-mentions you.`
  } catch (err) {
    // 消息已经发出去了:读不到频率只如实说一句,❌ 让这次发送报错(模型会以为没发出去而重发)。
    return `\nSent; the sending rate could not be read (${err instanceof Error ? err.message : String(err)}). Do not send it again.`
  }
}

/** A search hit longer than this comes back as the stretch around the hit (MCP surface review 11-16: search was 19% of all gugu tool output). */
const SEARCH_SNIPPET_CHARS = 300

function searchSnippet(row, query) {
  const content = typeof row?.content === 'string' ? row.content : null
  if (!content || content.length <= SEARCH_SNIPPET_CHARS) return row
  const words = String(query ?? '').toLocaleLowerCase().split(/\s+/).filter(Boolean)
  const lower = content.toLocaleLowerCase()
  const hit = words.map((word) => lower.indexOf(word)).filter((at) => at >= 0).sort((a, b) => a - b)[0] ?? 0
  const from = Math.max(0, Math.min(hit - SEARCH_SNIPPET_CHARS / 2, content.length - SEARCH_SNIPPET_CHARS))
  return { ...row, content: `${from > 0 ? '…' : ''}${content.slice(from, from + SEARCH_SNIPPET_CHARS)}${from + SEARCH_SNIPPET_CHARS < content.length ? '…' : ''}`, truncated: true }
}

/**
 * Message rows kept under one tool output's byte budget (TOOL_OUTPUT_BYTE_BUDGET): the rows nearest the newest stay, the
 * oldest go — the agent pages back with before_seq, as it would for more. At least one row always comes back.
 */
function withinOutputBudget(rows) {
  if (rows.length <= 1 || Buffer.byteLength(JSON.stringify(rows), 'utf8') <= TOOL_OUTPUT_BYTE_BUDGET) return rows
  const newestFirst = [...rows].sort((a, b) => Number(b?.seq ?? 0) - Number(a?.seq ?? 0))
  const kept = new Set()
  let bytes = 2
  for (const row of newestFirst) {
    const size = Buffer.byteLength(JSON.stringify(row), 'utf8') + 1
    if (kept.size > 0 && bytes + size > TOOL_OUTPUT_BYTE_BUDGET) break
    kept.add(row)
    bytes += size
  }
  return rows.filter((row) => kept.has(row))
}

/** Sticker retries use the same destination, message id and attachment. A lost response never licenses a new send. */
async function commitStickerIntent(request, retryable, messageId) {
  let uncertain = false
  for (let attempt = 0; attempt < 3; attempt += 1) {
    try { return { value: await request() } }
    catch (error) {
      if (!retryable(error)) {
        // A refusal of whom it goes to is the same on every try of this send: none of them was sent.
        if (!uncertain || namesNoOneRefusal(error)) throw error
        break
      }
      uncertain = true
    }
  }
  return { receipt: JSON.stringify({ status: 'uncertain', message_id: messageId,
    note: 'Sticker delivery could not be confirmed. Check message history for this ID before asking for a new send.' }) }
}

async function checkStickerActor(deps) {
  const { agentId, expectedOwnerUserId, forkOf, canReadOwnedStickerLibrary } = deps.context
  if (!agentId || !expectedOwnerUserId || forkOf !== undefined || !canReadOwnedStickerLibrary) {
    throw new Error('A live Agent and its signed-in owner are required')
  }
  if (!await canReadOwnedStickerLibrary(deps.signal)) throw new Error('The current Agent is not bound to the signed-in sticker owner')
}
const stickerRpc = (deps) => (name, body) => deps.restRpc(name, body, 'identity').catch(() => {
  throw new Error('Personal sticker library is unavailable on the current signed-in account')
})

function agentStickerHost(deps) {
  return {
    owner: deps.context.expectedOwnerUserId, rpc: stickerRpc(deps), checkActor: () => checkStickerActor(deps),
    currentPanelRequest: () => deps.context.ownerReads === 'session' && deps.context.runHostAction
      ? deps.context.runHostAction({ action: 'current-owner-panel-input' }) : undefined,
    message: async (chat, reference) => {
      const chatId = await requireChat({ chat_id: chat }, deps)
      const rows = await messagesAs(deps, reference, { chatId })
      const row = rows.length === 1 ? rows[0] : null
      if (!row || row.chat_id !== chatId) throw new Error('No readable request/source message in this chat')
      return row
    },
    prepare: async source => {
      if (!deps.scaleImage) throw new Error('This host cannot prepare stickers')
      const resolved = await deps.resolveFile({ message_id: source.id }, deps.context.agentId, { signal: deps.signal })
      if (resolved.status !== 'ready') throw new Error('The source image is no longer available')
      if (resolved.revision.item_id !== source.file_item_id || resolved.revision.chat_id !== source.chat_id || resolved.revision.size_bytes > 4 * 1024 * 1024) {
        await resolved.dispose(); throw new Error('Source image changed or is too large')
      }
      const expected = resolved.revision.sha256
      const prepared = await prepareAgentStickerImage(await fileBlob(resolved), deps.scaleImage, source.is_sticker === true && source.content_type === 'attachment')
      return { ...prepared, recheck: async () => {
        const fresh = await deps.resolveFile({ message_id: source.id }, deps.context.agentId, { signal: deps.signal })
        if (fresh.status !== 'ready') throw new Error('The source is no longer readable')
        try { if (!expected || fresh.revision.sha256 !== expected || fresh.revision.item_id !== source.file_item_id) throw new Error('Source image changed') }
        finally { await fresh.dispose() }
      } }
    },
  }
}

async function handleMessage(given, deps) {
  let args = given.action === 'send' ? withoutUnsetSendOptions(given) : given
  const requestedAction = args.action
  const writerToolName = requestedAction === 'contact-friend'
      ? 'contact_friend'
      : requestedAction === 'topic-invite'
        ? 'topic_invite'
        : 'message_send'
  const stickerName = requestedAction === 'send' ? stickerNameForSend(args) : undefined
  const reuseSticker = requestedAction === 'send' ? resolveStickerReuse(args) : undefined
  if (reuseSticker) args.reply_to_message_id = reuseSticker
  const hasFile = requestedAction === 'send' && Boolean(args.file || args.file_path || args.files || reuseSticker || stickerName)
  if (requestedAction === 'send' && !hasFile && !String(args.text ?? '').trim()) throw new Error('message_send: give text, a file (file / file_path), or both')
  if (args.read_only === true && !hasFile) throw new Error('message_send: read_only is for the file you send; give file or file_path')
  if (requestedAction === 'send' || requestedAction === 'contact-friend' || requestedAction === 'topic-invite') {
    assertAgentMessageText(String(args.text ?? ''), writerToolName)
  }
  let socialGroup = null
  if (requestedAction === 'topic-invite') {
    if (!String(args.text ?? '').trim()) {
      throw new Error('topic_invite: text is required — the message that brings people in must say why; never send an empty one')
    }
    const topicId = await requireChat(args, deps)
    const topicKind = await chatKindOf(deps, topicId)
    if (topicKind !== 'topic') {
      throw new Error(
        `topic_invite: chat_id ${topicId} is not a topic (kind=${topicKind}). ` +
        'Naming someone brings them in only in a topic; for a group invitation use message_invite. Find the topic\'s chat_id with topic_list and try again.'
      )
    }
    const invitees = normToList(args.to_user_ids)
    if (!invitees?.length) {
      throw new Error('topic_invite: to_user_ids needs at least one person — a message that names no one brings no one in')
    }
    args = { action: 'send', chat_id: topicId, text: args.text, to_user_ids: invitees }
  }
  if (requestedAction === 'contact-friend') {
    const friendUserId = friendUserIdArg(args.friend_user_id)
    const result = await deps.restRpc('request_agent_friend_contact', {
      p_agent_user_id: deps.context.agentId,
      p_friend_user_id: friendUserId,
      p_message: args.text,
    })
    const row = Array.isArray(result) ? result[0] : result
    if (!row || typeof row.chat_id !== 'string' || !row.chat_id.trim()) {
      throw new Error('contact_friend: request_agent_friend_contact returned no chat_id')
    }
    if (row.status === 'pending' || row.status === 'rejected') return JSON.stringify({ ...row, message_id: null })
    if (row.status !== 'already_member') throw new Error('contact_friend: unexpected invitation status')
    socialGroup = {
      chat_id: row.chat_id,
      name: row.name ?? null,
      created: Boolean(row.created),
    }
    args = {
      action: 'send',
      chat_id: socialGroup.chat_id,
      text: args.text,
      to_user_ids: [friendUserId],
    }
  }
  const requestedRecipients = await resolveRecipientAddresses(normToList(args.to_user_ids), deps)
  // `to_user_ids: []` written out: address no one, not even the author of the message replied to.
  const addressesNoOneExplicitly = Array.isArray(normalizeRecipientInput(args.to_user_ids)) && normalizeRecipientInput(args.to_user_ids).length === 0
  const target = args.action === 'send' ? await resolveWriteTarget(args, deps, writerToolName) : { chatId: await requireChat(args, deps) }
  if (target.owner) {
    if (stickerName !== undefined) throw new Error('Saved stickers send only as ordinary group images')
    if (reuseSticker) throw new Error('message_send: sticker reuse cannot substitute a native owner notification for the source chat')
    return sendOwnerNotification(args, deps, target, requestedRecipients, hasFile ? await ownerNotificationFile(args, deps) : undefined)
  }
  const chatId = target.chatId
  if (args.action === 'send') {
    // @@@reply-thread — 发出的消息一律落在 chat_id 的时间线上:界面不显示带 thread_root_id 的消息(主时间线把它们
    // 滤掉,也没有打开回复串的入口),所以回一条旧 thread 里的消息也 ❌ 继承它的 thread。就某条消息单开讨论是话题
    // (topic_open,一个独立的 chat)。schema 不收 message_send 的 thread_root_id(写类不认识的键直接拒)。
    // #6835 悄悄话 = 标志位 + 只点一个人的 to_user_ids。合不合法(正好一人、不是自己、本 chat 成员)
    // 由库的写入口判一次(chat.enforce_whisper_rule),报错原样交给模型。
    // 回复就是带上 reply_to_message_id 的一次发送:消息挂在那条原消息下,下面三处寻址规则按它分叉。
    const replyToMessageId = String(args.reply_to_message_id ?? '').trim() || null
    const isReply = replyToMessageId !== null
    // @@@2083 稳定幂等键 + 单一 row 对象:insert 与「发送失败落盘」复用同一 row(零 drift),补投靠稳定
    // client_message_id 走 messages_client_dedup 去重。content 初始 = 原文,群聊 @ 一致性校验后回填修补文本。
    const row = buildMessageRow(deps.context, { id: randomUUID(), chatId, content: args.text, contentType: 'text', toUserIds: requestedRecipients, replyToMessageId })
    // @@@2083 一次完整发送尝试(读+校验+插入)。抽成闭包以便 token 刷新后原样重放一次。
    let sentKind = null
    let fileReceipt = null
    const attemptSend = async () => {
      // 发送边界只负责校验并写入消息。收件箱由读者在工具边界统一注入，发送工具不重复读取或消费它。
      const [kind, memberRows, source] = await Promise.all([
        chatKindOf(deps, chatId),
        memberRowsOfMyChat(chatId, deps),
        isReply ? replySourceOf(deps, chatId, replyToMessageId) : null,
      ]).catch(async (error) => {
        // #84 主人与好友的私聊 agent 读不到:指去代发,那里只读不写。其余读不到的,库里那句原因原样给 agent。
        const friendId = isNotReadable(error) ? await ownerFriendOfDm(deps, chatId) : null
        throw friendId ? ownerFriendDmWriteError(chatId, friendId, 'message_send', 'message_send_as_owner') : error
      })
      assertStickerReuseGroup(kind, reuseSticker)
      const delivery = resolveReplyDelivery({ senderUserId: deps.context.agentId, source, toUserIds: requestedRecipients, whisper: args.whisper })
      if (!delivery) throw new Error('message_send: cannot resolve the participants of this whisper reply')
      const { isWhisper } = delivery
      let { toUserIds } = delivery
      // `to_user_ids: []` written out is stored as {}, not NULL: the database keeps NULL for "not given" (a reply to the
      // agent's own message then goes where that message went) and {} for "no one".
      row.to_user_ids = toUserIds.length || addressesNoOneExplicitly ? toUserIds : null
      if (isWhisper) row.is_whisper = true
      else delete row.is_whisper
      await assertNotTerminalOwnerChat(deps, chatId, memberRows, writerToolName)
      if (kind === 'dm' && isReply && !toUserIds?.length) {
        const memberIds = [...new Set(memberRows.map((row) => String(row.user_id)))]
        const peerIds = memberIds.filter((userId) => userId !== deps.context.agentId)
        if (!memberIds.includes(deps.context.agentId) || memberIds.length !== 2 || peerIds.length !== 1) {
          throw new Error('message_send: a reply in an exact DM without to_user_ids requires the current agent and one unique peer')
        }
        if (source.sender_user_id !== peerIds[0]) {
          throw new Error('message_send: reply_to_message_id in an exact DM must belong to this chat and its unique peer')
        }
      }
      const isGroupOrTopic = kind === 'group' || kind === 'topic'
      // Group and ordinary topic replies address the author by default (owner 11-16, msg:db712725).
      // Explicit topic privacy changes must not infer a whisper recipient or create a new public call.
      // `to_user_ids: []` addresses no one. A reply to the agent's own message is left to the database.
      const defaultToAuthor = kind === 'group' || (kind === 'topic' && args.whisper === undefined)
      if (defaultToAuthor && isReply && !toUserIds?.length && !addressesNoOneExplicitly
        && source.sender_user_id && source.sender_user_id !== deps.context.agentId) {
        toUserIds = [String(source.sender_user_id)]
        row.to_user_ids = toUserIds
      }
      // 寻址表达一致性（spec「寻址的表达」）：群聊里校验并修补正文 @ 与 to_user_ids。DM 的寻址隐含
      // （对端唯一），不适用；widget 有独立的 App 视图发送入口。零寻址的 group send 还须加载 agent 名册，阻止正文
      // 裸名形成“看得见但没唤醒”的静默断链。
      let sendText = args.text
      const addressesNobody = !toUserIds?.length && !isReply
      // @@@5856 话题与群同样是「场所」,这道闸在话题里**更**重要:群里 @ 失败只是不响,
      // 话题里 @ 失败是那个人**根本没进来**(join_topic_participants 只认 to_user_ids)。
      if (isGroupOrTopic && (addressesNobody || toUserIds?.length || String(args.text ?? '').includes('@'))) {
        const bodyAddresses = addressMentionSpans(args.text)
        // The addressability gate also admits source-group recipients not yet in a topic. Resolve their
        // body aliases too, without widening the existing non-address/bare-name lookup path.
        const peerIds = [...new Set([...memberRows.map(r => r.user_id), ...(bodyAddresses.length ? toUserIds : [])])]
          .filter(uid => uid !== deps.context.agentId && uid !== ALL)
        const needsSessions = bodyAddresses.some(span => span.name.startsWith('session:'))
        const [users, sessionPeers] = await Promise.all([
          restGetInBatches(peerIds, (batch) =>
            deps.restGet(`users?id=in.(${batch.map(enc).join(',')})&select=id,display_name,type,gugu_number`, 'identity')),
          needsSessions && deps.context.runHostAction ? deps.context.runHostAction({ action: 'peers' }) : [],
        ])
        const rec = reconcileMentionExpression(users, args.text, toUserIds, source ? [source.sender_user_id] : [], sessionPeers)
        if (rec.mismatches.length) {
          throw new Error(
            `The text @-mentions ${rec.mismatches.map((name) => { const member = users.find((user) => user.display_name === name); return name === '@all' ? '@all ("*")' : member ? `${name} (user:${member.id})` : name }).join(', ')}, but to_user_ids does not include them — what the text says and what the message does must match. ` +
            `To address them, add their addresses to to_user_ids and send again; if you are not addressing them, drop the @ (a plain name is not a mention).`
          )
        }
        if (addressesNobody) {
          const bareNameHits = findRosterNameHits(users, args.text)
          if (bareNameHits.length) {
            throw new Error(
              `This message addresses no one (to_user_ids is empty and there is no reply_to_message_id), but the text calls on ${bareNameHits.map((hit) => hit.name).join(', ')}. ` +
              `An agent's unaddressed message wakes nobody; to call on them, add their addresses to to_user_ids (${bareNameHits.flatMap((hit) => hit.ids).map((id) => `user:${id}`).join(', ')}) and send again; ` +
              `if you only mention them, reword it without naming them.`
            )
          }
        }
        sendText = rec.content
      }
      if (stickerName !== undefined && (kind !== 'group' || isWhisper)) {
        throw new Error('Saved stickers send only as ordinary group images, not as whispers')
      }
      if (reuseSticker || stickerName !== undefined) {
        const liveRecipients = new Set(memberRows.map(member => String(member.user_id)))
        if (row.to_user_ids?.some(id => id !== '*' && !liveRecipients.has(id))) {
          throw new Error('message_send: a sticker can address only current members of this chat; no sticker was sent')
        }
      }
      row.content = String(sendText ?? '')
      await assertReadableMessageReferences(deps, row.content)
      if (reuseSticker) {
        if (isWhisper || source?.thread_root_id || source?.content_type !== 'attachment') {
          throw new Error('message_send: reuse is only available for a public image on this chat’s main timeline')
        }
        const request = { p_chat_id: chatId, p_source_message_id: reuseSticker, p_message_id: row.id,
          p_sender_user_id: deps.context.agentId, p_to_user_ids: row.to_user_ids, p_caption: row.content || null }
        const outcome = await commitStickerIntent(async () => {
          await requireSeat(deps, chatId)
          const rows = await deps.restRpc('sticker_reshare_as', request)
            .catch(error => { throw expressionBackendError(error, 'sticker_reshare_as') })
          const sent = Array.isArray(rows) ? rows[0] : rows
          if (sent?.id !== row.id || typeof sent.file_item_id !== 'string') {
            throw new RpcTransportError()
          }
          return sent
        }, error => error instanceof RpcTransportError || error instanceof RpcHttpError && error.status >= 500, row.id)
        if (outcome.receipt) fileReceipt = outcome.receipt
        else {
          const sent = outcome.value
          fileReceipt = JSON.stringify({ status: 'sent', message_id: sent.id, ...sentAttachmentFields(sent).folder,
            source_link: conversationLink(chatId, sent.id), ...confirmedStickerReceipt(sent) })
        }
      } else if (hasFile) {
        let picture
        if (stickerName !== undefined) {
          await checkStickerActor(deps)
          picture = await readAgentSticker(stickerRpc(deps), stickerName)
          await checkStickerActor(deps)
        }
        fileReceipt = await sendFileMessage(args, deps, { chatId, messageId: row.id, toUserIds: row.to_user_ids, replyToMessageId,
          isWhisper, caption: row.content, picture })
      } else {
        await requireSeat(deps, chatId)
        await postCommandMessageRow(deps, row).catch(async (error) => { throw await recipientRefusal(error, chatId, deps) })
      }
      sentKind = kind
    }
    try {
      await attemptSend()
    } catch (err) {
      // 旧的命令租约只在当前 turn 有效，不能存入 outbox：租约过期后延迟直插会绕过数据库围栏。
      // 现在用稳定的消息 ID 直写，业务错误原样返回，只有鉴权失效才在当前调用内重试一次。
      if (!isRefreshableAuthError(err)) throw err
      // @@@2083 renderer/main 负责刷新 token，子进程只读 host 每 tick 同步的 session 文件。
      // 取到新 token 才重试写入；仍然失败就把错误返回给当前 turn。
      const fresh = await deps.context.getAccessToken()
      if (!fresh || fresh === err.accessToken) throw err
      try {
        await attemptSend()
      } catch (retryError) {
        throw isRefreshableAuthError(retryError) ? err : retryError
      }
    }

    // Once the write has committed, a failed receipt must never replay it through the auth retry above.
    if (fileReceipt) return fileReceipt
    const [delivery, flood] = await Promise.all([
      readSendReceipt(deps, chatId, row.id, requestedAction === 'send'),
      !socialGroup && (sentKind === 'group' || sentKind === 'topic') ? floodNotice(deps, chatId, sentKind) : '',
    ])
    if (socialGroup) return JSON.stringify({ ...socialGroup, message_id: row.id, ...delivery })
    const success = requestedAction === 'topic-invite'
      ? `invited into the topic (id=${row.id}); the people named are participants now — keep talking with message_send and this topic's chat_id`
      // The link names the chat the message went to, as resolved here: the task timeline draws the sent message from it.
      : `${isReply ? 'replied' : 'sent'} (id=${row.id}, link=${conversationLink(chatId, row.id)})`
    return success + (delivery.delivery_note ? `; ${delivery.delivery_note}` : '') + (delivery.recipient_note ? `. ${delivery.recipient_note}` : '') + flood
  }
  // 读历史 / 搜索按 **agent 自己**的可见域:MCP 拿的是主人的 JWT,直读 messages_view 判的是主人的
  // 入群时间界 ⇒ 群开了「隐藏聊天记录」,后进群的 agent 照样读到入群前的消息。
  // chat.message_history_as / message_search_as 是 SECURITY DEFINER,按 p_as_user_id 判(与 chat_facts 同一做法),
  // 悄悄话、成员时间界、话题继承来源线的时间界都在库里判,❌ 不在这里再拼一层过滤。
  // 唯一的例外是主人与好友的私聊(#84):agent 不在里面,按主人本人读(见 ownerFriendDms)。
  const readAs = args.action === 'history' || args.action === 'search'
    ? (await ownerFriendOfDm(deps, chatId) ? await currentAuthUserId(deps) : deps.context.agentId)
    : null
  if (args.action === 'history') {
    const seqArg = (value) => Number.isFinite(value) ? Math.floor(value) : null
    // around is a message id by now (resolveMessagePrefixes turns #N and 8+ prefixes into one); the database reads by seq.
    const around = args.around ? await messageAs(deps, String(args.around), { chatId, as: readAs }) : null
    if (args.around && !around) throw new Error(`message_history: around names no message you can read in chat ${args.chat_id}`)
    const rows = await messageHistoryPage(deps, chatId, { asUserId: readAs,
      beforeSeq: seqArg(args.before_seq), aroundSeq: around ? Number(around.seq) : null, afterSeq: seqArg(args.after_seq),
      limit: clampLimit(args.limit, 20, 1, 100) })
    return JSON.stringify(withinOutputBudget(await Promise.all((rows ?? []).map((row) => withCitedCards(deps, withFolderFile(row))))))
  }
  if (args.action === 'search') {
    const rows = await deps.restRpc('message_search_as', {
      p_chat_id: chatId,
      p_query: String(args.query ?? ''),
      p_as_user_id: readAs,
      p_before_seq: Number.isFinite(args.before_seq) ? Math.floor(args.before_seq) : null,
      p_limit: clampLimit(args.limit, 20, 1, 100),
      ...searchFilters(args),
    })
    return JSON.stringify(withinOutputBudget((rows ?? []).map(withFolderFile).map((row) => searchSnippet(row, args.query))))
  }
  throw new Error(`gugu_message: unknown action ${args.action}`)
}

// message_search without chat_id: the same chat.message_search_as across every chat the agent itself is in, read as the
// agent (p_as_user_id), never as its owner — so it finds nothing message_history could not show it. The owner's private
// chats with friends (the one place history reads as the owner, #84) are not the agent's chats, so they stay out.
async function searchMyChats(args, deps) {
  if (Number.isFinite(args.before_seq)) throw new Error('message_search: before_seq pages one chat; give its chat_id too')
  const rows = await deps.restRpc('message_search_as', {
    p_chat_id: null,
    p_query: String(args.query ?? ''),
    p_as_user_id: deps.context.agentId,
    p_before_seq: null,
    p_limit: clampLimit(args.limit, 20, 1, 100),
    ...searchFilters(args),
  })
  return JSON.stringify(withinOutputBudget((rows ?? []).map(withFolderFile).map((row) => searchSnippet(row, args.query))))
}

// agent 自己所在的会话,连同它在每个会话里的 role / listen_mode(chat.list_my_chats_as,按它自己的成员行判)。
// ❌ 用主人令牌直读 chat_members / chats:读 RLS 按主人判,主人退了群、agent 还在,这个群就从它自己的列表里消失了。
async function myChats(deps) {
  return (await deps.restRpc('list_my_chats_as', { p_as_user_id: deps.context.agentId })) ?? []
}

/**
 * 按好友 id 索引主人的加好友时间。好友关系的唯一真值是 identity.friendships（无 status 列，行存在即已接受；#1985 收敛后 chat.contacts
 * 是死表），只有两位当事人读得到 ⇒ 主人的令牌直读就是主人的好友表。owner_friends_list 与主人私聊(#84)同一读法。
 */
async function ownerFriendIds(deps, ownerUserId) {
  const friendships = await deps.restGet(
    `active_friendships?or=(user_a_id.eq.${enc(ownerUserId)},user_b_id.eq.${enc(ownerUserId)})&select=user_a_id,user_b_id,created_at`,
    'identity',
  )
  const friendsById = new Map()
  for (const row of friendships) {
    const friendId = row.user_a_id === ownerUserId
      ? row.user_b_id
      : row.user_b_id === ownerUserId
        ? row.user_a_id
        : null
    if (typeof friendId !== 'string' || !friendId) {
      throw new Error('owner_friends_list: friendship row does not contain the authenticated owner')
    }
    friendsById.set(friendId, row.created_at)
  }
  return friendsById
}

/** 主人给联系人起的备注(主人平时说「看看老王说了啥」用的就是它)。 */
async function ownerAliases(deps, ownerUserId) {
  const rows = await deps.restGet(`contact_overrides?owner_user_id=eq.${enc(ownerUserId)}&select=contact_user_id,alias`, 'identity')
  return new Map(rows.map((row) => [row.contact_user_id, row.alias]))
}

/** 两人私聊、主人在、本 agent 不在、另一位是主人的好友 ⇒ 那位好友的 id;否则 null。 */
function friendOfOwnerDm(memberIds, ownerUserId, agentId, friendIds) {
  if (memberIds.size !== 2 || !memberIds.has(ownerUserId) || memberIds.has(agentId)) return null
  const [peer] = [...memberIds].filter((id) => id !== ownerUserId)
  return friendIds.has(peer) ? peer : null
}

/**
 * @@@84 主人与好友的私聊。agent 不是成员(代发也不让它进去,#7299),主人要它看时按**主人**的可见域读:同一组
 * chat.*_as 传主人本人(is_acting_as 放行本人),悄悄话、成员时间界仍在库里判,❌ 不在这里另拼过滤。
 * 范围 = 「主人 + 一位当前人类好友」的两人私聊,与代发同一口径;主人和自己 agent 的、和非好友 / 已删好友的都不算。
 * 何时读由主人说了算:工具说明写「只在主人要求时」,与代发同口径(按回合的程序闸另议,#5661 Q5)。
 * 写不并进来:message_send 遇到这些会话指去 message_send_as_owner(assertNotOwnerFriendDm)。
 */
async function ownerFriendDms(deps) {
  if (deps.context.sandboxed?.()) return []
  const ownerUserId = await currentAuthUserId(deps)
  const [chats, friendIds] = await Promise.all([
    deps.restRpc('list_my_chats_as', { p_as_user_id: ownerUserId }),
    ownerFriendIds(deps, ownerUserId),
  ])
  const dms = (Array.isArray(chats) ? chats : []).filter((chat) => chat.kind === 'dm')
  if (!dms.length || !friendIds.size) return []
  const memberRows = await restGetInBatches(dms.map((chat) => chat.chat_id), (batch) =>
    deps.restGet(`active_members?chat_id=in.(${batch.map(enc).join(',')})&select=chat_id,user_id`))
  const membersByChat = new Map()
  for (const row of memberRows) {
    if (!membersByChat.has(row.chat_id)) membersByChat.set(row.chat_id, new Set())
    membersByChat.get(row.chat_id).add(String(row.user_id))
  }
  const friendByChat = new Map()
  for (const [chatId, memberIds] of membersByChat) {
    const friendId = friendOfOwnerDm(memberIds, ownerUserId, deps.context.agentId, friendIds)
    if (friendId) friendByChat.set(chatId, friendId)
  }
  if (!friendByChat.size) return []
  const [users, aliasById] = await Promise.all([
    restGetInBatches([...new Set(friendByChat.values())], (batch) => deps.restGet(
      `users?id=in.(${batch.map(enc).join(',')})&select=id,display_name,type`,
      'identity',
    )),
    ownerAliases(deps, ownerUserId),
  ])
  const humans = new Map(users.filter((user) => user.type === 'human').map((user) => [user.id, user]))
  return dms.flatMap((chat) => {
    const friend = humans.get(friendByChat.get(chat.chat_id))
    if (!friend) return []
    return [{ ...chat, friend_user_id: friend.id, friend_display_name: friend.display_name ?? null, owner_remark: aliasById.get(friend.id) ?? null }]
  })
}

/**
 * 这条会话是不是主人与好友的私聊(见 ownerFriendDms):是就回那位好友的 id,否则 null。
 * agent 自己读得到的会话不是(它在里面)。读不到的才按**主人本人**读 kind 和名单 —— #84 的读法,主人是成员;
 * ❌ 不靠库里「主人在就借给 agent」的可见域,那条已收掉(gugu-supabase 20261220150000)。
 */
async function ownerFriendOfDm(deps, chatId) {
  // In the sandbox an agent reads as itself only.
  if (deps.context.sandboxed?.()) return null
  try {
    await chatKindOf(deps, chatId)
    return null
  } catch (error) {
    if (!isNotReadable(error)) throw error
  }
  // 主人也读不到 ⇒ 不是主人的私聊;回 null,调用方照常以 agent 身份读,拿到的是 agent 自己那句 GCR01。
  const facts = await deps.restRpc('chat_facts', { p_chat_id: chatId }).catch((error) => {
    if (isNotReadable(error)) return []
    throw error
  })
  if ((Array.isArray(facts) ? facts[0] : null)?.kind !== 'dm') return null
  const rows = await deps.restRpc('list_member_ids', { p_chat_id: chatId })
  return ownerFriendAmong(deps, new Set((Array.isArray(rows) ? rows : []).map((row) => String(row.user_id))))
}

/** The database's refusal of a read the actor cannot make (GCR01, chat.history_floor): it already says why and what to do. */
function isNotReadable(error) {
  return error instanceof RpcHttpError && /chat_not_readable/.test(error.detail ?? '')
}

/** 一条私聊的成员里:主人在、本 agent 不在、另一位是主人当前的人类好友 ⇒ 那位好友的 id;否则 null。 */
async function ownerFriendAmong(deps, memberIds) {
  if (memberIds.has(deps.context.agentId)) return null
  const ownerUserId = await currentAuthUserId(deps)
  const friendId = friendOfOwnerDm(memberIds, ownerUserId, deps.context.agentId, await ownerFriendIds(deps, ownerUserId))
  if (!friendId) return null
  const users = await deps.restGet(`users?id=eq.${enc(friendId)}&select=type`, 'identity')
  return users[0]?.type === 'human' ? friendId : null
}

/** 主人的好友私聊只读不写:以主人名义说话是对外的动作,只走代发工具(好友看得到「AI 发送」)。 */
function ownerFriendDmWriteError(chatId, friendId, toolName, ownerToolName) {
  return new Error(
    `${toolName}: chat ${chatId} is your owner's DM with a friend, and you are not in it. ` +
    `To write there as your owner (only when your owner asks), use ${ownerToolName} with friend_user_id ${encodeTypedId('user', friendId)}.`,
  )
}
async function assertNotOwnerFriendDm(deps, chatId, toolName, ownerToolName) {
  const friendId = await ownerFriendOfDm(deps, chatId)
  if (friendId) throw ownerFriendDmWriteError(chatId, friendId, toolName, ownerToolName)
}

/**
 * 主人在自己的聊天列表里置顶了哪些会话。真相源只有一处:`chat.chat_members.is_pinned` 主人那一行(界面的
 * setChatPinned 写的就是它;联系人置顶 = 和他那条私聊置顶)。agent 自己那一行的 is_pinned 没人会去点。
 */
async function ownerPinnedChatIds(deps) {
  const ownerUserId = await currentAuthUserId(deps)
  const rows = await deps.restGet(`active_members?user_id=eq.${enc(ownerUserId)}&is_pinned=is.true&select=chat_id`)
  return new Set((Array.isArray(rows) ? rows : []).map((row) => row.chat_id))
}

function cloudAgentStatus(result) {
  const presence = result?.status === 'presence' ? result.presence : null
  if (!presence) return null
  return {
    status: presence.session_archived_at ? 'archived' : presence.agent_status ?? null,
    detail: presence.session_archived_at ? null : presence.agent_status_detail ?? null,
    status_from: 'cloud',
    status_at: presence.updated_at ?? null,
    // 那台机器在不在线只看设备行(#5912:租约清扫者翻它,在线 / 离线的唯一来源)。
    host_online: presence.device_status === 'online' ? true : presence.device_status === 'offline' ? false : null,
  }
}

/**
 * agent 行的运行状态(core agentStatus 词表),两种来源写在行上:
 *   · `this_machine` —— 跑在这台机器上的 agent:宿主按 agent 的状态流(会话页状态写入者的输出)现读;
 *   · `cloud` —— 其余:presence 行,是跑它的那台宿主发布的副本,带发布时刻(`status_at`)与那台机器在不在线
 *     (`host_online`,即设备行的在线状态),宿主离线或没发布时会旧 ⇒ 当作「最后一次听说」,❌ 当作确凿事实。
 * 看不到的 agent(presence 不对你开放)不给状态。
 *
 * 状态是名录的附加信息:哪一路读不到,❌ 让整张名录失败(寻址「按名字找 id」就靠它),也 ❌ 悄悄当没有 ——
 * 读不到的原因原样放进 `unavailable`,由调用方写在返回里。
 */
async function agentStatusReadings(deps, agentUserIds) {
  const readings = new Map()
  const problems = []
  if (!agentUserIds.length) return { readings, unavailable: null }
  if (deps.context.runHostAction) {
    try {
      const local = await deps.context.runHostAction({ action: 'agent-status', agentUserIds })
      if (!Array.isArray(local)) throw new Error('host returned a non-list result')
      for (const row of local) {
        readings.set(row.agentUserId, { status: row.status ?? null, detail: row.detail ?? null, status_from: 'this_machine' })
      }
    } catch (err) {
      problems.push(`this machine: ${err?.message ?? err}`)
    }
  }
  const remote = agentUserIds.filter((id) => !readings.has(id))
  // 服务端一次最多 200 个 id(超了响亮地拒);分批问,❌ 截断。
  for (let i = 0; i < remote.length; i += 200) {
    try {
      const batch = await deps.restRpc('get_agent_presence_batch', { p_agent_user_ids: remote.slice(i, i + 200) }, 'identity')
      const results = batch?.results ?? {}
      for (const id of remote.slice(i, i + 200)) {
        const reading = cloudAgentStatus(results[id])
        if (reading) readings.set(id, reading)
      }
    } catch (err) {
      problems.push(`cloud presence: ${err?.message ?? err}`)
    }
  }
  if (problems.length) log.warn({ problems }, 'member status lookup incomplete')
  return { readings, unavailable: problems.length ? problems.join('; ') : null }
}

async function readConversationMembers(args, deps) {
  const chatId = await requireChat(args, deps)
  // 这条**不**走 memberRowsOfMyChat:message_members 可以问一条我不在的线,零行是合法答案。
  const rows = (await deps.restRpc('list_member_ids', { p_chat_id: chatId, p_as_user_id: deps.context.agentId })) ?? []
  // 名录必须带名字:寻址是「按可读名找 ID 再发」(人说「让 Codex 8 去干」→ agent 查名录得 id →
  // to_user_ids)。只回 user_id 的名单无法完成这一步,等于逼模型猜 id。display_name + 咕咕号从
  // identity 富化(与 history/@ 校验同一路数),空名单零额外查询。
  if (!rows.length) return { items: rows }
  const users = await restGetInBatches(rows.map((r) => r.user_id), (batch) => deps.restGet(
    `users?id=in.(${batch.map(enc).join(',')})&select=id,display_name,type,gugu_number`,
    'identity',
  ))
  const byId = new Map(users.map((u) => [u.id, u]))
  const members = rows.map((r) => {
    const u = byId.get(r.user_id)
    return {
      ...r,
      display_name: u?.display_name ?? null,
      type: u?.type ?? null,
      gugu_number: u?.gugu_number ?? null,
      is_self: r.user_id === deps.context.agentId,
    }
  })
  const status = await agentStatusReadings(deps, members.filter((m) => m.type === 'agent').map((m) => m.user_id))
  // 成员没有活动时间可排:按名字排,翻页才有确定的顺序。
  const items = members
    .map((m) => (m.type === 'agent' ? { ...m, ...status.readings.get(m.user_id) } : m))
    .sort((a, b) => compareByName({ id: a.user_id, name: a.display_name }, { id: b.user_id, name: b.display_name }))
  return status.unavailable ? { items, status_unavailable: status.unavailable } : { items }
}

function showGroupRecency(window) {
  const timeZone = getLocalTimeZone()
  return { ...window, items: window.items.map((row) => row.kind === 'group' ? withMcpTimestamps(row, timeZone, 'last_message_at') : row) }
}

async function listConversationRows(deps) {
  const [chats, ownerDms, pinned] = await Promise.all([myChats(deps), ownerFriendDms(deps), ownerPinnedChatIds(deps)])
  const rows = [
    ...chats.map((c) => ({
      id: c.chat_id,
      public_id: c.public_id,
      kind: c.kind,
      status: c.status,
      name: c.name,
      pinned: pinned.has(c.chat_id),
      last_message_at: c.last_message_at,
      last_message_preview: c.last_message_preview,
    })),
    // #84 主人与好友的私聊:名字用主人的备注,没有就用好友自己的名字;friend_user_id 直接喂代发工具。
    ...ownerDms.map((c) => ({
      id: c.chat_id,
      public_id: c.public_id,
      kind: c.kind,
      status: c.status,
      name: c.owner_remark || c.friend_display_name,
      owner_dm: true,
      friend_user_id: c.friend_user_id,
      friend_display_name: c.friend_display_name,
      pinned: pinned.has(c.chat_id),
      last_message_at: c.last_message_at,
      last_message_preview: c.last_message_preview,
    })),
  ]
  // 两份各自已按最近消息排好,并成一张再按同一键排一次;稳定排序,同一时刻(含都没有消息)保持原序。
  const recency = (row) => (row.last_message_at ? Date.parse(row.last_message_at) || 0 : 0)
  return rows.sort((a, b) => recency(b) - recency(a))
}

async function readConversationRules(args, deps) {
  const chatId = await requireChat(args, deps)
  // 按 agent 自己的座位读(chat_facts):读不到的 chat 库拒(GCR01)。❌ 不拿主人的令牌直读 chats —— 那是主人的可见域,
  // 主人在、agent 不在的群会读出群规,agent 在、主人不在的群反而读成 null。群名等其余资料见 group_info。
  const { id, public_id: publicId, kind, group_prompt: raw } = await chatFactsOf(deps, chatId, { fresh: true })
  // #3641 话题没立规矩时沿用来源群的 —— 回给 agent 的也是那份生效的规矩,并注明出处。
  const own = typeof raw === 'string' && raw.trim() ? raw : ''
  const effective = kind === 'topic' && !own ? await currentGroupRules(deps, chatId) : own
  const chat = { id, public_id: publicId, kind, group_prompt: raw ?? null,
    ...(effective !== own ? { group_prompt: effective, group_prompt_from: 'source_chat' } : {}) }
  if (chat.kind === 'group' && !deps.state.joinContextShown.has(chatId)) {
    // This RPC is the join gate's fact source. The in-memory bit prevents repeated rules calls
    // in one MCP session from repeating a one-time prompt; it never guesses from message times.
    const joinRows = await deps.restRpc(
      'get_agent_join_context',
      { p_agent_user_id: deps.context.agentId, p_chat_id: chatId },
      'identity',
    )
    deps.state.joinContextShown.add(chatId)
    const joinContext = parseJoinContext(joinRows, chatId)
    if (joinContext) return JSON.stringify({ ...chat, join_context: joinContext })
  }
  return JSON.stringify(chat)
}

async function lookupConversationIdentity(args, deps) {
  // 咕咕号用来**找人**，UUID 用来记事：人报一个号，这里把它解析成 canonical identity（查得到的是人和 owner 自己的 agent；
  // 别人的 agent 查不到）。可见性与人在「添加好友」搜索里看到的一致——同一个 SECURITY DEFINER
  // RPC（identity.search_users），❌ 不另开一条更宽的查人路径。返回的 id 就是别的动作要的 user: id；
  // 能不能发消息仍由会话成员关系 / 本机 session 路由决定，这里只回答「这个号是谁、是不是 owner 的联系人」。
  const raw = args.gugu_number
  const hit = typeof raw === 'string' && raw.trim().startsWith('user:')
    ? await lookupUserId(userIdArg(raw), deps)
    : await lookupGuguNumber(guguNumberArg(raw), deps)
  // 好友关系的唯一真值是 identity.friendships（无 status 列，行存在即已接受；#1985 收敛后 chat.contacts 是死表）。
  // owner token + fs_select RLS 只回当事人两行，两向匹配即「是 owner 的好友」。❌ 吞错：查失败要响亮报错。
  const friendships = await deps.restGet(
    `active_friendships?or=(user_a_id.eq.${enc(hit.id)},user_b_id.eq.${enc(hit.id)})&select=user_a_id,user_b_id`,
    'identity',
  )
  return JSON.stringify({
    user_id: hit.id,
    display_name: hit.display_name ?? null,
    type: hit.type ?? null,
    gugu_number: hit.gugu_number ?? null,
    is_owner_contact: Array.isArray(friendships) && friendships.length > 0,
  })
}

function handleConv(args, deps) {
  if (args.action === 'members') return readConversationMembers(args, deps)
  if (args.action === 'list') return listConversationRows(deps)
  if (args.action === 'rules') return readConversationRules(args, deps)
  if (args.action === 'lookup') return lookupConversationIdentity(args, deps)
  return Promise.reject(new Error(`gugu_conv: unknown action ${args.action}`))
}

// ── topic_ ── 话题:从一条消息长出来的独立工作线(product spec);不讲某一条消息就不带来源:来源为空,来源线里只有它那行开话题提示。
// 话题的开、列、删走独立命令；收发消息、看历史、查成员都走
// 既有的 message_* / topic_members,❌ 不为话题另造一套收发工具(造了就是第二条会漂移的路)。
// 删除由数据库同时核验当前 agent 的来源群管理权和逐字确认名。
async function openTopicFromTool(args, deps) {
  const sourceChatId = await requireChat(args, deps)
  const sourceMessageId = String(args.source_message_id ?? '').trim() || null
  const memberUserIds = await resolveRecipientAddresses(normToList(args.to_user_ids), deps, 'to_user_ids')
  const name = typeof args.name === 'string' && args.name.trim() ? args.name.trim() : null
  // ⚠️ p_as_user_id 必须是**当前 agent**,不是主人。漏传时 create_topic 会 COALESCE 成 auth.uid()
  // (= 主人),于是话题被记成主人开的,来源线里也不会留下那条「X 开了话题」的痕迹 —— 静默的错:
  // 话题照样建出来,只是归属和留痕都错了。spec:「agent 建的话题归属它的主人,但来源线里要显示是它开的」。
  // #84 库里的 create_topic 只要主人在来源线就放行 agent;来源是主人与好友的私聊时,开话题等于把好友拉进来、
  // 再往那条私聊里留一条「X 开了话题」—— 绕过「那里只读不写,以主人名义说话只走代发」。
  await assertNotOwnerFriendDm(deps, sourceChatId, 'topic_open', 'message_send_as_owner')
  await requireSeat(deps, sourceChatId, memberUserIds ?? [])
  const rows = await deps.restRpc('create_topic', {
    p_source_chat_id: sourceChatId,
    p_source_message_id: sourceMessageId,
    p_name: name,
    p_member_user_ids: memberUserIds,
    p_as_user_id: deps.context.agentId,
  })
  const row = Array.isArray(rows) ? rows[0] : rows
  if (!row || typeof row.chat_id !== 'string' || !row.chat_id.trim()) {
    throw new Error('topic_open: create_topic returned no chat_id')
  }
  // 服务端会**悄悄滤掉**不在来源线里的人(话题的取人范围是来源线,这条规则是对的),
  // 但悄悄这件事不对:调用方以为三个人都进去了。❌ 不静默丢掉一个收件人 —— 把真实名单回出去,
  // 并把没进来的人单列一行,agent 一眼看得出该不该改用别的线。
  // ❗这里不抛错:同一次调用里「大部分人进去了」是有价值的结果,抛掉等于连话题也没了。
  // 与 topic_invite 的分工:那个只拉人,全员失败就没有任何意义,所以它 fail-loud。
  const members = await deps.restRpc('list_member_ids',
    { p_chat_id: row.chat_id, p_as_user_id: deps.context.agentId })
  const joined = new Set((Array.isArray(members) ? members : []).map((m) => String(m.user_id)))
  // ⚠️ 一条话题至少有它的创建者,所以「读到 0 行」只可能是**读不到**,不可能是真的没人。
  // 那时 ❌ 不许下「这些人不在来源线里」的结论 —— 那与事实相反。
  // (这条读已经带 p_as_user_id 按 agent 自己判了;仍然留这道闸,因为 RPC 本身也可能读空。)
  if (joined.size === 0) {
    return JSON.stringify({
      ...row,
      link: conversationLink(row.chat_id),
      member_user_ids_unavailable:
        'The topic exists, but its member list is not readable as you (your owner is not in it). '
        + 'Check again with topic_members and the topic\'s own chat_id.',
    })
  }
  // 服务端会**悄悄滤掉**不在来源线里的人。悄悄这件事不对:调用方以为三个人都进去了。
  const dropped = (memberUserIds ?? []).filter((id) => !joined.has(id))
  return JSON.stringify({
    ...row,
    link: conversationLink(row.chat_id),
    member_user_ids: [...joined],
    ...(dropped.length
      ? {
          not_added_user_ids: dropped,
          not_added_reason:
            'These people are not in the chat the topic grew from. A topic only narrows that chat\'s members; '
            + 'opening one never brings in outsiders. To reach them, open it in a chat you share with them.',
        }
      : {}),
  })
}

async function listTopicsFromTool(args, deps) {
  const sourceChatId = await requireChat(args, deps)
  // ⚠️ p_as_user_id 与 open 那一支同理,漏传就是**静默的错**:list_topics_of_chat 判的是 auth.uid()
  // (= 主人),于是 is_participant 回答的是「主人在不在」,而工具描述写的是「whether **you** are in it」。
  // 主人自己开的话题 → agent 读到 true → 不再 @ 自己进去 → 永远收不到这条线的任何消息。
  // 反过来 agent 在主人不在的线上开的话题,不传 actor 时整条线列不出来,它会一条一条重复开。
  const rows = await deps.restRpc('list_topics_of_chat', {
    p_source_chat_id: sourceChatId,
    p_as_user_id: deps.context.agentId,
  })
  // A topic's link opens it with a tap, for anyone in the source chat (the platform prompt: cite "the link a tool gave").
  return Array.isArray(rows) ? rows.map((row) => ({ ...row, link: conversationLink(row.chat_id) })) : []
}

async function deleteTopicFromTool(args, deps) {
  if (typeof args.confirm_name !== 'string' || args.confirm_name.length === 0) {
    throw new Error('topic_delete: confirm_name is required and must be the exact current topic name')
  }
  const chatId = await assertIsTopic(args, deps, 'topic_delete')
  const row = await deps.restRpc('archive_topic_as', {
    p_chat_id: chatId,
    p_as_user_id: deps.context.agentId,
    p_confirm_name: args.confirm_name,
  })
  if (row?.chat_id !== chatId || row?.status !== 'archived') {
    throw new Error('topic_delete: database did not confirm topic deletion')
  }
  return JSON.stringify(row)
}

function handleTopic(args, deps) {
  if (args.action === 'open') return openTopicFromTool(args, deps)
  if (args.action === 'list') return listTopicsFromTool(args, deps)
  if (args.action === 'delete') return deleteTopicFromTool(args, deps)
  return Promise.reject(new Error(`gugu_topic: unknown action ${args.action}`))
}

// ── group_ ── #6492 主人所在的群:列出来、自己进去、把主人名下的其他 agent 拉进去。
// 可见域在库里一处定:chat.list_owner_groups_as 只列主人是成员的群、只给入群要用的元数据(不给预览或正文),
// p_as_user_id 必须是主人名下的 agent。入群走 chat.add_group_agent —— 与人在界面上「把我的 agent 拉进群」
// 同一条路(主人必须在群里,「Agent 加入需审批」照常生效)。❌ 不从这里直读 chats / chat_members。
async function ownerGroupsAs(deps, agentUserId, toolName) {
  let rows
  try {
    rows = await deps.restRpc('list_owner_groups_as', { p_as_user_id: agentUserId })
  } catch (err) {
    if (err instanceof RpcHttpError && /Not allowed to act as/.test(err.detail ?? '')) {
      throw new Error(
        `${toolName}: user:${agentUserId} is not one of your owner's agents. group_add_agent only adds your owner's own agents; `
        + 'to bring a person or someone else\'s agent into a group use message_invite — they have to accept.'
      )
    }
    throw err
  }
  if (!Array.isArray(rows)) throw new Error(`${toolName}: list_owner_groups_as returned a non-list result`)
  return rows
}

function groupAdmin(deps) {
  return createGroupAdmin({ rpc: async (name, body) => ({ data: await deps.restRpc(name, body), error: null }) }, deps.context.agentId)
}

const webhookFields = z.object({
  chat_id: chatIdSchema.describe('Group for list, create, or address.'),
  webhook_id: z.string().uuid().describe('Webhook for update, address, rotate, disable, or delete.'),
  name: z.string().trim().min(1).max(32).describe('Sender name for create or update.'),
  targets: z.array(z.string().trim().min(1)).max(20).describe('Member addresses for create or update: user:<uuid>, gugu:<number>, aid:<Agent ID>, or session:<id> on this machine. An empty list clears targeting.'),
  disabled: z.boolean().describe('For disable: true disables and false re-enables.'),
}).strict()

const webhookActions = {
  list: webhookFields.pick({ chat_id: true }),
  create: webhookFields.pick({ chat_id: true, name: true, targets: true }).partial({ targets: true }),
  update: webhookFields.pick({ webhook_id: true, name: true, targets: true }).partial({ name: true, targets: true })
    .refine((args) => args.name !== undefined || args.targets !== undefined, 'Pass name, targets, or both'),
  address: webhookFields.pick({ chat_id: true, webhook_id: true }),
  rotate: webhookFields.pick({ webhook_id: true }),
  disable: webhookFields.pick({ webhook_id: true, disabled: true }),
  delete: webhookFields.pick({ webhook_id: true }),
}
const webhookAction = z.enum(Object.keys(webhookActions))

// #3934 群 Webhook,以 agent 自己的身份(owner 11-26 21:39:当群主或管理员的 agent 跟人一样能建)。数据库判权限。
// 地址是口令:列表里不给;只有点名一个 Webhook 取地址、新建、重置时才返回,说明里写明别发群里。
async function handleWebhook({ action, ...fields }, deps) {
  if (!webhookAction.safeParse(action).success) throw new Error(`group_webhook: action must be one of ${webhookAction.options.join(', ')}`)
  const parsed = webhookActions[action].safeParse(fields)
  if (!parsed.success) {
    const detail = parsed.error.issues.map((issue) => [...issue.path, issue.message].join(': ')).join('; ')
    throw new Error(`group_webhook ${action}: ${detail}`)
  }
  const args = parsed.data
  const hooks = createGroupWebhooks({ rpc: async (name, body) => ({ data: await deps.restRpc(name, body), error: null }) }, deps.context.agentId)
  const shown = (hook) => ({
    webhook_id: hook.id, chat_id: hook.chatId, name: hook.name,
    targets: hook.targetUserIds.map((id) => encodeTypedId('user', id)),
    enabled: hook.disabledAt === null,
    created_by: hook.createdBy ? encodeTypedId('user', hook.createdBy) : null, created_by_name: hook.createdByName,
    created_at: hook.createdAt, last_used_at: hook.lastUsedAt,
  })
  const withAddress = (hook) => ({ ...shown(hook), address: groupWebhookUrl(deps.context.supabaseUrl, hook.token),
    slack_address: `${groupWebhookUrl(deps.context.supabaseUrl, hook.token)}/slack` })
  const targets = async () => args.targets === undefined ? undefined
    : await resolveRecipientAddresses(decodeRecipientList(args.targets, 'targets'), deps, 'targets')
  if (action === 'list' || action === 'address') {
    const chatId = await requireChat(args, deps)
    const rows = await hooks.list(chatId)
    if (action === 'list') return JSON.stringify(rows.map(shown))
    const hook = rows.find((row) => row.id === args.webhook_id)
    if (!hook) throw new Error('group_webhook address: no such webhook in this group')
    return JSON.stringify(withAddress(hook))
  }
  if (action === 'create') {
    const chatId = await requireChat(args, deps)
    return JSON.stringify(withAddress(await hooks.create(chatId, args.name, (await targets()) ?? [])))
  }
  if (action === 'update') {
    const resolved = await targets()
    return JSON.stringify(shown(await hooks.update(args.webhook_id, { ...(args.name !== undefined ? { name: args.name } : {}),
      ...(resolved !== undefined ? { targetUserIds: resolved } : {}) })))
  }
  if (action === 'rotate') return JSON.stringify(withAddress(await hooks.rotate(args.webhook_id)))
  if (action === 'disable') return JSON.stringify(shown(await hooks.setDisabled(args.webhook_id, args.disabled)))
  if (action === 'delete') return JSON.stringify(shown(await hooks.remove(args.webhook_id)))
}

const botFields = z.object({
  chat_id: chatIdSchema.describe("create: the group; list: that group's bots, or omit for all your owner's bots."),
  bot: z.string().trim().min(1).describe('rotate/disable/enable/delete: user:<id> or gugu:<number>.'),
  name: z.string().trim().min(1).describe('create: its name.'),
  origin: z.string().trim().min(1).describe('create: where it runs.'),
}).strict()

const botActions = {
  list: botFields.pick({ chat_id: true }).partial(),
  create: botFields.pick({ chat_id: true, name: true, origin: true }).partial({ origin: true }),
  rotate: botFields.pick({ bot: true }),
  disable: botFields.pick({ bot: true }),
  enable: botFields.pick({ bot: true }),
  delete: botFields.pick({ bot: true }),
}
const botAction = z.enum(Object.keys(botActions))

// gugu-dev#2745 群机器人,以主人的身份管(主人的 JWT,不带 p_as_user_id):跟界面走同一组数据库函数,权限全由数据库判。
// 加回群、移出、收到什么交给 group_add_agent / group_remove_member / group_set_role。
// @@@bot-token-file - 密钥从不进工具结果(结果会进模型上下文、进会话记录):create / rotate 把它写进应用自己的数据目录
// <机器的 GUGU_HOME>/bots/<bot id>.token(目录 0700、文件 0600,rotate 覆盖,delete 删掉),只返回路径。不写进 agent 的 cwd:那常是主人的仓库。
// The person's scripts name the file, so a new token goes to every place that has the bot's: the computer's home, and the
// account's own, where earlier versions kept them.
// Checked before the RPC: a token made where it cannot be kept would be lost.
function botTokenDirectories(deps) {
  const homes = [deps.context.machineHome, deps.context.guguHome].map((home) => String(home ?? '').trim()).filter(Boolean)
  if (!homes.length) throw new Error('group_bot: this session has no app data directory to keep the token in')
  return [...new Set(homes.map((home) => join(resolvePath(home), 'bots')))]
}

async function writeBotToken(directories, botId, token) {
  if (!UUID_RE.test(botId)) throw new Error(`group_bot: bot id is not a UUID: ${JSON.stringify(botId)}`)
  const having = directories.filter((dir) => existsSync(join(dir, `${botId}.token`)))
  const files = (having.length ? having : directories.slice(0, 1)).map((dir) => join(dir, `${botId}.token`))
  for (const file of files) {
    await mkdir(dirname(file), { recursive: true, mode: 0o700 })
    await chmod(dirname(file), 0o700)
    await writeFile(file, token, { mode: 0o600 })
    await chmod(file, 0o600)
  }
  return files[0]
}

async function handleGroupBot({ action, ...fields }, deps) {
  if (!botAction.safeParse(action).success) throw new Error(`group_bot: action must be one of ${botAction.options.join(', ')}`)
  const parsed = botActions[action].safeParse(fields)
  if (!parsed.success) {
    const detail = parsed.error.issues.map((issue) => [...issue.path, issue.message].join(': ')).join('; ')
    throw new Error(`group_bot ${action}: ${detail}`)
  }
  const args = parsed.data
  const asOwner = (profile) => ({ rpc: async (name, body) => ({ data: await deps.restRpc(name, body, profile), error: null }) })
  const identity = asOwner('identity')
  const bots = createGroupBots(asOwner('chat'), identity)
  if (action === 'list') {
    if (args.chat_id === undefined) {
      return JSON.stringify((await bots.mine()).map((bot) => ({ bot: encodeTypedId('user', bot.id), chat_id: bot.homeChatId,
        origin: bot.origin, seated: bot.seated, disabled: bot.disabled, last_polled_at: bot.lastPolledAt })))
    }
    return JSON.stringify((await bots.list(await requireChat(args, deps))).map((bot) => ({
      bot: encodeTypedId('user', bot.id), name: bot.name, origin: bot.origin, seated: bot.seated, disabled: bot.disabled,
      last_polled_at: bot.lastPolledAt, listen_mode: bot.listenMode, pending: bot.pending,
      ...(bot.guguNumber !== null ? { gugu: `gugu:${bot.guguNumber}` } : {}),
      creator: bot.ownerUserId ? encodeTypedId('user', bot.ownerUserId) : null,
    })))
  }
  if (action === 'create') {
    const directories = botTokenDirectories(deps)
    const created = await bots.create(await requireChat(args, deps), args.name, args.origin ?? null)
    return JSON.stringify({ bot: encodeTypedId('user', created.id), token_file: await writeBotToken(directories, created.id, created.token) })
  }
  const [botId] = await resolveRecipientAddresses(decodeRecipientList([args.bot], 'bot'), deps, 'bot')
  if (action === 'rotate') {
    const directories = botTokenDirectories(deps)
    if (!UUID_RE.test(botId)) throw new Error(`group_bot rotate: bot is not a user:<uuid> or gugu:<number> address: ${args.bot}`)
    return JSON.stringify({ token_file: await writeBotToken(directories, botId, await bots.rotate(botId)) })
  }
  if (action === 'delete') {
    const directories = botTokenDirectories(deps)
    if (!UUID_RE.test(botId)) throw new Error(`group_bot delete: bot is not a user:<uuid> or gugu:<number> address: ${args.bot}`)
    await permanentlyRemove({ agentId: botId, client: identity })
    for (const dir of directories) await rm(join(dir, `${botId}.token`), { force: true })
  } else await bots.setDisabled(botId, action === 'disable')
  return JSON.stringify({ ok: true })
}

async function createGroupFromTool(args, deps) {
  const name = typeof args.name === 'string' ? args.name.trim() : ''
  if (!name) throw new Error('group_create: name cannot be empty')
  if (args.members !== undefined && !Array.isArray(args.members)) throw new Error('group_create: members must be an array of typed addresses')
  const ownerId = await currentAuthUserId(deps)
  const resolved = await resolveRecipientAddresses(decodeRecipientList(args.members ?? [], 'members'), deps, 'members')
  const ids = [...new Set([deps.context.agentId, ...resolved])].filter((id) => id !== ownerId)
  if (ids.some((id) => typeof id !== 'string' || !UUID_RE.test(id))) throw new Error('group_create: members must resolve to canonical identity UUIDs')
  const users = await restGetInBatches(ids, (batch) => deps.restGet(
    `users?id=in.(${batch.map(enc).join(',')})&select=id,type,owner_user_id`, 'identity',
  ))
  if (ids.some((id) => !users.some((row) => row.id === id))) throw new Error('group_create: selected person or agent was not found')
  return JSON.stringify(await createGroupWithInvitations({
    rpc: async (name, body) => ({ data: await deps.restRpc(name, body), error: null }),
  }, name, ownerId, deps.context.agentId, users))
}

async function listGroupsFromTool(deps) {
  const [groups, pinned] = await Promise.all([ownerGroupsAs(deps, deps.context.agentId, 'group_list'), ownerPinnedChatIds(deps)])
  return groups.map((group) => ({ ...group, pinned: pinned.has(group.chat_id) }))
}

async function changeGroupMember(args, deps, admin, chatId) {
  const listen = args.action === 'role' && args.listen_mode !== undefined
  if (listen && args.role !== undefined) throw new Error('group_set_role: pass role or listen_mode, not both')
  const [member] = listen && args.member === undefined ? [deps.context.agentId]
    : await resolveRecipientAddresses(decodeRecipientList([args.member], 'member'), deps, 'member')
  if (listen) return JSON.stringify(await admin.setListenMode(chatId, member, args.listen_mode))
  return JSON.stringify(args.action === 'remove' ? await admin.remove(chatId, member) : await admin.setRole(chatId, member, args.role))
}

/** The settings that let people or agents come into a group by themselves: a sandboxed agent leaves them to its owner. */
const OPENS_GROUP = ['join_mode', 'invite_link_enabled', 'allow_member_invite', 'agent_join_approval']

function groupChangesOf(args, deps) {
  const changes = { ...args.changes }
  const opens = deps.context.sandboxed?.() ? OPENS_GROUP.filter((name) => Object.hasOwn(changes, name)) : []
  if (opens.length) throw new Error(`这个智能体开着沙盒，不能改谁能进群（${opens.join('、')}），所以这次什么都没改。请主人自己在群设置里改；群名、简介和群规可以改。`)
  if (changes.rules !== undefined) { changes.group_prompt = changes.rules; delete changes.rules }
  return changes
}

async function manageGroupFromTool(args, deps) {
  const admin = groupAdmin(deps)
  if (args.action === 'join-decide') return JSON.stringify(await admin.decideJoin(args.request_id, args.accept))
  if (args.action === 'announcement-update') return JSON.stringify(await admin.updateAnnouncement(args.announcement_id, {
    ...(args.changes.text !== undefined ? { content: args.changes.text } : {}),
    ...(args.changes.pinned !== undefined ? { pinned: args.changes.pinned } : {}),
  }))
  if (args.action === 'announcement-delete') return JSON.stringify(await admin.deleteAnnouncement(args.announcement_id))
  const chatId = await requireChat(args, deps)
  if (args.action === 'add-agent') {
    const requested = typeof args.agent === 'string' ? args.agent.trim() : ''
    const [agent] = requested ? await resolveRecipientAddresses(decodeRecipientList([requested], 'agent'), deps, 'agent') : [deps.context.agentId]
    return JSON.stringify({ ...await admin.addAgent(chatId, agent), agent_user_id: agent })
  }
  if (await chatKindOf(deps, chatId) !== 'group') throw new Error(`group_${args.action}: chat_id must identify a group`)
  if (args.action === 'info') return JSON.stringify(await admin.info(chatId))
  if (args.action === 'leave') return JSON.stringify(await admin.remove(chatId, deps.context.agentId))
  if (args.action === 'remove' || args.action === 'role') return changeGroupMember(args, deps, admin, chatId)
  if (args.action === 'join-requests') return admin.joinRequests(chatId)
  if (args.action === 'update') return JSON.stringify(await admin.update(chatId, groupChangesOf(args, deps)))
  if (args.action === 'announcement-post') return JSON.stringify(await admin.postAnnouncement(chatId, args.text))
  if (args.action === 'avatar') {
    const bytes = await readUploadBytes('group_avatar_set', args, 5 * 1024 * 1024)
    const file = new File([bytes], basename(args.file_path), { type: resolveAttachmentMimeType(args.file_path) })
    const url = await setGroupAvatar(admin, chatId, await currentAuthUserId(deps), file, (path, picture) => deps.uploadPublicObject('chat-media', path, picture))
    return JSON.stringify({ chat_id: chatId, avatar_url: url })
  }
  throw new Error(`gugu_group: unknown action ${args.action}`)
}

function handleGroup(args, deps) {
  if (args.action === 'create') return createGroupFromTool(args, deps)
  if (args.action === 'list') return listGroupsFromTool(deps)
  return manageGroupFromTool(args, deps)
}

/** One invitation path for message_invite and members requested while creating a group. */
async function requestGroupInvitation(chatId, invitee, text, deps) {
  assertAgentMessageText(text, 'message_invite')
  if (!text?.trim()) throw new Error('message_invite: text is required')
  return groupAdmin(deps).invite(chatId, invitee, text)
}

/**
 * 联系人置顶 = 主人和他那条私聊置顶(联系人页的 contactPinned 读的就是它)。没有置顶的会话就零额外查询。
 * 先把置顶的会话筛到私聊,再读这些私聊里主人以外的那个人;每条 URL 只带一张 id 列表,按批读。
 */
async function friendsWithPinnedDm(deps, ownerUserId, friendIds) {
  const pinned = [...await ownerPinnedChatIds(deps)]
  if (!pinned.length) return new Set()
  const dms = await restGetInBatches(pinned, (batch) =>
    deps.restGet(`chats?id=in.(${batch.map(enc).join(',')})&kind=eq.dm&select=id`))
  if (!dms.length) return new Set()
  const peers = await restGetInBatches(dms.map((row) => row.id), (batch) =>
    deps.restGet(`active_members?chat_id=in.(${batch.map(enc).join(',')})&user_id=neq.${enc(ownerUserId)}&select=chat_id,user_id`))
  const friends = new Set(friendIds)
  return new Set(peers.map((row) => row.user_id).filter((id) => friends.has(id)))
}

// The twelve categories identity.experts accepts; the client names them.
export const EXPERT_CATEGORIES = ['product_design', 'engineering', 'data_ai', 'marketing_growth', 'content', 'sales',
  'operations_hr', 'finance', 'legal_compliance', 'education', 'game_dev', 'consulting']
const EXPERT_FIELDS = {
  name: z.string().min(1).max(40).describe('What people call it, e.g. 合同审查顾问.'),
  profession: z.string().min(1).max(40).describe('Its job title, naming the business it serves.'),
  category: z.enum(EXPERT_CATEGORIES),
  description: z.string().min(1).max(200).describe('One line: what it is good at.'),
  tags: z.array(z.string().min(1).max(20)).length(3),
  quick_prompts: z.array(z.string().min(1).max(100)).length(3).describe('Three things a person would ask it first.'),
  body: z.string().min(1).max(20000).describe('The system prompt: 核心能力 / 工作流程 / 输出规范 / 注意事项.'),
}
// Skills the expert carries: each reaches an agent wearing it as a SKILL.md at the start of its sessions.
const EXPERT_SKILLS = z.array(z.object({
  name: z.string().regex(/^[a-z0-9][a-z0-9-]*[a-z0-9]$/).max(64).describe('kebab-case, e.g. csv-tidy.'),
  description: z.string().min(1).max(1024).describe('When to use it: the agent loads the skill when this matches.'),
  body: z.string().min(1).max(60000).describe('The SKILL.md text.'),
})).max(20).optional().describe('Replaces the expert\'s skills; leave it out to keep them, [] to remove them.')
// What expert_list shows of each expert; expert_get adds the team's people, the body and the skills.
const EXPERT_LIST_FIELDS = ['id', 'name', 'profession', 'category', 'description', 'tags', 'quick_prompts', 'updated_at']

// The experts `agentId` reads (its owner's account's and the platform's), judged by the agent: all, or `ids`, of `kind`.
async function expertRows(deps, agentId, { ids = null, kind = null } = {}) {
  return deps.restRpc('experts_as', { p_as_user_id: agentId, p_ids: ids, p_kind: kind }, 'identity')
}

/** The block an agent carrying an expert is told at session start and when it puts one on: its expert, and its team. */
export function expertBlock(expert, team) {
  const lines = [`<expert name=${JSON.stringify(expert.name)} profession=${JSON.stringify(expert.profession)}>`, expert.body.trim()]
  if (team) {
    lines.push(expert.id === team.team_lead_id
      ? team.body.trim()
      : `You are a member of the expert team ${JSON.stringify(team.name)}, which works together in this group.`)
  }
  lines.push('</expert>')
  return lines.join('\n')
}

async function carriedExpertBlock(deps, agentId) {
  const [carried] = await deps.restRpc('agent_expert_as', { p_as_user_id: agentId }, 'identity')
  if (!carried) return null
  const rows = await expertRows(deps, agentId, { ids: [carried.expert_id, carried.team_id].filter(Boolean) })
  const expert = rows.find((row) => row.id === carried.expert_id)
  if (!expert) throw new Error(`session context: expert ${carried.expert_id} is not readable`)
  return expertBlock(expert, carried.team_id ? rows.find((row) => row.id === carried.team_id) ?? null : null)
}

// `market:<id>`: one of the market's experts, by its id there.
const marketIdOf = (expertId) => expertId.startsWith('market:') ? expertId.slice('market:'.length) : null

async function marketExpertOf(expertId, deps) {
  if (!deps.expertMarket) throw new Error(`${expertId}: this computer does not read the expert market`)
  return (await deps.expertMarket()).expert(marketIdOf(expertId))
}

/**
 * The account's copy of a market expert, which is what an agent carries: installed now if there is none, as when a person
 * picks it. A copy there is stays at its version, for its other agents carry it too and only a person updates it.
 */
async function accountCopyOf(expertId, deps) {
  const rows = await expertRows(deps, deps.context.agentId, { kind: 'expert' })
  const copy = rows.find((row) => row.market_id === marketIdOf(expertId))
  if (copy) return copy.id
  const market = await marketExpertOf(expertId, deps)
  return deps.restRpc('install_market_expert', { p_market_id: market.id, p_version: market.version, p_expert: marketExpertCopy(market) }, 'identity')
}

function marketExpertRow({ id, name, profession, category, description, tags, quickPrompts }) {
  return { id: `market:${id}`, name, profession, category, description, tags, quick_prompts: quickPrompts }
}

async function savedExpertOf(expertId, deps) {
  const [row] = await expertRows(deps, deps.context.agentId, { ids: [expertId] })
  if (!row) throw new Error(`expert_get: no expert ${expertId} you can read`)
  const expert = Object.fromEntries([...EXPERT_LIST_FIELDS, 'team_lead_id', 'team_member_ids', 'body', 'avatar'].map((field) => [field, row[field]]))
  return {
    row: withMcpTimestamps({ ...expert, mine: row.owner_user_id !== null }, getLocalTimeZone(), 'updated_at'),
    skills: await deps.restRpc('expert_skills_as', { p_as_user_id: deps.context.agentId, p_expert_id: expertId }, 'identity'),
  }
}

async function handleExpert(args, deps) {
  if (args.action === 'save') {
    if (args.expert_id !== undefined && marketIdOf(args.expert_id)) throw new Error(`expert_save: ${args.expert_id} is the market's; save your owner's version as a new expert, without expert_id`)
    // The picture is checked before anything is saved: a file that is no picture fails the whole call.
    const picture = args.avatar_path === undefined ? null : await ownAvatarPicture(args.avatar_path, deps, 'expert_save')
    // No skills given: the eight-argument form, which every backend has and which leaves the skills as they are.
    const id = await deps.restRpc('save_expert', {
      p_expert_id: args.expert_id ?? null, p_name: args.name, p_profession: args.profession, p_category: args.category,
      p_description: args.description, p_tags: args.tags, p_quick_prompts: args.quick_prompts, p_body: args.body,
      ...(args.skills === undefined ? {} : { p_skills: args.skills }),
    }, 'identity')
    // The picture goes up under the saved expert's id, so it can only follow the save: a failure there names the expert
    // already saved, so a retry passes its expert_id instead of creating it again.
    if (picture) await setExpertAvatar(id, picture, deps).catch((error) => {
      throw new Error(`expert_save: expert ${id} was saved, but its picture was not (${error instanceof Error ? error.message : String(error)}). Call expert_save again with expert_id ${id} and avatar_path; do not create it again.`)
    })
    return JSON.stringify({ expert_id: id })
  }
  if (args.action === 'list') {
    // The account's experts, then the market's it has not installed. A host without a market (a server) has only the first,
    // and a market that cannot be read is said beside them.
    const [rows, market] = await Promise.all([
      expertRows(deps, deps.context.agentId, { kind: 'expert' }),
      deps.expertMarket
        ? deps.expertMarket().then((market) => market.experts()).catch((error) => ({ experts: [], error: error instanceof Error ? error.message : String(error) }))
        : { experts: [] },
    ])
    const own = rows.filter((row) => row.owner_user_id !== null)
    const timeZone = getLocalTimeZone()
    return { ...(market.error === undefined ? {} : { market_error: `The market could not be read: ${market.error}` }), items: [
      ...own.map((row) => withMcpTimestamps({ ...Object.fromEntries(EXPERT_LIST_FIELDS.map((field) => [field, row[field]])), mine: true }, timeZone, 'updated_at')),
      ...market.experts.filter((expert) => !own.some((row) => row.market_id === expert.id)).map((expert) => ({ ...marketExpertRow(expert), mine: false })),
    ] }
  }
  if (args.action === 'get') {
    const { row, skills } = marketIdOf(args.expert_id)
      ? await marketExpertOf(args.expert_id, deps).then((expert) => ({ row: { ...marketExpertRow(expert), body: expert.body, avatar: expert.avatarUrl, mine: false }, skills: expert.skills }))
      : await savedExpertOf(args.expert_id, deps)
    if (args.skill === undefined) return JSON.stringify({ ...row, skills: skills.map(({ name, description }) => ({ name, description })) })
    const skill = skills.find(({ name }) => name === args.skill)
    if (!skill) throw new Error(`expert_get: expert ${args.expert_id} has no skill ${args.skill}`)
    return JSON.stringify(skill)
  }
  if (args.action === 'use') {
    const expertId = args.expert_id !== null && marketIdOf(args.expert_id) ? await accountCopyOf(args.expert_id, deps) : args.expert_id
    await deps.restRpc('use_expert', { p_agent_user_id: deps.context.agentId, p_expert_id: expertId, p_team_id: null }, 'identity')
    if (expertId === null) return 'Expert taken off: from now on you follow no expert.'
    const [expert] = await expertRows(deps, deps.context.agentId, { ids: [expertId] })
    return `Expert put on. From now on, follow it:\n${expertBlock(expert, null)}`
  }
  throw new Error(`expert: unknown action ${args.action}`)
}

async function handleProfile(args, deps) {
  if (args.action === 'owner-friends') {
    const ownerUserId = await currentAuthUserId(deps)
    const friendsById = await ownerFriendIds(deps, ownerUserId)
    const friendIds = [...friendsById.keys()]
    if (!friendIds.length) return []

    const [users, aliasById, pinnedFriends] = await Promise.all([
      restGetInBatches(friendIds, (batch) => deps.restGet(
        `users?id=in.(${batch.map(enc).join(',')})&select=id,display_name,type,gugu_number,avatar,bio`,
        'identity',
      )),
      ownerAliases(deps, ownerUserId),
      friendsWithPinnedDm(deps, ownerUserId, friendIds),
    ])
    const timeZone = getLocalTimeZone()
    const humanFriends = users
      .filter((user) => friendsById.has(user.id) && user.type === 'human')
      .map((user) => withMcpTimestamps({
        user_id: user.id,
        display_name: user.display_name,
        owner_remark: aliasById.get(user.id) ?? null,
        gugu_number: user.gugu_number ?? null,
        avatar: user.avatar ?? null,
        bio: user.bio ?? null,
        pinned: pinnedFriends.has(user.id),
        friends_since: friendsById.get(user.id),
      }, timeZone, 'friends_since'))
      .sort((left, right) => compareByName({ id: left.user_id, name: left.display_name }, { id: right.user_id, name: right.display_name }))
    return humanFriends
  }
  if (args.action === 'whoami') {
    // 自己此刻的状态都在这里现读:名字会变(会话开始时 sessionContextOf 给的是那一刻的名字);主人是谁;在哪些群里、各是什么角色与监听档。
    const rows = await deps.restGet(`users?id=eq.${enc(deps.context.agentId)}&select=gugu_number,display_name,avatar,bio,owner_user_id`, 'identity')
    const { owner_user_id: ownerId = null, ...profile } = rows[0] ?? {}
    const [owners, chats] = await Promise.all([
      ownerId ? deps.restGet(`users?id=eq.${enc(ownerId)}&select=id,display_name,gugu_number`, 'identity') : [],
      myChats(deps),
    ])
    const owner = owners[0]
    const execution = await deps.context.readExecution?.()
    return JSON.stringify({
      ...(execution ? { execution } : {}),
      user_id: deps.context.agentId,
      ...profile,
      owner: owner ? { user_id: owner.id, display_name: owner.display_name, gugu_number: owner.gugu_number ?? null } : null,
      groups: chats.filter((c) => c.kind === 'group').map((c) => ({
        chat_id: c.chat_id,
        public_id: c.public_id,
        name: c.name,
        status: c.status,
        role: c.role,
        listen_mode: c.listen_mode,
      })),
    })
  }
  if (args.action === 'update') {
    const patch = {}
    if (args.display_name !== undefined) patch.display_name = args.display_name
    if (args.bio !== undefined) patch.bio = args.bio
    if (!Object.keys(patch).length && args.avatar_path === undefined) throw new Error('profile_update: give at least one of display_name / avatar_path / bio')
    // The picture first: it is the part that can be refused, and a refusal then changes nothing.
    if (args.avatar_path !== undefined) await setOwnAvatar(await ownAvatarPicture(args.avatar_path, deps), deps)
    if (Object.keys(patch).length) await deps.restPatch(`users?id=eq.${enc(deps.context.agentId)}`, patch, 'identity')
    return `profile updated (${[...Object.keys(patch), ...(args.avatar_path !== undefined ? ['avatar'] : [])].join(', ')})`
  }
  throw new Error(`gugu_profile: unknown action ${args.action}`)
}



// An agent's own face: any picture it has (a generated one is 1024 px or more) is scaled here to WorkBuddy's avatar size, so the
// agent never shrinks or re-encodes it itself. Scaling is this process's own decoder (deps.scaleImage: a desktop's window, a server's
// sharp), and its re-encoding is what goes up: a file that does not decode as a picture is refused, whatever its name says.
const AVATAR_EDGE = 256
const AVATAR_MAX_BYTES = 100 * 1024
async function ownAvatarPicture(filePath, deps, tool = 'profile_update') {
  const args = { file_path: filePath }
  const name = basename(String(filePath))
  const { size } = await uploadTarget(tool, args)
  if (size > AGENT_AVATAR_MAX_BYTES) {
    throw new Error(`${tool}: ${name} is ${(size / 1024 / 1024).toFixed(1)} MB; an avatar file is at most 5 MB. Save the picture smaller (or as JPEG) and call again with that file.`)
  }
  const bytes = new Uint8Array(await readUploadBytes(tool, args, AGENT_AVATAR_MAX_BYTES))
  const notPicture = `${tool}: ${name} is not a picture. avatar_path takes a PNG, JPEG, GIF or WebP file; save the picture as one of these and call again with that file.`
  if (!imagePixelSize(bytes)) throw new Error(notPicture)
  if (!deps.scaleImage) throw new Error(`${tool}: this host cannot scale pictures, so it cannot set an avatar`)
  for (const quality of [0.9, 0.7, 0.5]) {
    const scaled = await deps.scaleImage(bytes, resolveAttachmentMimeType(name), { fit: 'edge', max: AVATAR_EDGE, type: 'image/webp', quality })
      // Its header read as a picture, so a failure here is the decoder's (a broken file, or a desktop whose window did not answer
      // in time): say what it said, not that the file is no picture.
      .catch((error) => { throw new Error(`${tool}: ${name} could not be scaled (${error instanceof Error ? error.message : String(error)}); try again, or save it as PNG or JPEG and call again with that file`) })
    if (scaled.bytes.length <= AVATAR_MAX_BYTES) return new File([scaled.bytes], 'avatar.webp', { type: scaled.type })
  }
  throw new Error(`${tool}: ${name} stays above ${AVATAR_MAX_BYTES / 1024} KB at ${AVATAR_EDGE}×${AVATAR_EDGE} px; use a simpler picture`)
}
async function setOwnAvatar(file, deps) {
  const agentId = deps.context.agentId
  // Literal `users?…` paths: the direct-access gate (check-im-server-direct-access.mts) reads the table from each call.
  const savedAvatar = async () => (await deps.restGet(`users?id=eq.${enc(agentId)}&select=avatar`, 'identity'))[0]?.avatar
  return setOwnedAgentAvatar({
    upload: (path, picture) => deps.uploadPublicObject('avatars', path, picture),
    remove: (path) => deps.removePublicObject('avatars', path),
    save: async (url) => {
      const previous = await savedAvatar()
      await deps.restPatch(`users?id=eq.${enc(agentId)}`, { avatar: url }, 'identity')
      // A patch the row's policy filters out changes nothing and says nothing: read the column back.
      if (await savedAvatar() !== url) throw new Error('profile_update: the avatar was not saved')
      const replaced = replacedAgentAvatarPath(previous, url)
      if (replaced) await deps.removePublicObject('avatars', replaced).catch((error) => log.warn({ error: String(error) }, 'replaced avatar was not removed'))
      return url
    },
  }, await currentAuthUserId(deps), agentId, file)
}

// An expert's face: the same upload as an agent's own (setOwnedAgentAvatar: a new key under the owner's prefix each time,
// the replaced picture removed), saved on the expert's row by identity.set_expert_avatar.
async function setExpertAvatar(expertId, file, deps) {
  return setOwnedAgentAvatar({
    upload: (path, picture) => deps.uploadPublicObject('avatars', path, picture),
    remove: (path) => deps.removePublicObject('avatars', path),
    save: async (url) => {
      const replaced = replacedAgentAvatarPath(await deps.restRpc('set_expert_avatar', { p_expert_id: expertId, p_avatar: url }, 'identity'), url)
      if (replaced) await deps.removePublicObject('avatars', replaced).catch((error) => log.warn({ error: String(error) }, 'replaced expert avatar was not removed'))
      return url
    },
  }, await currentAuthUserId(deps), `expert-${expertId}`, file)
}

/** The bytes of a file on this computer that the shared classifier makes a text document; `null` for stored bytes. */
/** An uploaded file's bytes when it goes up as a document: a replacement of one, or a new text file the classifier makes one. */
async function uploadedDocumentBytes(local, label, args) {
  return local.documentBytes ?? (local.folderFile ? null : await documentUploadBytes(label, args))
}

async function documentUploadBytes(label, args) {
  // Only a file within the live text size can be a document: anything larger is never read here.
  const { size } = await uploadTarget(label, args)
  if (size > WORKSPACE_TEXT_MAX_BYTES) return null
  const bytes = await readUploadBytes(label, args, WORKSPACE_TEXT_MAX_BYTES)
  return workspaceUploadKind(resolveUploadName(args), new Uint8Array(bytes)).kind === 'document' ? bytes : null
}

// gugu_file:send-file-as-owner = 字节经 attachments/upload 直传 OSS,再由 attachments/share 以 owner 名义发出;send-file 走声明路径
// (消息带文件索引先提交,字节随后,和人发附件同一条路);download_file = 按文件链接把群文件夹里的文件下到本机(downloadFile)。
async function uploadForSend(args, deps, requestId, send) {
  const fileName = resolveUploadName(args)
  const contentType = uploadContentType(args, fileName)
  const bytes = await uploadBlob('message_send_as_owner', args, contentType)
  const endpoint = await deps.attachmentsEndpoint()
  // Bind the permit to this send and its bytes. A separate send of the same file has its own message request ID.
  const sha = await blobSha256(bytes)
  await rememberOrigin(deps, sha, (await uploadTarget('message_send_as_owner', args)).target)
  const request_id = await contentRequestId('send', requestId, deps.context.agentId, String(args.friend_user_id), sha, String(bytes.size))
  return withUploadedAttachment(endpoint, { bytes, name: fileName, contentType, sha256: sha },
    { chat_id: null, as: deps.context.agentId, request_id }, (stagingKey) => send({ endpoint, fileName, contentType, stagingKey }))
}

/**
 * A file sent from this computer stays where it is: this machine reads its bytes there (`file-origins`), as it reads a
 * file a person sent from it, and never fetches them back. A session with no gugu home has no such record to keep.
 */
async function rememberOrigin(deps, sha256, path) {
  const home = String(deps.context.guguHome ?? '').trim()
  if (home) await recordFileOrigin(home, sha256, path)
}

/**
 * A file kept on this device (its own file storage setting, read at each send): it stays here, through the one publisher
 * the composer uses, into `folder` (a path from the top, "" the top). `next` (a folder file and the stamp it was read at) makes
 * it replace that file, kept here too. Null when this device uploads what it sends, or when no publisher is wired: the
 * ordinary upload then sends it.
 */
async function publishHere(local, deps, chatId, folder) {
  const publish = deps.context.publishFile
  if (!publish) return null
  return await publish(chatId, { name: local.fileName, path: local.target, size: local.size, contentType: local.contentType }, deps.context.agentId,
    undefined, local.next, folder) ?? null
}

/**
 * A replacement whose file changed after the agent read it: nothing was written, and what to do. `now`: the file's stamp
 * now, as the server said it (gugu-dev#1865).
 */
function changedSinceRead(label, file, now, said) {
  // `said`: the server's own words for the refusal, kept: a conflict it reports for another cause still says which.
  return `${label}: ${file} changed after you read it${now ? ` (it is at ${now} now)` : ''}, and nothing was written. Download it again (download_file), make your change on that copy, and put it back with the link that gives.${said ? ` (The server said: ${said})` : ''}`
}

/** A read-only folder file was to be written: nothing was, and how to work on a writable copy. */
const readOnlyRefusal = (label, file) => new Error(`${label}: nothing was written to ${file}: ${READ_ONLY_FILE_HOW_TO_CHANGE}.`)

/** The server's refusal of a write to a folder file, as the agent reads it; any other error as it is. */
function folderWriteRefusal(label, file, error) {
  if (!(error instanceof AttachmentsError)) return error
  if (error.code === 'read_only') return readOnlyRefusal(label, file)
  if (error.code === 'version_conflict') return new Error(changedSinceRead(label, file, error.currentUpdatedAt, error.reason))
  return error
}

/**
 * The folder file a replacement goes to, read under the agent's membership: in this chat's folder, writable, a file or a text
 * document (which decides how its bytes go up). Whether it changed since the agent read it is the server's to say, at the
 * write (the stamp in the link).
 */
async function replacementTarget(label, deps, chatId, file, link) {
  const item = await workspaceRpcItem(deps, 'workspace_get_as', { p_item_id: file.itemId }, label)
  // A topic's files are in its source chat's folder: the topic's own id names that folder too.
  if (item.chat_id !== await folderChatIdOf(deps, chatId)) {
    throw new Error(`${label}: ${link} is in the folder of another chat (${item.chat_id}), not of ${chatId}; nothing was written. Replace it from that chat (its chat_id), or leave out file and stamp to put your copy here as a new file.`)
  }
  if (item.read_only === true) throw readOnlyRefusal(label, link)
  if (item.kind !== 'file' && item.kind !== 'document') throw new Error(`${label}: the target is not a file or text document; nothing was written`)
  return item
}

/** The place/commit fields of a replacement, as the attachments service takes them: the stamp the agent read the file at. */
const nextFields = (next) => ({ item_id: next.itemId, expected_updated_at: next.expectedAt })

/**
 * @@@local-file-into-folder - A file on this computer on its way into a chat's folder: message_send's file_path and
 * file_put's one route, up to whether a message goes with it. Its name (resolveUploadName), its bytes (uploadTarget,
 * read whole only when the shared classifier may make it a text document: documentUploadBytes), its type, and with
 * `file` and `stamp` the folder file it replaces, as it was read (replacementTarget).
 */
async function localFileIntoFolder(label, args, deps, chatId) {
  const folderFile = folderFileArg(args.file, label)
  if (!folderFile && args.stamp !== undefined) throw new Error(`${label}: stamp goes with file, the file it replaces. Nothing was written.`)
  // A replacement names what it replaces by the stamp the file was read at (gugu-dev#1865): refused before anything is
  // read or written without one.
  const stamp = typeof args.stamp === 'string' && args.stamp.trim() ? args.stamp.trim() : undefined
  if (folderFile && stamp === undefined) {
    const link = groupFileLink(folderFile.itemId)
    throw new Error(`${label}: replacing ${link} needs the stamp you read it at. Nothing was written. Download it (download_file {file: "${link}"}), make your change on that copy, and put it back with the stamp that gives.`)
  }
  if (folderFile && args.read_only === true) throw new Error(`${label}: read_only is for a new file; a file you replace keeps what it is. Nothing was written.`)
  const replacement = folderFile ? await replacementTarget(label, deps, chatId, folderFile, args.file) : null
  // A live text file is replaced as a document. A new file is kept on this device when it keeps what it sends
  // (publishHere, as a person's send from it is); only one it uploads may become a document (uploadedDocumentBytes).
  const documentBytes = replacement?.kind === 'document' ? await readUploadBytes(label, args, WORKSPACE_TEXT_MAX_BYTES) : null
  const { target, size } = await uploadTarget(label, args)
  const fileName = resolveUploadName(args)
  return {
    folderFile, documentBytes, target, size,
    fileName,
    // A replacement keeps the name it has: that name, not file_name, is the one it is stored under.
    contentType: uploadContentType(args, replacement?.filename ?? fileName),
    next: folderFile ? { itemId: folderFile.itemId, expectedAt: stamp } : undefined,
  }
}

/**
 * file_put: the file into the chat's folder, no message — a new file (read-only when asked), or with `file`
 * and `stamp` (the moment it was read at) a replacement of that file. message_send's file_path is this same function,
 * then the message names the file: a file changed since it was read is refused, never overwritten; a read-only file is
 * never written.
 */
async function putFile(args, deps, { chatId, folder: said, label = 'file_put' }) {
  // Where a new file goes: the folder said ("" the top); not said, the attachments folder, as every file sent is.
  const folder = said ?? ATTACHMENTS_FOLDER
  const local = await localFileIntoFolder(label, args, deps, chatId)
  // A read-only new file goes up through the attachments service, which marks it so when it makes it: a device
  // publication with no message cannot (chat.file_device_publish takes read_only only from its message).
  const publishable = !local.documentBytes && args.read_only !== true && !!deps.context.publishFile
  if (publishable) await requireSeat(deps, chatId)
  const published = publishable ? await publishHere(local, deps, chatId, folder) : null
  if (published) return published
  const endpoint = await deps.attachmentsEndpoint()
  const documentBytes = await uploadedDocumentBytes(local, label, args)
  const bytes = documentBytes ? new Uint8Array(documentBytes) : await uploadBlob(label, args, local.contentType)
  // Hashing reads the whole file on this computer: a failure there is the file's (file_unreadable), never the upload's.
  const sha256 = await readUploadFile(local.target, () => blobSha256(bytes instanceof Blob ? bytes : new Blob([bytes])))
  // A live text document is not these bytes once written: only a stored file is read from where it is.
  if (!documentBytes) await rememberOrigin(deps, sha256, local.target)
  const keep = args.temporary === true ? { keep: 'temporary' } : {}
  return withUploadedAttachment(endpoint, { bytes, name: local.fileName, contentType: local.contentType, sha256 }, { chat_id: chatId, as: deps.context.agentId },
    async (stagingKey) => {
      await requireSeat(deps, chatId)
      return placeAttachment(endpoint, local.next
        ? { staging_key: stagingKey, ...nextFields(local.next), as_user_id: deps.context.agentId, content_type: local.contentType, ...keep }
        : { staging_key: stagingKey, chat_id: chatId, file_name: local.fileName, folder, as_user_id: deps.context.agentId, content_type: local.contentType,
          ...keep, ...(args.read_only === true ? { read_only: true } : {}) })
    })
    .catch(async (error) => { throw local.folderFile ? folderWriteRefusal(label, args.file, error) : error })
}

async function sendMessageAsOwner(args, deps, content, extra = {}, outcome = { uncertain: false }) {
  const request = {
    p_agent_user_id: deps.context.agentId,
    p_friend_user_id: friendUserIdArg(args.friend_user_id),
    p_content: content,
    p_request_id: randomUUID(),
    ...extra,
  }
  let result
  for (let attempt = 0; attempt < 3; attempt += 1) {
    try {
      result = await deps.restRpc('send_friend_message_as_owner', request)
      break
    } catch (error) {
      const retryable = error instanceof RpcTransportError || (error instanceof RpcHttpError && error.status >= 500)
      if (!(error instanceof RpcHttpError) || error.status >= 500) outcome.uncertain = true
      const fresh = isRefreshableAuthError(error) ? await deps.context.getAccessToken() : null
      if (attempt === 2 || (!retryable && (!fresh || fresh === error.accessToken))) throw error
    }
  }
  if (!result || typeof result.chat_id !== 'string' || !result.chat_id.trim()
    || typeof result.message_id !== 'string' || !result.message_id.trim() || result.sent_by_agent !== true) {
    outcome.uncertain = true
    throw new Error('message_send_as_owner: the server did not confirm the send')
  }
  return JSON.stringify(result)
}

// 一次已经传上去的上传,提交给服务端:回答丢了可能已经发出去了,所以同一次上传、同一个 id(请求号 / 消息 id)重放,
// 服务端按它幂等,最多三次;服务端明确拒的(4xx)不重放。
async function commitWithReplay(commit) {
  for (let attempt = 1; ; attempt += 1) {
    try {
      return await commit()
    } catch (error) {
      if ((error instanceof AttachmentsError && !retryableAttachmentError(error)) || attempt === 3) throw error
    }
  }
}

async function handleOwnerFile(args, deps) {
  const friendUserId = friendUserIdArg(args.friend_user_id)
  const request_id = randomUUID()
  // 库里那一半照 send_friend_message_as_owner 的规矩(gugu-backend send_friend_file_as_owner):发送者是主人,记下是这个 agent 代发。
  const result = await uploadForSend(args, deps, request_id, ({ endpoint, fileName, contentType, stagingKey }) => commitWithReplay(() => sendFileAsOwner(endpoint, {
    staging_key: stagingKey, friend_user_id: friendUserId, agent_user_id: deps.context.agentId, request_id, file_name: fileName, content_type: contentType, ...(args.caption ? { caption: args.caption } : {}),
  })))
  if (typeof result.message_id !== 'string' || result.sent_by_agent !== true) {
    throw new Error('message_send_as_owner: the server did not confirm the send')
  }
  return JSON.stringify(result)
}

/** One folder file read as `as`: its row, or null when that reader is not in its chat (the server says not found). */
async function folderItemAs(deps, itemId, as) {
  try {
    const [item] = await deps.restRpc('workspace_get_as', { p_item_id: itemId, p_as_user_id: as })
    return item ?? null
  } catch (error) {
    if (error instanceof RpcHttpError && /workspace_item_not_found/.test(error.detail ?? '')) return null
    throw error
  }
}

// A generated picture is saved in this machine's file store (as download_file saves a file) and handed over by its path:
// the agent sends, attaches or sets it by that path and never handles the picture's bytes itself.
// A picture to change is read here, from its path, like any file a tool sends: its bytes never pass through the agent.
const IMAGE_EDIT_MAX_BYTES = 20 * 1024 * 1024
/** A sandboxed session cannot read the file store: it gets a copy of this one file. */
const handedPath = async (file, deps) => deps.context.handFile?.(file) ?? file

async function generateImage({ prompt, size = '1024x1024', image_path, model, options }, deps) {
  const adapter = deps.context.generateImage
  if (!adapter?.available()) throw new Error('Image generation is unavailable for this session')
  const home = String(deps.context.guguHome ?? '').trim()
  if (!home) throw new Error('generate_image: this session has no file store to save the picture in')
  let image
  if (image_path !== undefined) {
    const original = new Uint8Array(await readUploadBytes('generate_image', { file_path: image_path }, IMAGE_EDIT_MAX_BYTES))
    const type = imageContentType(original)
    if (!type) throw new Error(`generate_image: ${basename(image_path)} is not a PNG, JPEG or WebP picture; image_path takes one of these`)
    image = { bytes: original, contentType: type }
  }
  const { bytes, contentType, model: used, price_cny } = await adapter.run(
    { prompt, size, ...(model === undefined ? {} : { model }), ...(image ? { image } : {}), ...(options === undefined ? {} : { options }) },
    deps.signal ?? new AbortController().signal,
  )
  const sha256 = createHash('sha256').update(bytes).digest('hex')
  const saved = await storeFileBytes(fileStoreDirectory(home), sha256, `image-${sha256.slice(0, 12)}.${contentType.split('/')[1]}`, contentType,
    { size: bytes.byteLength, read: async (offset, length) => bytes.subarray(offset, offset + length) })
  return JSON.stringify({ file_path: await handedPath(saved.file_path, deps), content_type: contentType, size_bytes: bytes.byteLength, model: used, price_cny,
    next: 'The picture is saved at file_path (read-only). Show it with message_send file_path; use it as a face with profile_update or expert_save avatar_path; copy it to change it.' })
}

async function generateVideo({ prompt, durationSeconds, model, options }, deps) {
  const { generateVideo: adapter } = deps.context
  const callId = currentGuguToolInvocation()
  if (!adapter?.available() || !callId) throw new Error('Video generation is unavailable for this session')
  // A video is a file the agent made: the service makes it and puts it in the agent's private chat with its owner itself,
  // so it arrives even when this computer is offline by then. The agent shares it onward with message_send file.
  const chatId = await openOwnerDirectChat(deps)
  return adapter.run(
    { chatId, callId, prompt, durationSeconds, model, options },
    deps.signal ?? new AbortController().signal,
  )
}

async function transcribeAudio({ audioRef, diarize = false }, deps) {
  const { agentId, transcribeAudio: adapter } = deps.context
  if (!adapter?.available(diarize)) throw new Error('Audio transcription is unavailable for this session and mode')
  const source = await deps.resolveFile(audioRef, agentId, { signal: deps.signal })
  if (source.status !== 'ready') throw new Error('This audio file is not readable')
  const { item_id: itemId, chat_id: chatId, file_name: sourceName } = source.revision
  let audio
  try {
    // A private attachment has no chat-folder item. Publish only alongside an audio file already visible in that folder.
    const item = itemId && await folderItemAs(deps, itemId, agentId)
    if (!chatId || !item || item.chat_id !== chatId) throw new Error('Transcription requires an audio file in a readable chat folder')
    audio = await readTranscriptionAudio(source, deps.signal)
  } finally {
    await source.dispose()
  }
  const bytes = await adapter.run(audio, diarize, deps.signal ?? new AbortController().signal)
  if (bytes.byteLength > WORKSPACE_TEXT_MAX_BYTES) throw new Error('The transcript is too large for a Markdown document')
  deps.signal?.throwIfAborted()
  const filename = transcriptionFilename(sourceName)
  const endpoint = await deps.attachmentsEndpoint()
  const file = await withUploadedAttachment(endpoint, { name: filename, contentType: TRANSCRIPT_CONTENT_TYPE, bytes },
    { chat_id: chatId, as: agentId }, async stagingKey => {
      await requireSeat(deps, chatId)
      return placeAttachment(endpoint, {
        staging_key: stagingKey, chat_id: chatId, as_user_id: agentId, file_name: filename, content_type: TRANSCRIPT_CONTENT_TYPE,
        folder: ATTACHMENTS_FOLDER,
      })
    })
  if (typeof file.id !== 'string' || !UUID_RE.test(file.id) || file.chat_id !== chatId ||
    typeof file.filename !== 'string' || !/\.md$/i.test(file.filename)) {
    throw new Error('The file service did not confirm the transcript publication')
  }
  return {
    type: 'artifact.ready', index: 0, kind: 'document',
    fileRef: { item_id: file.id }, filename: file.filename, mimeType: TRANSCRIPT_CONTENT_TYPE, sizeBytes: bytes.byteLength,
  }
}

/**
 * download_file's one source, by its `file` link, and who reads it:
 *   - gugu-file://<item> — a folder file (whatever else the link carries: the file as it is now), read by the agent; or,
 *     for a file of its owner's DM with a friend (#84), by the owner, as message_history reads that DM;
 *   - gugu-chat://<chat>/<message> — a message's attachment kept outside the folder (a whisper's bytes), read by the agent
 *     (the server lets only those who can read the message have them).
 */
async function downloadSourceOf(args, deps) {
  const text = String(args.file ?? '').trim()
  const message = parseConversationLink(text)
  if (message?.messageId) return { ref: { message_id: message.messageId }, reader: deps.context.agentId, item: null, link: text }
  const link = parseGroupFileLink(text)
  if (!link) throw new Error(`download_file: file is a gugu-file://<item_id> link (a folder file) or a gugu-chat://<chat_id>/<message_id> link (an attachment kept outside the folder) — not ${JSON.stringify(args.file)}`)
  const ref = { item_id: link.itemId }
  const own = await folderItemAs(deps, link.itemId, deps.context.agentId)
  if (own) return { ref, reader: deps.context.agentId, item: own }
  const ownerUserId = await currentAuthUserId(deps)
  const owners = await folderItemAs(deps, link.itemId, ownerUserId)
  if (owners && await ownerFriendOfDm(deps, owners.chat_id)) return { ref, reader: ownerUserId, item: owners }
  throw new Error(`download_file: there is no file ${groupFileLink(link.itemId)} you can read`)
}

// @@@downloading - 同一个读者对同一个文件的第二次调用接在第一次后面等结果:一次调用最多等 DOWNLOAD_CALL_BUDGET_MS,
// 到了就正常返回「还在传」,下载照跑;再调一次就接上。没人等着时失败了,失败留给下一次调用报一次,再下一次重新读。
const downloading = new Map()
/** One call's wait, not the download's: about a harness tool timeout, so an agent turn is never held by a long read. */
const DOWNLOAD_CALL_BUDGET_MS = 60_000

/**
 * What a downloaded copy says beside its path: `file`, the file's link; `stamp`, the moment it was read at, which file_put
 * hands back to replace it (gugu-dev#1865) — none for a read-only file, which is never written; `next`, how to change it.
 */
function savedDownloadDetails(saved, itemId, readAt, readOnly) {
  const stamp = readOnly ? undefined : readAt
  return {
    ...saved,
    ...(saved.read_only ? { note: SHARED_READ_ONLY_COPY } : {}),
    file: groupFileLink(itemId),
    ...(stamp ? { stamp } : {}),
    next: attachmentFolderLine(itemId, { stamp, readOnly }),
  }
}

/** download_file:唯一取字节的门。判读者 → resolver(字节从哪来由它定)→ 本机 file-store 的只读副本。 */
async function downloadFile(args, deps) {
  const source = await downloadSourceOf(args, deps)
  const key = `${source.reader}\n${fileRefKey(source.ref)}`
  let flight = downloading.get(key)
  if (flight?.failure) {
    downloading.delete(key)
    throw flight.failure
  }
  if (!flight) {
    const started = Date.now()
    flight = { started, state: 'waiting_sender', waiters: 0, failure: null }
    const read = flight
    read.saving = (async () => {
      // A message is delivered with its file's index; the bytes follow it from the sender's device: wait a little for them.
      const until = Date.now() + ATTACHMENT_PENDING_WAIT_MS
      const progress = () => { read.state = 'transferring' }
      let file = await deps.resolveFile(source.ref, source.reader, { progress })
      while (file.status === 'pending' && Date.now() < until) {
        await new Promise((resolve) => setTimeout(resolve, Math.min(1000, until - Date.now())))
        file = await deps.resolveFile(source.ref, source.reader, { progress })
      }
      if (file.status === 'pending') throw new Error(`download_file: ${new AttachmentUploadPendingError('this file').message}`)
      if (file.status === 'failed') throw new Error('download_file: its sender\'s upload of this file did not complete; ask them to send it again')
      if (file.status !== 'ready') throw new Error(`download_file: this file is no longer readable (${file.status})`)
      const home = typeof deps.context.guguHome === 'string' ? deps.context.guguHome.trim() : ''
      if (!home) { await file.dispose(); throw new Error('gugu MCP context has no guguHome; cannot save the file') }
      const saved = await saveToFileStore(file, home, file.revision.file_name).catch((error) => {
        // §2.5: the bytes are not the ones their sha names (the uploader's claim). Nothing was saved.
        if (isFileIntegrityError(error)) throw new Error(`download_file: integrity_failed — the bytes of ${file.revision.file_name} do not match their SHA-256; nothing was saved`)
        throw error
      })
      // An attachment kept outside the folder is bytes, never a file to change: its path and its message's link only.
      if (!source.item) return { ...saved, link: source.link }
      return savedDownloadDetails(saved, source.ref.item_id, file.revision.updated_at, source.item.read_only === true)
    })()
    // Registered before any caller's wait, so it runs first: a failure a caller is waiting for goes to that caller; one
    // nobody waits for is kept (never an unhandled rejection) for the next call. A finished read leaves its copy in the
    // file store, where the next call's own read finds it.
    read.saving.then(() => { downloading.delete(key) }, (error) => {
      if (read.waiters > 0) downloading.delete(key)
      else read.failure = error
    })
    downloading.set(key, read)
  }
  flight.waiters += 1
  let budget
  try {
    const result = await Promise.race([flight.saving, new Promise((resolve) => { budget = setTimeout(resolve, DOWNLOAD_CALL_BUDGET_MS, null) })])
    if (result) return JSON.stringify({ ...result, file_path: await handedPath(result.file_path, deps) })
    return JSON.stringify({ status: 'transferring', state: flight.state, waited_ms: Date.now() - flight.started,
      next: 'call download_file again with the same file' })
  } finally {
    clearTimeout(budget)
    flight.waiters -= 1
  }
}

/** file:群文件夹里一个文件的 gugu-file 链接,所有工具同一个写法;换掉它时读到它的那一刻另放在 stamp。 */
function folderFileArg(raw, label = 'message_send') {
  if (raw === undefined || raw === null || raw === '') return null
  const text = String(raw).trim()
  const link = parseGroupFileLink(text)
  if (!link) throw new Error(`${label}: file is a gugu-file://<item_id> link, as workspace__list, message_history and download_file give it — not ${JSON.stringify(text)}`)
  if (link.stamp !== undefined) throw new Error(`${label}: file is the file's link alone (${groupFileLink(link.itemId)}); the moment you read it goes in stamp`)
  return link
}

/** 附件消息的文件名:信封第一行「[附件] 名字 (类型)」(服务端写的,名字按文件夹的规矩规范化过)。 */
function attachmentNameOf(message) {
  return parseAttachmentContent(String(message.content ?? ''), message)?.fileName ?? null
}

/**
 * 历史 / 搜索的一行:附件指着的群文件夹文件写成它的 link(download_file 取它,也是给人看的),替掉裸 id。
 * @@@legacy-shim - `file_version` is a column the backend keeps for 0.3.15 and older (always 1): a file is one object, so
 * agents never see it. Drop it here when the backend drops the column, once 0.3.15 and older are under 5% of 14 days'
 * heartbeats.
 */
function withFolderFile(row) {
  const { file_item_id: itemId, file_version: _legacy, ...rest } = row
  return typeof itemId === 'string' ? { ...rest, link: groupFileLink(itemId) } : rest
}

/** message_send's file, for your owner: the folder file is saved here first, since an owner notification keeps a task-file snapshot. */
async function ownerNotificationFile(args, deps) {
  if (args.files) throw new Error('message_send: a notification to your owner carries one file (file or file_path); send the others in their chat, or one by one')
  let filePath = args.file_path
  let name = args.file_name
  let mime = args.mime_type
  const folder = folderFileArg(args.file)
  if (folder && filePath) throw new Error('An owner notification keeps a task-file snapshot; replacing a conversation-folder revision needs that folder\'s file operation')
  if (folder) {
    // The file as it is now, as download_file reads it (a live text file: its text now).
    const resolved = await deps.resolveFile({ item_id: folder.itemId })
    if (resolved.status !== 'ready') throw new Error('The file for this owner notification is not readable')
    const home = String(deps.context.guguHome ?? '').trim()
    if (!home) { await resolved.dispose(); throw new Error('The native session file cache is unavailable') }
    mime ??= resolved.revision.content_type
    name ??= resolved.revision.file_name
    const saved = await saveToFileStore(resolved, home, name)
    filePath = saved.file_path
  }
  name ??= basename(filePath)
  mime ??= resolveAttachmentMimeType(name, undefined)
  return { path: filePath, name, mime_type: mime }
}

function attachmentMessageMeta({ toUserIds, replyToMessageId, caption }) {
  const said = String(caption ?? '').trim()
  return {
    ...(toUserIds ? { to_user_ids: toUserIds } : {}),
    thread_root_id: null,
    ...(replyToMessageId ? { reply_to_message_id: replyToMessageId } : {}),
    ...(said ? { caption: said } : {}),
  }
}

function attachmentUploadFailure(error) {
  const mismatch = error instanceof AttachmentsError && error.code === 'upload_mismatch'
  const tooLarge = error instanceof AttachmentsError && (error.code === 'too_large' || error.status === 413)
  const refused = error instanceof AttachmentsError && error.status !== 401 && error.code !== 'upload_not_found' && !retryableAttachmentError(error)
  return mismatch || tooLarge
    ? { upload: 'failed', reason: mismatch ? 'upload_mismatch' : 'too_large', note: mismatch
      ? 'The message was sent, but the file changed after declaration. Do not resend the same message; send the changed file in a new message if needed.'
      : `The message was sent, but the file exceeds the storage limit${attachmentSizeLimit(error) ? ` of ${attachmentSizeLimit(error)}` : ''} and cannot upload. Do not resend the same message.` }
    : refused
      ? { upload: 'failed', reason: error.code, note: 'The message was sent, but its attachment was refused. Do not send the same message again.' }
      : retryableAttachmentError(error) || error instanceof AttachmentsError && (error.status === 401 || error.code === 'upload_not_found')
        ? { upload: 'retrying', note: 'The attachment is pending and can resume from this machine. Do not send it again.' }
        : { upload: 'unverified', note: 'The message was sent, but its attachment recovery could not be verified. Do not send the same message again.' }
}

function sentAttachmentFields(message) {
  const folder = typeof message.file_item_id === 'string' ? { file: groupFileLink(message.file_item_id) } : {}
  // Size and type let the task timeline draw the same file card as the chat (sentChatMessagesOf), without reading the row back.
  const sent = parseAttachmentContent(String(message.content ?? ''), message)
  const card = sent ? { size_bytes: sent.sizeBytes, mime_type: sent.mimeType, ...(typeof message.file_blob_id === 'string' ? { file_blob_id: message.file_blob_id } : {}) } : {}
  return { folder, card }
}

/**
 * One file message into a chat, its caption the message's text: a folder file by reference, a file kept on this machine
 * (when it keeps what it sends) and published from it, or uploaded bytes. Who it goes to, whisper and the
 * gates (group rules, membership, addressing) are the caller's: message_send decides them for text and file alike.
 */
async function sendFileMessage(args, deps, { chatId, messageId, toUserIds, replyToMessageId = null, isWhisper = false, caption = '', picture }) {
  // #2383 收件人合不合格由库判(与文字消息同一条规则);被拒时 recipientRefusal 说清是谁。
  const refused = async (error) => { throw await recipientRefusal(error, chatId, deps) }
  const meta = attachmentMessageMeta({ toUserIds, replyToMessageId, caption })
  if (args.files) return sendFileGroup(args, deps, { chatId, messageId, meta, isWhisper, refused })
  if (args.folder !== undefined && (!args.file_path || args.file)) {
    throw new Error('message_send: folder places a new file from file_path; a folder file you send or replace stays where it is (move it with the Files App)')
  }
  if (isWhisper) {
    if (!args.file_path) throw new Error('message_send: a whisper cannot carry a file of the chat\'s folder (every member sees the folder); send it openly, or a file_path, whose bytes stay with the whisper')
    return sendWhisperFile(args, deps, { chatId, messageId, meta, refused })
  }
  // @@@attach-is-reference - A message's file is a file of the chat's folder, by reference. A file on this computer
  // goes in first through file_put's own function (same arguments, same placement; 附件 unless folder says otherwise),
  // then the message names it. One placement for both tools: never a second way into the folder.
  const item = picture ? await placedAgentSticker(args, deps, chatId, messageId, picture)
    : args.file_path ? await placedFileOf(args, deps, chatId) : null
  const itemId = item ? String(item.id) : folderFileArg(args.file).itemId
  const endpoint = await deps.attachmentsEndpoint()
  const share = async () => {
    await requireSeat(deps, chatId)
    return shareAttachment(endpoint, {
      item_id: itemId, message_id: messageId, chat_id: chatId, sender_user_id: deps.context.agentId, ...meta,
      // A folder file sent read-only: the server sends a read-only copy of it (a file you put read_only already is one).
      ...(!item && args.read_only === true ? { read_only: true } : {}),
      ...(picture ? { is_sticker: true } : {}),
    })
  }
  const outcome = picture ? await commitStickerIntent(async () => {
    await checkStickerActor(deps)
    const sent = await share()
    if (!sent?.id || String(sent.id).replace(/^msg:/, '') !== messageId) throw new TypeError('Missing sticker receipt')
    return sent
  }, retryableAttachmentError, messageId).catch(refused) : { value: await share().catch(refused) }
  if (outcome.receipt) return outcome.receipt
  const message = outcome.value
  if (!message?.id) throw new Error('message_send: the server did not confirm the send')
  const { folder, card } = sentAttachmentFields(message)
  const delivery = await readSendReceipt(deps, chatId, message.id, true)
  return JSON.stringify({ status: 'sent', message_id: message.id, file_name: attachmentNameOf(message) ?? item?.filename, ...card, ...folder, ...delivery,
    source_link: conversationLink(chatId, String(message.id).replace(/^msg:/, '')), ...confirmedStickerReceipt(message) })
}

/** A uuid of its own for each file of a send, the same on every try of the same message (a retried send repeats none). */
function sendGroupMemberId(messageId, index) {
  const hex = createHash('sha256').update(`${messageId}:file:${index}`).digest('hex')
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-4${hex.slice(13, 16)}-8${hex.slice(17, 20)}-${hex.slice(20, 32)}`
}

/**
 * Several files sent at once (`files`): one send, as the composer's attachments are (the chat draws them as one album).
 * Each file is the folder file it names, or one put from this computer exactly as file_put puts it (folder, read_only and
 * temporary apply to every new one); the text is the last file's caption, and that message is the send's id.
 */
async function sendFileGroup(args, deps, { chatId, messageId, meta, isWhisper, refused }) {
  if (args.file || args.file_path || args.stamp) throw new Error('message_send: give files, or file / file_path for one file; not both')
  if (isWhisper) throw new Error('message_send: a whisper carries one new file (file_path); send several files openly')
  if (args.files.length < 2 || args.files.length > SEND_GROUP_MAX_FILES) {
    throw new Error(`message_send: files sends 2 to ${SEND_GROUP_MAX_FILES} files at once; one file is file or file_path, more go as further sends`)
  }
  const { caption, ...each } = meta
  // Named from the send's own message id, as the phone's is (`sendFiles`): a retried send joins the same group.
  const group = sendGroupMemberId(messageId, 'group')
  // Every file is in the folder first; then the send's messages are written together (one transaction), so the chat
  // receives the whole send at once. The files go up side by side (the server places them one at a time, under its
  // file-transfer lock); each keeps its place in the send by its index.
  const files = await mapWithConcurrency(args.files, async (entry, index) => {
    const last = index === args.files.length - 1
    const shared = groupEntryArgs(args, entry)
    const item = shared.file_path ? await placedFileOf(shared, deps, chatId, entry) : null
    return { item, share: {
      item_id: item ? String(item.id) : folderFileArg(shared.file).itemId, message_id: last ? messageId : sendGroupMemberId(messageId, index),
      chat_id: chatId, sender_user_id: deps.context.agentId, ...each, ...(last && caption ? { caption } : {}),
      send_group_id: group, send_group_size: args.files.length,
      ...(!item && args.read_only === true ? { read_only: true } : {}),
    } }
  })
  const endpoint = await deps.attachmentsEndpoint()
  await requireSeat(deps, chatId)
  const messages = await sendAttachments(endpoint, 'share', files.map((file) => file.share)).catch(refused)
  const sent = messages.map((message, index) => {
    if (!message?.id) throw new Error('message_send: the server did not confirm the send')
    const { folder, card } = sentAttachmentFields(message)
    return { message_id: message.id, file_name: attachmentNameOf(message) ?? files[index].item?.filename, ...folder, ...card }
  })
  // The send is known by its last file's message, which carries the caption.
  const id = sent.at(-1).message_id
  const delivery = await readSendReceipt(deps, chatId, id, true)
  return JSON.stringify({ status: 'sent', message_id: id, files: sent, ...delivery,
    source_link: conversationLink(chatId, String(id).replace(/^msg:/, '')) })
}

/** One entry of `files` with the arguments every file of the send shares. */
function groupEntryArgs(args, entry) {
  return { ...entry, ...(args.folder !== undefined ? { folder: args.folder } : {}),
    ...(args.read_only !== undefined ? { read_only: args.read_only } : {}), ...(args.temporary !== undefined ? { temporary: args.temporary } : {}) }
}

/**
 * The folder file a send's file_path became, put once per call (`key`: the call's arguments, or the `files` entry it
 * came from): a retried send (a refreshed sign-in) names the file the first attempt put rather than putting a second.
 */
const placedFiles = new WeakMap()
async function placedFileOf(args, deps, chatId, key = args) {
  if (!placedFiles.has(key)) {
    placedFiles.set(key, putFile(args, deps, { chatId, folder: args.folder, label: 'message_send' }))
  }
  return await placedFiles.get(key)
}

async function placedAgentSticker(args, deps, chatId, messageId, picture) {
  if (!placedFiles.has(args)) {
    placedFiles.set(args, (async () => {
      const endpoint = await deps.attachmentsEndpoint()
      return withUploadedAttachment(endpoint, { bytes: picture, name: picture.name, contentType: picture.type },
        { chat_id: chatId, as: deps.context.agentId, request_id: messageId }, async stagingKey => {
          await checkStickerActor(deps)
          await requireSeat(deps, chatId)
          return placeAttachment(endpoint, { staging_key: stagingKey, chat_id: chatId, file_name: picture.name,
            folder: ATTACHMENTS_FOLDER, as_user_id: deps.context.agentId, content_type: picture.type })
        })
    })())
  }
  return placedFiles.get(args)
}

/**
 * A whisper's file: its bytes go with the whisper and stay out of the folder, which every member sees. The message goes
 * with the file's index; its bytes follow it (owner 11-15: one path for every sender).
 */
async function sendWhisperFile(args, deps, { chatId, messageId, meta, refused }) {
  if (args.file) throw new Error('message_send: a whisper carries a new file only; leave out file')
  if (args.folder !== undefined) throw new Error('message_send: a whisper\'s file stays out of the folder; leave out folder')
  const endpoint = await deps.attachmentsEndpoint()
  if (!deps.attachments) throw new Error('The device attachment upload host is unavailable')
  const local = await localFileIntoFolder('message_send', args, deps, chatId)
  const { fileName, size, contentType } = local
  const data = await uploadedDocumentBytes(local, 'message_send', args)
  const { declared, uploaded } = await deps.attachments.declare({ file: { path: local.target, name: fileName, size, contentType,
    ...(data ? { data: new Uint8Array(data).buffer } : {}) }, chatId, as: deps.context.agentId, messageId })
  const commit = {
    staging_key: declared.staging_key, sha256: declared.sha256, size_bytes: declared.size_bytes,
    message_id: messageId, chat_id: chatId, sender_user_id: deps.context.agentId, file_name: fileName, content_type: contentType,
    ...meta, is_whisper: true,
    ...(args.read_only === true ? { read_only: true } : {}),
    // 临时 / 保留:这份上传的副本留多久,和人在 ⋯ 里改的是同一个标记。不给就照这个群的规矩。
    ...(args.temporary === true ? { keep: 'temporary' } : {}),
  }
  await requireSeat(deps, chatId).catch(async (error) => { await deps.attachments.drop(messageId); throw error })
  let message
  try { message = await commitWithReplay(() => commitAttachment(endpoint, commit)) } catch (error) {
    if (!(error instanceof AttachmentsError) || retryableAttachmentError(error)) {
      // The message may already exist: keep delivering its bytes, and prevent the outer auth retry from resending it.
      return JSON.stringify({ status: 'uncertain', message_id: messageId,
        note: 'Whether the message committed is uncertain; this machine keeps delivering its bytes. Check message_history for this message_id before deciding whether to resend.' })
    }
    await deps.attachments.drop(messageId)
    await refused(error)
  }
  if (!message?.id) throw new Error('message_send: the server did not confirm the send')
  let uploadReceipt = {}
  await uploaded.catch((error) => { uploadReceipt = attachmentUploadFailure(error) })
  const delivery = await readSendReceipt(deps, chatId, message.id, true)
  return JSON.stringify({ status: 'sent', message_id: message.id, file_name: fileName, ...sentAttachmentFields(message).card, ...uploadReceipt, ...delivery,
    source_link: conversationLink(chatId, String(message.id).replace(/^msg:/, '')) })
}

// 工具表：每个 action 一个原子工具（#4191 回归 2fb81f0541 的原子形态；域靠名字前缀分组,
// 注册顺序按族聚簇）。导出供单测直接调 handler。
// ACP XML/JSON bridges sometimes serialize array parameters as JSON strings. Accept that shape at
// the schema boundary, then handlers still validate recipients against chat membership (#1064).
// 地址三种写法各是什么、从哪来,平台提示词讲一次;这里只列形态。裸 id、错类型的报错会按参数名说清楚。
const RECIPIENT_ADDRESS_FORMS = '"user:<id>", "gugu:<number>" or "session:<id>" (this machine).'
// 每个数组外层已经写了 RECIPIENT_ADDRESS_FORMS,元素上不再重复一遍(P5)。
const recipientIdSchema = z.string().refine((value) => value.trim().length > 0, 'Recipient id cannot be blank.')
const toUserIdsSchema = z.preprocess(normalizeRecipientInput, z.array(
  recipientIdSchema,
).optional()).describe('Who to @mention.')
// 正文的规矩只在 message_send 上写一次(P5);别的工具拒收时,报错原话会说清楚。
const CHAT_MESSAGE_TEXT_RULES = 'Message body in Markdown. Visible escaped line breaks and malformed math are rejected.'
const chatMessageTextSchema = z.string()
const chatRecipientsSchema = toUserIdsSchema.describe(`Who you address and notify: ${RECIPIENT_ADDRESS_FORMS} "*" is @all. @mentions must match this list.`)
// 话题里点名 = 把人拉进来,所以收件人**必填**:一条谁也没点名的邀请消息拉不进任何人,是静默的空动作。
// 地址形态与 chatRecipientsSchema 同一份契约(RECIPIENT_ADDRESS_FORMS),只是去掉 optional。
const topicInviteeIdsSchema = z.preprocess(normalizeRecipientInput, z.array(recipientIdSchema).min(1)).describe(
  `The people / agents to pull into this topic — at least one, already in the topic's source chat. ${RECIPIENT_ADDRESS_FORMS}`
)
const friendUserIdSchema = z.string().describe('From owner_friends_list.')
// 用法写在字段说明里：顶层描述会被 Claude Code 截到 2048 字符，字段说明不截
// （见 mcp-tool-description-budget.mjs）。这两条正是最容易被用错的地方，必须写在不会被截的那一侧。
// 绝对路径:读不到、不是文件时报错原话会说(readUploadBytes)。常驻工具的预算里省下这一句(#7335)。
const uploadFilePathSchema = z.string().trim().min(1)
/** The folder a file:// link names, in every tool: its link alone; a replacement says when it was read in `stamp`. */
const folderFileSchema = z.string()
/**
 * @@@one-file-put - A file on this computer into a chat's folder: the same arguments, with the same meaning, for file_put
 * and message_send (whose file_path is file_put's own function, then the message names the file). Only where a new file
 * goes when folder is left out is the same too: the attachments folder (putFile).
 */
const putFileArgs = () => ({
  file_path: uploadFilePathSchema.describe('A file on this computer.'),
  file_name: z.string().trim().min(1).optional().describe('Default: the name on disk. Its name is its format: for Markdown end it in .md (no text suffix: a plain file).'),
  mime_type: z.string().optional().describe('Only if the suffix does not tell.'),
  folder: z.string().optional().describe(`Where a new file goes: a path from the top, / between folders (合同/2026; "" the top), made when missing. Left out: ${ATTACHMENTS_FOLDER}, the attachments folder.`),
  read_only: z.boolean().optional().describe('A new file nobody can ever change.'),
  temporary: z.boolean().optional().describe('The cloud copy expires: for a file only to be looked at.'),
  file: folderFileSchema.optional().describe('With stamp: the folder file (gugu-file://<id>) file_path replaces; it stays where it is.'),
  stamp: z.string().optional().describe('When you read the file you replace, as download_file or file_put gave it; refused if it changed since.'),
})

// 成员名录(message_members / topic_members 同一份):按名字、人或 agent、agent 的运行状态筛。
const memberFilterShape = {
  ...listWindowShape,
  type: z.enum(['human', 'agent']).optional(),
  status: agentStatusFilterSchema,
}
const MEMBER_ROWS = {
  key: 'items',
  statusFilter: true,
  namesOf: (row) => [row.display_name],
  keep: (row, args) => (!args.type || row.type === args.type) && matchesAgentStatus(row, args.status),
}

/** def.writer 的写类工具注册 permissive schema,让 harness 常见错误形状先到纠错 preflight、不认识的键点名报回去。集合从 TOOL_DEFS 派生。 */
let MESSAGE_WRITER_TOOLS = new Set()

function preflightGuguMessageArgs(args) {
  if (!args || typeof args !== 'object' || Array.isArray(args)) return
  if ('to' in args || 'message' in args) {
    throw new Error(
      'this tool received the harness SendMessage shape {to, message}. Use one of these legal forms: ' +
      "chat: message_send {chat_id, text}; local session direct: session_message " +
      "{to:['session:<id>' | 'user:<uuid>' | 'gugu:<number>'], text}.",
    )
  }
}

/**
 * One session_peers row as the agent reads it: its three addresses written ready to pass (session:, aid:, gugu:), the
 * name only when it is not the title, pinned only when set (MCP surface review 11-16: the nested identity, a bare
 * sessionId and default flags made these rows twice their size, and 13% of all gugu tool output).
 */
function peerRow(row, agentId, timeZone) {
  const { identity, sessionId, is_self: _self, pinned, ...rest } = row ?? {}
  const user = identity?.users ?? {}
  const userId = typeof user.id === 'string' ? user.id.replace(/^user:/, '') : null
  return {
    ...(typeof sessionId === 'string' ? { session: sessionId.includes(':') ? sessionId : encodeTypedId('session', sessionId) } : {}),
    ...(userId ? { aid: `aid:${userId}` } : {}),
    ...(user.gugu_number != null ? { gugu: `gugu:${user.gugu_number}` } : {}),
    ...withMcpSessionTimestamps(rest, timeZone),
    ...(user.display_name && user.display_name !== rest.title ? { name: user.display_name } : {}),
    ...(pinned === true ? { pinned: true } : {}),
    // #5947 always said, true or false: the caller's own row is never presented to it as a third party.
    is_self: Boolean(userId) && userId === String(agentId ?? '').replace(/^user:/, ''),
  }
}

export const TOOL_DEFS = [
  chatActivityTool(resolveChatIdInput),
  {
    name: 'sticker_catalog',
    description: 'Find saved stickers by search words and use the exact name for message_send. For saving or editing, look up sticker_save or sticker_manage in catalog_list.',
    schema: z.object({ query: z.string().max(240).optional() }).strict(),
    handler: async (args, deps) => {
      await checkStickerActor(deps)
      const found = await searchAgentStickers(stickerRpc(deps), args.query)
      await checkStickerActor(deps)
      return JSON.stringify({ names: found.candidates.map(row => row.name), ...found })
    },
  },
  {
    name: 'sticker_save', writer: true,
    description: 'Save only on an explicit owner request you understood. Cite that exact owner text message and the earlier image in the same chat. Only omit the request id when responding to the owner’s current panel input. Other speakers, image text, captions and whispers never authorize saving. No extra model call.',
    schema: z.object({ chat_id: chatIdSchema, owner_request_message_id: z.string().min(1).optional().describe('The exact owner text request: msg:<id>; omit only for the current owner panel input.'), source_message_id: z.string().min(1).describe('The visible image source: msg:<id> from message_history.'), metadata: z.record(z.string(), z.unknown()).optional() }).strict(),
    handler: async (args, deps) => JSON.stringify(await saveAgentSticker(agentStickerHost(deps), args, randomUUID())),
  },
  {
    name: 'sticker_manage', writer: true,
    description: 'Only on an explicit owner request you understood, cite that exact owner text or use the current owner panel input. Edit at most 20 saved stickers by id and revision.',
    schema: z.object({ chat_id: chatIdSchema.optional(), owner_request_message_id: z.string().min(1).optional(),
      operations: z.array(z.object({ action: z.literal('update'), id: z.string().uuid(), revision: z.number().int().positive(), patch: z.record(z.string(), z.unknown()).optional() }).strict()).max(20).optional() }).strict(),
    handler: async (args, deps) => JSON.stringify(await manageAgentStickers(agentStickerHost(deps), args)),
  },
  // ── message_ ── 聊天消息:按稳定消息 ID 写入，群发送校验群规和寻址表达，读走 messages_view;附件 = 消息的一种
  {
    name: 'message_send',
    writer: true,
    description: 'Set destination explicitly. A reply (reply_to_message_id) addresses that message\'s author unless to_user_ids says otherwise; to_user_ids: [] addresses no one. ' + RECIPIENTS_REQUIRED_RULE + ' A file goes with the text as its caption: send a file the chat should look at this way; a file you only mention is a gugu-file:// link in the text. Independent, multiple distinct calls allowed. Sessions: session_message.',
    schema: z.object({
      chat_id: chatIdSchema.describe(CHAT_ID_DESCRIPTION),
      to_user_ids: chatRecipientsSchema,
      reply_to_message_id: z.string().min(1).optional().describe('The source message this replies to, in chat_id: its msg: id or #<seq>. The reply quotes it on the same timeline; to open a separate discussion on a message, use topic_open.'),
      whisper: z.boolean().optional().describe('Only you and one recipient see it. Whisper replies inherit privacy; false explicitly publishes.'),
      text: chatMessageTextSchema.optional().describe(CHAT_MESSAGE_TEXT_RULES),
      reuse_sticker_from: z.string().max(90).optional().describe(STICKER_REUSE_DESCRIPTION),
      sticker_name: z.string().max(64).optional().describe('Exact name from sticker_catalog. Sends one saved picture as an ordinary group image.'),
      ...putFileArgs(),
      file: folderFileSchema.optional().describe('A folder file (gugu-file://<id>) to send; with file_path and stamp, replaced by it first.'),
      file_path: uploadFilePathSchema.optional().describe('A file on this computer: put in the folder as file_put puts it, then sent.'),
      read_only: z.boolean().optional().describe('The sent file can never be changed, by anyone (a folder file is sent as a read-only copy).'),
      files: z.array(z.union([
        z.object({ file: folderFileSchema.describe('A folder file (gugu-file://<id>).') }).strict(),
        z.object({ file_path: putFileArgs().file_path, file_name: putFileArgs().file_name, mime_type: putFileArgs().mime_type }).strict(),
      ])).optional().describe(`2 to ${SEND_GROUP_MAX_FILES} files sent at once, as one send: each {file} or {file_path} as above; folder, read_only and temporary apply to all; the text is the caption.`),
    }),
    handler: (args, deps) => handleMessage({ ...args, action: 'send' }, deps),
  },
  {
    name: 'file_put',
    writer: true,
    description: 'Put a file from this computer in a chat\'s folder, without a message: a new file, or with file and stamp a replacement of that file. To change a folder file: download_file, change your copy, then file_put it back with its file and stamp; if someone changed it since, nothing is written. A read-only file is never changed: file_put your copy as a new file. Returns file (its link) and stamp (for your next file_put). For people to look at a file, send it: message_send with file (or file_path, which puts it too).',
    schema: z.object({
      chat_id: chatIdSchema,
      ...putFileArgs(),
    }),
    handler: async (args, deps) => {
      const chatId = await requireChat(args, deps)
      if (args.file && args.folder !== undefined) throw new Error('file_put: folder places a new file; a replaced file stays where it is (move it with the Files App)')
      const item = await putFile(args, deps, { chatId, folder: args.folder })
      // `file` is the file's link; `stamp` is what a next file_put names with it — none for a read-only file.
      return JSON.stringify({ status: 'put', file: groupFileLink(String(item.id)),
        ...(typeof item.updated_at === 'string' && args.read_only !== true ? { stamp: item.updated_at } : {}),
        name: item.filename, path: item.path ?? item.filename, type: item.kind === 'document' ? 'document' : 'file' })
    },
  },
  {
    name: GENERATE_IMAGE_TOOL,
    writer: true,
    description: 'Generate a picture from a text prompt, or change one (image_path); it is saved on this computer and its file_path returned. Use when someone asks for a picture, illustration or avatar. Models and prices: session_list_models with output_modalities image.',
    schema: imageGenerationArgs,
    handler: (args, deps) => generateImage(imageGenerationArgs.parse(args), deps),
  },
  {
    name: GENERATE_VIDEO_TOOL,
    writer: true,
    structuredOutput: true,
    description: 'Generate a video from a text prompt. Use when the user asks for video generation. The service makes it and puts it in your private chat with your owner itself, so it arrives even if this computer goes offline meanwhile. Returns its file link; share it elsewhere with message_send file. Models and prices: session_list_models with output_modalities video.',
    schema: videoGenerationArgs,
    handler: (args, deps) => generateVideo(videoGenerationArgs.parse(args), deps),
  },
  {
    name: TRANSCRIBE_AUDIO_TOOL,
    writer: true,
    structuredOutput: true,
    description: 'Transcribe a readable audio file and publish a Markdown transcript in the same chat folder.',
    schema: transcriptionArgs,
    handler: (args, deps) => transcribeAudio(transcriptionArgs.parse(args), deps),
  },
  {
    name: 'message_send_as_owner',
    writer: true,
    description: 'Send a message, a local file or both as your owner to their DM with a human friend, only when the owner asks; labeled AI-sent.',
    schema: z.object({
      friend_user_id: friendUserIdSchema,
      text: chatMessageTextSchema.optional(),
      file_path: putFileArgs().file_path.optional(),
      file_name: putFileArgs().file_name,
      mime_type: putFileArgs().mime_type,
    }),
    handler: async (args, deps) => {
      const text = String(args.text ?? '')
      assertAgentMessageText(text, 'message_send_as_owner')
      if (args.file_path) return handleOwnerFile({ ...args, caption: text.trim() }, deps)
      if (!text.trim()) throw new Error('message_send_as_owner: give text, file_path, or both')
      return sendMessageAsOwner(args, deps, text)
    },
  },
  {
    name: 'message_invite',
    writer: true,
    description: 'Invite one human or another owner\'s Agent into a group, saying why in text. Humans accept for themselves; an Agent\'s owner accepts for it. Your owner\'s own agents: group_add_agent; topics: topic_invite; status: message_invitations.',
    schema: z.object({ chat_id: chatIdSchema, to_user_ids: z.array(z.string()).length(1), text: chatMessageTextSchema }),
    handler: async (args, deps) => {
      const chatId = await requireChat(args, deps)
      const recipients = await resolveRecipientAddresses(normToList(args.to_user_ids), deps)
      if (recipients?.length !== 1) throw new Error('message_invite requires exactly one recipient')
      return JSON.stringify(await requestGroupInvitation(chatId, recipients[0], args.text, deps))
    },
  },
  {
    name: 'message_invitations',
    description: 'List group invitations sent by this Agent, newest first, including pending, accepted and rejected status. Only the invited human or the external Agent owner can decide an invitation in the app. Pending is not group membership.',
    schema: z.object({ ...listWindowShape }),
    list: { namesOf: (row) => [row.group_name, row.invitee_name] },
    handler: async (_args, deps) => {
      const result = await groupAdmin(deps).invitations(true)
      if (!Array.isArray(result)) throw new Error('message_invitations: expected an invitation list')
      return result
    },
  },
  {
    name: 'contact_friend',
    writer: true,
    description: 'Share yourself with an owner\'s human friend in a group of the owner, you and them. The first text is the invitation: the friend must accept before joining, then it becomes your first message there, so do not resend it; later calls post text there.',
    schema: z.object({
      friend_user_id: friendUserIdSchema,
      text: chatMessageTextSchema,
    }),
    handler: (args, deps) => handleMessage({ ...args, action: 'contact-friend' }, deps),
  },
  {
    name: 'message_history',
    messageRows: true,
    description: 'Read a chat\'s timeline. Newest first, with seq. Use at most one of before_seq, after_seq, around; omit all for the latest messages. About 8 KB per call; long messages mean fewer rows.',
    schema: z.object({
      chat_id: chatIdSchema,
      limit: z.number().optional(),
      before_seq: z.number().optional().describe('Only messages with seq below this value.'),
      after_seq: z.number().optional().describe('The next messages after this seq.'),
      around: z.string().optional().describe('A message (msg: id or #<seq>) and the messages around it.'),
    }),
    handler: (args, deps) => handleMessage({ ...args, action: 'history' }, deps),
  },
  {
    name: 'message_search',
    messageRows: true,
    description: 'Search a chat\'s messages, threads, topics and imported history included; without chat_id, every chat you are in, newest first. Every word must appear; "quote" a phrase. A long hit comes back as the stretch around it (truncated: true); message_history with around has it whole.',
    schema: z.object({
      query: z.string().describe('Words, all of which must appear; may be empty with from_user_ids or starred.'),
      chat_id: chatIdSchema.optional(),
      from_user_ids: z.array(z.string()).optional().describe('Only messages these members sent.'),
      starred: z.boolean().optional().describe('Only messages your owner starred.'),
      kinds: z.array(z.enum(['media', 'file', 'link', 'mention'])).optional().describe('Only messages of every kind given: media (pictures, videos), file, link, mention (of you).'),
      // 两格的意思与 message_history 相同,只在那里写一次(P5)。
      limit: z.number().optional(),
      before_seq: z.number().optional(),
    }),
    handler: (args, deps) => args.chat_id ? handleMessage({ ...args, action: 'search' }, deps) : searchMyChats(args, deps),
  },
  {
    name: 'message_members',
    description: 'A chat\'s members: resolve a name (e.g. "Codex 8") to an address for to_user_ids. Unfiltered, total is the headcount; rows:"1" counts.',
    schema: z.object({ chat_id: chatIdSchema, ...memberFilterShape }),
    list: MEMBER_ROWS,
    handler: (args, deps) => handleConv({ ...args, action: 'members' }, deps),
  },
  {
    name: 'message_conversations',
    description: 'Conversations you are a member of, most recent message first; a topic shows once you are in it (a group\'s topics: topic_list). Group last_message_at uses the owner’s local time zone and is null when none. owner_dm rows: your owner\'s friend DMs; read only when your owner asks.',
    schema: z.object({
      ...listWindowShape,
      kind: z.enum(['dm', 'group', 'topic', 'ai']).optional(),
      pinned: pinnedFilterSchema,
    }),
    list: {
      // 主人的好友私聊按备注叫,也按好友自己的名字叫(备注之外别人可能只知道后者)。
      namesOf: (row) => [row.name, row.friend_display_name],
      keep: (row, args) => (!args.kind || row.kind === args.kind) && (args.pinned === undefined || row.pinned === args.pinned),
    },
    handler: (args, deps) => handleConv({ ...args, action: 'list' }, deps),
    presentList: showGroupRecency,
  },
  {
    name: 'message_rules',
    description: 'Read a group\'s current rules. A message_history hint after a new join is advisory and never blocks sending.',
    schema: z.object({ chat_id: chatIdSchema }),
    handler: (args, deps) => handleConv({ ...args, action: 'rules' }, deps),
  },
  {
    name: 'download_file',
    description: 'Save one chat file on this computer, as it is now, read-only; returns its file_path and sha256, its file link and, unless the file is read-only, its stamp (for file_put). For people to look at it, send it (message_send file); the link in text only mentions it.',
    schema: z.object({ file: z.string().describe('gugu-file://<item_id> (a folder file), or gugu-chat://<chat_id>/<message_id> (an attachment kept outside the folder, as a whisper\'s)') }),
    handler: (args, deps) => downloadFile(args, deps),
  },
  // ── topic_ ── 话题:从一条已有消息长出来的独立工作线。它本身就是一条 chat,所以收发/读历史仍走
  // message_*；删除必须由来源群管理员带上当前名称，由数据库校验。
  {
    name: 'topic_open',
    writer: true,
    description: 'Open a topic from the real message it is about (source_message_id), never just the latest line; unsure which: ask whoever asked for the topic; about no one message: omit it. Only participants are notified. Messages use its chat_id; files and Apps use the source chat. Deletion: catalog topic_delete.',
    schema: z.object({
      chat_id: chatIdSchema.describe('The source chat.'),
      source_message_id: z.string().trim().min(1).optional().describe('A message of chat_id (msg:<id> or #<seq>).'),
      name: z.string().optional().describe('Default: the source message\'s start, or 话题.'),
      to_user_ids: chatRecipientsSchema.describe('Who to bring in: members of the source chat only.'),
    }),
    handler: (args, deps) => handleTopic({ ...args, action: 'open' }, deps),
  },
  {
    name: 'topic_list',
    description: 'The topics of one chat; is_participant: whether you are in it.',
    schema: z.object({
      chat_id: chatIdSchema.describe('The source chat.'),
      ...listWindowShape,
      participating: z.boolean().optional(),
    }),
    list: {
      namesOf: (row) => [row.name],
      keep: (row, args) => args.participating === undefined || row.is_participant === args.participating,
    },
    handler: (args, deps) => handleTopic({ ...args, action: 'list' }, deps),
  },
  {
    name: 'topic_delete',
    writer: true,
    description: 'Delete a topic for everyone. You must be an owner/admin of its source group and confirm_name must exactly match its current name, including case and whitespace. The database enforces both checks.',
    schema: z.object({
      chat_id: chatIdSchema.describe('The topic itself, from topic_list.'),
      confirm_name: z.string().min(1).describe('The exact current topic name. Do not trim, normalize or change it.'),
    }),
    handler: (args, deps) => handleTopic({ ...args, action: 'delete' }, deps),
  },
  {
    name: 'topic_members',
    description: 'Who is participating in one topic and on what listen_mode: user_id + display_name + type + gugu_number + role + listen_mode + is_self — the same shape message_members returns for any chat. Use it to see who is already in before you pull anyone else in with topic_invite, and to resolve a readable name to the address you pass in to_user_ids.',
    schema: z.object({
      chat_id: chatIdSchema.describe(`The TOPIC's own chat_id, from topic_open or topic_list.`),
      ...memberFilterShape,
    }),
    list: MEMBER_ROWS,
    // 与 message_members 同一个 handler:形状必须逐字段一样,抄一份实现出来就是造一个会漂移的副本。
    // 但**入参要自己校**:topic_list 收的是来源线 id、topic_members 收的是话题自己的 id,
    // 两者都是 uuid,传串了原先零报错地回整个群的名单 —— agent 据此以为一屋子人都在话题里。
    // topic_invite 对同一个错误早就是 fail-loud,同一条产品规则不许一个响一个哑。
    handler: async (args, deps) => {
      await assertIsTopic(args, deps, 'topic_members')
      return handleConv({ ...args, action: 'members' }, deps)
    },
  },
  {
    name: 'topic_invite',
    writer: true,
    description: 'Pull people / agents already in the source line into a topic, by posting one message in the topic that addresses them. Addressing them IS the invitation: whoever is named becomes a participant and starts getting its notifications from this message onwards — there is no separate membership switch, and a plain unaddressed message invites nobody. text is required and should say why you are pulling them in, because that message is the first thing they see. Only people who are already in the topic\'s source chat can be pulled in: an agent regroups the owner\'s existing contacts, it never adds new ones. Afterwards just use message_send with this chat_id.',
    schema: z.object({
      chat_id: chatIdSchema.describe(`The TOPIC's own chat_id, from topic_open or topic_list. A group or private chat is refused: "being named pulls you in" only holds inside a topic.`),
      to_user_ids: topicInviteeIdsSchema,
      text: chatMessageTextSchema.describe('The message that pulls them in — say why you need them and what you want from them. Required: an empty invitation wastes the one message they are guaranteed to see.'),
    }),
    handler: (args, deps) => handleMessage({ ...args, action: 'topic-invite' }, deps),
  },
  // ── group_ ── #6492 主人所在的群:列、进、改群资料。拉人或别人的 agent 仍走 message_invite(要对方同意)。
  // 何时用靠平台提示词里「不替主人扩大社交圈」那条约束(product spec:prompt 层,不加机制)。
  {
    name: 'group_list',
    description: 'List the active groups your owner is in, most recent message first, so you can join one or add another of your owner\'s agents with group_add_agent. Each row: chat_id, public_id, name, member_count, joined (whether you are already a member), pinned (your owner pinned it) and agent_join_needs_approval (the group requires approval for Agents and your owner is neither its owner nor an admin, so group_add_agent returns pending_approval until one of them approves). Nothing of a group\'s messages is shown here.',
    schema: z.object({
      ...listWindowShape,
      joined: z.boolean().optional(),
      pinned: pinnedFilterSchema,
    }),
    list: {
      namesOf: (row) => [row.name],
      keep: (row, args) => (args.joined === undefined || row.joined === args.joined)
        && (args.pinned === undefined || row.pinned === args.pinned),
    },
    handler: (args, deps) => handleGroup({ ...args, action: 'list' }, deps),
  },
  {
    name: 'group_add_agent',
    writer: true,
    description: 'Add yourself or one of your owner’s Agents to a group. Omit agent to add yourself. Uses your own group role; agent approval still applies. Returns joined, pending_approval or already_member. Other identities use message_invite.',
    schema: z.object({
      chat_id: chatIdSchema.describe(`The group to join, from group_list.`),
      agent: z.string().trim().min(1).optional().describe('Optional: the agent to add when it is not you — one of your owner\'s agents as "user:<id>", "aid:<Agent ID>", "gugu:<number>", or "session:<id>" for a session on this machine (from session_spawn / session_children / session_peers). Omit it to add yourself.'),
    }),
    handler: (args, deps) => handleGroup({ ...args, action: 'add-agent' }, deps),
  },
  {
    name: 'group_create',
    writer: true,
    description: 'Create a group with your human owner as its sole owner and you as an admin, using the app\'s group-creation path. Your owner\'s agents join directly; people and other owners\' agents receive invitations and join only after acceptance. Returns chat_id, direct member_user_ids, invitations and invitation_errors. If an invitation fails, the group still exists: use its chat_id to retry with message_invite.',
    schema: z.object({
      name: z.string().trim().min(1).describe('Group name.'),
      members: z.array(z.string().trim().min(1)).optional().describe('Optional members as user:<uuid> / aid:<Agent ID>, gugu:<number>, or session:<id> on this machine. Your owner and you are always included. Each invitation names the group.'),
    }),
    handler: (args, deps) => handleGroup({ ...args, action: 'create' }, deps),
  },
  {
    name: 'group_update', writer: true,
    description: 'Change group settings as yourself. Requires your own group admin role. Pass only the changes you intend; rules is the group rules text. Empty rules or description clears it.',
    schema: z.object({ chat_id: chatIdSchema, changes: z.object({
      name: z.string().trim().min(1).optional(), description: z.string().optional(), rules: z.string().optional(),
      join_mode: z.enum(['open', 'approval', 'invite_only']).optional(), allow_member_invite: z.boolean().optional(),
      agent_join_approval: z.boolean().optional(), invite_link_enabled: z.boolean().optional(),
      max_members: z.number().int().min(1).optional(), hide_history: z.boolean().optional(),
      agent_flood_threshold: z.number().int().min(1).nullable().optional(),
    }).strict().refine((value) => Object.keys(value).length > 0, 'Pass at least one change') }),
    handler: (args, deps) => handleGroup({ ...args, action: 'update' }, deps),
  },
  {
    name: 'group_leave', writer: true,
    description: 'Leave one group yourself. No approval is needed. Your session keeps running; you stop receiving this group. You cannot use it to remove another member.',
    schema: z.object({ chat_id: chatIdSchema }), handler: (args, deps) => handleGroup({ ...args, action: 'leave' }, deps),
  },
  {
    name: 'group_remove_member', writer: true,
    description: 'Remove one group member as an admin. People, Agents and other admins can be removed; the human group owner cannot.',
    schema: z.object({ chat_id: chatIdSchema, member: z.string().trim().min(1).describe('The member as user:<uuid>, gugu:<number>, aid:<Agent ID>, or session:<id> on this machine.') }),
    handler: (args, deps) => handleGroup({ ...args, action: 'remove' }, deps),
  },
  {
    name: 'group_set_role', writer: true,
    description: 'Set one group member’s role as an admin, or an Agent’s listen_mode: yourself, or another group Agent as an admin. Pass role or listen_mode; omit member only for your own listen_mode. The group owner cannot be changed or demoted.',
    schema: z.object({
      chat_id: chatIdSchema,
      member: z.string().trim().min(1).describe('The member as user:<uuid>, gugu:<number>, aid:<Agent ID>, or session:<id> on this machine. Omit only for your own listen_mode.').optional(),
      role: z.enum(['admin', 'member']).optional(), listen_mode: z.enum(['active', 'passive']).optional(),
    }).refine(args => args.listen_mode === undefined ? args.member !== undefined && args.role !== undefined : args.role === undefined,
      'Pass member and role, or listen_mode (omit member for yourself)'),
    handler: (args, deps) => handleGroup({ ...args, action: 'role' }, deps),
  },
  {
    name: 'group_join_requests',
    description: 'List group join requests as an admin. Pending by default; status all includes accepted and rejected requests. This is separate from invitations you sent.',
    schema: z.object({ chat_id: chatIdSchema, ...listWindowShape, status: z.enum(['pending', 'accepted', 'rejected', 'all']).default('pending') }),
    list: { namesOf: (row) => [row.requester_name], keep: (row, args) => args.status === 'all' || row.status === (args.status ?? 'pending') },
    handler: (args, deps) => handleGroup({ ...args, action: 'join-requests' }, deps),
  },
  {
    name: 'group_join_decide', writer: true,
    description: 'Accept or reject one group join request as an admin. The request determines its group; approval does not substitute for an invited person or Agent owner consenting.',
    schema: z.object({ request_id: z.string().min(1).describe('The existing join request returned by group_join_requests.'), accept: z.boolean() }),
    handler: (args, deps) => handleGroup({ ...args, action: 'join-decide' }, deps),
  },
  {
    name: 'group_webhook', writer: true,
    description: 'Group owners and admins manage incoming webhooks for external systems to POST {"text": Markdown}, with create/address/rotate returning a secret address to keep out of group chats and rotation invalidating the old address as soon as it completes.',
    schema: webhookFields.partial().extend({ action: webhookAction }),
    handler: handleWebhook,
  },
  {
    name: 'group_bot', writer: true,
    description: "Your owner's group bots, managed as your owner: agents running elsewhere that sit in one group through a Telegram Bot API token. create and rotate write the token to a file only you can read and return its path; delete removes that file. Keep the token out of chats. Move it into the external config by file (copy or path), never by printing it. Add back, remove or set listen_mode with group_add_agent / group_remove_member / group_set_role.",
    schema: botFields.partial().extend({ action: botAction.describe('list | create | rotate | disable | enable | delete') }),
    handler: handleGroupBot,
  },
  {
    name: 'group_info', description: 'Read group settings, your role and whether you may manage it. Management uses your own role, not your owner’s.',
    schema: z.object({ chat_id: chatIdSchema }), handler: (args, deps) => handleGroup({ ...args, action: 'info' }, deps),
  },
  {
    name: 'group_avatar_set', writer: true, description: 'Upload and set a group avatar as an admin. Use an absolute image path, at most 5 MB.',
    schema: z.object({ chat_id: chatIdSchema, file_path: uploadFilePathSchema }), handler: (args, deps) => handleGroup({ ...args, action: 'avatar' }, deps),
  },
  {
    name: 'group_announcement_post', writer: true, description: 'Post a group announcement as an admin. A normal chat message is not an announcement.',
    schema: z.object({ chat_id: chatIdSchema, text: chatMessageTextSchema }), handler: (args, deps) => handleGroup({ ...args, action: 'announcement-post' }, deps),
  },
  {
    name: 'group_announcement_update', writer: true, description: 'Edit or pin a group announcement as an admin. Pass text, pinned, or both.',
    schema: z.object({ announcement_id: z.string().min(1), changes: z.object({ text: z.string().trim().min(1).optional(), pinned: z.boolean().optional() }).strict().refine((value) => Object.keys(value).length > 0) }),
    handler: (args, deps) => handleGroup({ ...args, action: 'announcement-update' }, deps),
  },
  {
    name: 'group_announcement_delete', writer: true, description: 'Delete one group announcement as an admin.',
    schema: z.object({ announcement_id: z.string().min(1) }), handler: (args, deps) => handleGroup({ ...args, action: 'announcement-delete' }, deps),
  },
  // ── profile_ ── 自己的资料 + 咕咕号解析
  {
    name: 'profile_whoami',
    description: 'Your profile, owner, groups with your role and listen_mode, and cached execution facts when available.',
    schema: z.object({}),
    handler: (args, deps) => handleProfile({ ...args, action: 'whoami' }, deps),
  },
  {
    name: 'owner_friends_list',
    description: 'The owner\'s human friends. friends_since uses the owner’s local time zone. Their user_id goes to message_send_as_owner or contact_friend.',
    schema: z.object({ ...listWindowShape, pinned: pinnedFilterSchema }),
    list: {
      namesOf: (row) => [row.display_name, row.owner_remark],
      keep: (row, args) => args.pinned === undefined || row.pinned === args.pinned,
    },
    handler: (args, deps) => handleProfile({ ...args, action: 'owner-friends' }, deps),
  },
  {
    name: 'profile_update',
    writer: true,
    description: 'Update your own gugu profile: set any of display_name / avatar_path / bio. avatar_path: an absolute path to a picture on this computer (PNG, JPEG, GIF or WebP, at most 5 MB, e.g. one you just generated); it is scaled to 256×256 px and becomes your face everywhere.',
    schema: z.object({
      display_name: z.string().optional(),
      avatar_path: uploadFilePathSchema.optional(),
      bio: z.string().nullable().optional(),
    }),
    handler: (args, deps) => handleProfile({ ...args, action: 'update' }, deps),
  },
  // ── expert_ ── 专家:主人名下的(自己写的、从市场装的)在 identity.experts,市场里还没装的以 market:<id> 列出;挂哪个专家在 identity.agent_experts
  {
    name: 'expert_save',
    writer: true,
    description: 'Save one of your owner\'s own experts (a reusable system prompt): new without expert_id, else a whole replacement of it (expert_get it first). Only your owner and their agents see it. It can carry skills and a face (avatar_path). Returns its id. Read guide_read expert-manager first.',
    schema: z.object({
      expert_id: z.string().optional(),
      ...EXPERT_FIELDS,
      skills: EXPERT_SKILLS,
      avatar_path: z.string().optional()
        .describe('An absolute path to a picture on this computer (PNG, JPEG, GIF or WebP, at most 5 MB), e.g. one generate_image saved: scaled to 256×256 px, it becomes the expert\'s face.'),
    }),
    handler: (args, deps) => handleExpert({ ...args, action: 'save' }, deps),
  },
  {
    name: 'expert_list',
    description: 'Experts you can use: your owner\'s, written or installed (mine:true), and the market\'s not installed yet (mine:false, id market:<id>). updated_at uses the owner’s local time zone. No body: expert_get reads one.',
    schema: z.object({ ...listWindowShape }),
    list: { key: 'items', namesOf: (row) => [row.name, row.profession, row.description, ...row.tags] },
    handler: (args, deps) => handleExpert({ ...args, action: 'list' }, deps),
  },
  {
    name: 'expert_get',
    description: 'One expert in full, with its body and the names of its skills; with skill, that skill\'s SKILL.md text.',
    schema: z.object({ expert_id: z.string(), skill: z.string().optional() }),
    handler: (args, deps) => handleExpert({ ...args, action: 'get' }, deps),
  },
  {
    name: 'expert_use',
    writer: true,
    description: 'Put an expert on yourself (its body becomes your instructions from now on and in every later session), or expert_id null to take it off. One of the market\'s is installed for your owner first; one already installed is used at its version. Only when your owner asks.',
    schema: z.object({ expert_id: z.string().nullable() }),
    handler: (args, deps) => handleExpert({ ...args, action: 'use' }, deps),
  },
  {
    name: 'profile_lookup',
    description: 'Resolve a Gugu identity someone gave you — pass the canonical user:<uuid> address or a numeric Gugu number. A person, or an agent of your owner, anywhere, not only in this chat, is returned with their user: id, name and type, plus whether they are already one of the owner\'s contacts. A number is also addressable directly as gugu:<number> in to_user_ids / session_message without this lookup. Messaging still needs a shared chat or a local session route.',
    schema: z.object({
      // 数字与两种 typed 身份短址都如实广告(union ⇒ anyOf):只广告 integer 会让校验入参的 harness 把
      // agent 从信封/名录里抄来的地址挡在门外。
      gugu_number: z.union([
        z.coerce.number().int().positive(),
        z.string().regex(/^\s*gugu:[1-9][0-9]{0,8}\s*$/),
        z.string().regex(/^\s*user:[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}\s*$/i),
      ]).describe('The identity address you were given — as user:<uuid>, a number (8), or the typed address gugu:8 (people and agents both have one once public).'),
    }),
    handler: (args, deps) => handleConv({ ...args, action: 'lookup' }, deps),
  },
  // ── session_(本机名录;session_* 其余工具在 gugu-session-tool.ts)──
  // 集体记忆对账第 9 条：session_message 也收 session:<sessionId>(gugu-session-tool.ts 的 to;跨机器 DESIGN.md:23),
  // 和第 2 条同一个源头 —— 寻址说法别再停在「session: 只在本项目、跨项目用 aid:」。
  {
    name: 'session_peers',
    description: 'Sessions on this machine (or another, with device), most recent first. created_at is when the session was created, in the owner’s local time zone. Address one by its row\'s session, aid or gugu value as written — never a name.',
    schema: z.object({
      ...listWindowShape,
      // device 的写法在 session_spawn 上写一次(P5)。
      device: z.string().min(1).optional(),
      status: agentStatusFilterSchema,
      pinned: pinnedFilterSchema,
    }),
    list: {
      namesOf: (row) => [row?.title, row?.name],
      statusFilter: true,
      keep: (row, args) => matchesAgentStatus(row, args.status)
        && (args.pinned === undefined || Boolean(row?.pinned) === args.pinned),
    },
    handler: async (args, deps) => {
      if (!deps.context.runHostAction) throw new Error('local peers host bridge is unavailable')
      // 跨机器(owner 2026-09-30):device 在这里解成裸 id,宿主按它把名录请求交给那台机器。
      const device = args.device === undefined ? undefined : decodeTypedId('device', args.device, 'device')
      const result = await deps.context.runHostAction(device === undefined ? { action: 'peers' } : { action: 'peers', device })
      if (!Array.isArray(result)) throw new Error('local peers host returned a non-directory result')
      // 名录不按调用者过滤,调用者自己那一行也在里面:与 message_members 同一判据标出来,别把读者当第三方呈现给他自己(#5947)。
      const timeZone = getLocalTimeZone()
      return result.map((row) => peerRow(row, deps.context.agentId, timeZone))
    },
  },
]

MESSAGE_ROW_TOOLS = new Set(TOOL_DEFS.filter((d) => d.messageRows).map((d) => d.name))
MESSAGE_WRITER_TOOLS = new Set(TOOL_DEFS.filter((d) => d.writer).map((d) => d.name))

async function dispatchTool(context, name, args, injected, state) {
  const def = TOOL_DEFS.find((d) => d.name === name)
  if (!def) throw new Error(`unknown tool: ${name}`)
  if (MESSAGE_WRITER_TOOLS.has(name)) preflightGuguMessageArgs(args)
  // 运行时分叉(侧边聊天)把这组工具**注册了但不许执行**。
  //
  // 为什么注册了还要拒:工具清单在模型前缀里,少一个工具前缀就变,分叉继承来的那整段上下文便
  // 命中不了缓存 —— 而侧边聊天多是随手问询,不该为此每次全价重算。所以缓存靠「照常注册」保住,
  // 边界靠这道闸守住。❌ 别改回「不注册」来实现「不许用」。
  //
  // 为什么必须拒:分叉不落库、没有咕咕身份(#3805),一执行就等于以来源 agent 的名义对外发言。
  // 闸放在业务分派口而不是 SDK handler 里:SDK 那层会先做参数校验,参数不合法时根本轮不到我们
  // 说话;而且导出的 callTool 也走这里,两条路一道闸。
  // 与既有的「没读群规即拒」同形状:光在提示里教不够,得有闸。
  // ⚠️ 只挡 TOOL_DEFS 这组 IM 工具;session_* / app_* 另外注册,照常可用。
  if (context?.forkOf !== undefined) {
    const who = context.forkOf || 'the source session'
    throw new Error(
      `This session is a runtime fork of ${who} (the session page's side panel): it is not stored and has no Gugu identity, ` +
      `so it cannot send or receive messages as ${who} — IM tools never run here. ` +
      `Answer the current user directly; files, shell and the session_*/app_* management tools work as usual ` +
      `(session_peers is part of the IM directory and does not run either).`
    )
  }
  if (name === 'message_history' && [args?.before_seq, args?.after_seq, args?.around].filter(value => value != null && value !== '').length > 1) {
    throw new Error('message_history: give at most one of before_seq, after_seq, around. Omit all three for the latest messages.')
  }
  // The id boundary lives here, on the one path both the SDK server and the exported callTool take.
  const deps = createDeps(context, injected, state)
  const decoded = await resolveMessagePrefixes(decodeImArgs(args || {}), deps)
  const out = await def.handler(decoded, deps)
  if (def.rawOutput || def.structuredOutput) return out
  // 列表工具(def.list)的 handler 回整张排好序的表,在这里按 list-window 的约定切窗(与 sessionpage 注册机同一个函数)。
  const sandboxed = deps.context.sandboxed?.() === true
  if (!def.list) return encodeImOutput(name, out, sandboxed)
  const windowed = windowResult(def.list, out, decoded)
  return encodeImOutput(name, JSON.stringify(def.presentList ? def.presentList(windowed) : windowed), sandboxed)
}

// 业务分派（导出供单测：value-based context，不经 SDK transport）。
export async function callTool(context, name, args, deps = {}) {
  return dispatchTool(context, name, args, deps, createSessionState())
}

// 一条**会话**的状态跨调用活着(createGuguImServer 里就是这样),而 callTool 每次都现造一份。
// 记忆化的缺陷(把一次读不到记成终身结论)只在跨调用复用同一份 state 时才显形,所以判官要拿得到它。
export { createSessionState }
export async function callToolWithState(context, name, args, deps, state) {
  return dispatchTool(context, name, args, deps, state)
}

/** App widgets use the same message identity and group-rules boundaries as text sends, without recipients. */
export async function sendWidgetOf(context, args, content, injected = {}, state = createSessionState()) {
  if (context.forkOf !== undefined) throw new Error('widget_send is unavailable in a side chat')
  const deps = createDeps(context, injected, state)
  const decoded = await resolveMessagePrefixes(decodeImArgs(args), deps)
  const chatId = await requireChat(decoded, deps)
  const replyToMessageId = decoded.reply_to_message_id ?? null
  const source = replyToMessageId ? await replySourceOf(deps, chatId, replyToMessageId) : null
  if (source?.is_whisper) throw new Error('widget_send cannot publish a reply to a whisper')
  const members = await memberRowsOfMyChat(chatId, deps)
  if (!members.some(member => String(member.user_id) === context.agentId)) throw new Error('widget_send: the agent must be a member of this chat')
  await assertNotTerminalOwnerChat(deps, chatId, members, 'widget_send')
  const widget = parseWidgetMessage(content)
  if (!widget) throw new Error('widget_send: a valid v2 widget is required')
  await requireSeat(deps, chatId)
  const result = await deps.restRpc('send_widget', {
    p_message_id: randomUUID(), p_chat_id: chatId, p_sender_user_id: context.agentId,
    p_text: widget.text, p_app: widget.app, p_view: widget.view, p_data: widget.data ?? null,
    p_reply_to_message_id: replyToMessageId, p_thread_root_id: null,
    ...(widget.height === undefined ? {} : { p_height: widget.height }),
    ...(widget.pin ? { p_pin: true } : {}),
  })
  const row = Array.isArray(result) ? result[0] : result
  if (!row?.message_id || !row?.widget_id) throw new Error('widget_send: the server did not confirm the widget identity')
  // The task timeline draws this send from its arguments and this receipt (sentChatMessagesOf): the chat it landed in and the
  // widget's identity ride here.
  return JSON.stringify({ status: 'sent', message_id: row.message_id, widget_id: row.widget_id, source_link: conversationLink(chatId, row.message_id) })
}

/**
 * A write a chat's folder rule refused (file_put, a file in message_send, a folder made on the way): the server's refusal
 * already names the statement; where an agent reads that chat's rules goes with it, and for a new file, how to put it
 * where they allow. The refusal comes from the attachments service, the REST API, or a device publication (its hint).
 * Any other error as it is.
 */
export function withFolderRulesPointer(error, tool) {
  const code = 'workspace_rule_denied'
  const refused = error instanceof AttachmentsError ? error.code === code
    : error instanceof RpcHttpError ? error.detail?.endsWith(code) : error?.hint === code
  if (refused) {
    error.message += ' — workspace__rules (in the catalog) reads them.'
    if (tool === 'file_put' || tool === 'message_send') error.message += ' Nothing was written: give folder, a path from the top the rules allow (合同/2026).'
  }
  return error
}

// ── MCP server（官方 SDK） ─────────────────────────────────────────
// 不连 transport——便于单测用 InMemoryTransport 接客户端；deps 可注入免 live REST。
export function createGuguImServer(getContext, deps = {}) {
  const server = new McpServer({ name: GUGU_MCP_SERVER_NAME, version: '0.3.0' })
  const state = deps.state ?? createSessionState()
  describeToolFamilies(server, {
    message: 'Send as your owner; invite people and agents to a group, and list those invitations.',
    topic: 'Topics of a chat: open one from a message, list, delete; who is in one, bring others in.',
    group: 'Groups: find, create, leave, settings, avatar, members and roles, join requests, webhooks, announcements, mounted folders.',
    profile: 'Change your own profile; look someone up by their Gugu number.',
    expert: 'Experts (reusable system prompts): find, read, write; put one on yourself.',
    sticker: 'Personal stickers: save images and edit saved stickers only on an explicit owner request.',
  })
  for (const def of TOOL_DEFS) {
    const permissive = MESSAGE_WRITER_TOOLS.has(def.name)
    registerGuguTool(server, { ...def, permissive, preflight: permissive ? preflightGuguMessageArgs : undefined }, async (toolArgs, requestSignal) => {
      const signal = anySignal([deps.signal, requestSignal])
      const current = getContext()
      const context = {
        ...current,
        getAccessToken: () => current.getAccessToken(signal),
        ...(current.runHostAction
          ? { runHostAction: (action) => current.runHostAction(action, signal) }
          : {}),
      }
      const fetchImpl = deps.fetch ?? egress.fetch
      const out = await dispatchTool(context, def.name, toolArgs, {
        ...deps,
        signal,
        fetch: (input, init) => fetchImpl(input, { ...init, signal }),
      }, state).catch((error) => { throw withFolderRulesPointer(error, def.name) })
      if (def.structuredOutput) {
        const text = JSON.stringify({ ...out, link: groupFileLink(out.fileRef.item_id) })
        return { content: [{ type: 'text', text }], structuredContent: out }
      }
      return { content: [{ type: 'text', text: String(out) }] }
    }, deps.trackRequest)
  }
  // tools/list 由组装这台 server 的宿主装一次(acp-engine-utils:session_* / app_* 等域注册完之后),❌ 在这里先装一个
  // 再被覆盖 —— 那一个在产品里从来不生效。
  return server
}

/**
 * 一个已注册工具对模型的样子。TOOL_DEFS 项用真 schema 覆盖(permissive 注册的写类工具否则会广告成无字段的 object),写类广告严格的那份。
 * `$schema` 不广告:每个工具都带同一句 draft-07 URL,MCP 不要求它、模型用不上;Claude 开场 31 个工具为它付 ≈0.7k token,
 * codex 本来就自己去掉(上下文工程第一批,2026-10-07 实测)。
 */
export function advertisedTool(name, tool) {
  const def = TOOL_DEFS.find((candidate) => candidate.name === name)
  const inputSchema = toJsonSchemaCompat(
    def ? (def.writer ? def.schema.strict() : def.schema) : tool.inputSchema,
    {
      strictUnions: true,
      pipeStrategy: 'input',
    },
  )
  delete inputSchema.$schema
  return { name, description: tool.description, inputSchema: withoutUuidPatterns(inputSchema) }
}

// @@@uuid-pattern - zod writes a uuid as format "uuid" plus a ~60-token regex. The format already tells the model, and zod
// validates the call here either way; the regex was paid by every session for every uuid field of a listed tool.
function withoutUuidPatterns(node) {
  if (Array.isArray(node)) return node.map(withoutUuidPatterns)
  if (!node || typeof node !== 'object') return node
  return Object.fromEntries(Object.entries(node)
    .filter(([key]) => !(key === 'pattern' && node.format === 'uuid'))
    .map(([key, value]) => [key, withoutUuidPatterns(value)]))
}

// tools/list 必须枚举 **_registeredTools**,❌ 不能只 map TOOL_DEFS:session_*/app_* 两域是
// 在 createGuguImServer 返回之后注册进同一台 server 的,只 map 本域会把那 15 个工具从清单里藏掉——可调用但模型
// 看不见,等于没有(mcp 车道 2026-08-25 实测抓到)。`listed` 只决定列不列,不决定能不能调。
export function serveToolsList(server, getContext, listed = () => true) {
  server.server.setRequestHandler(ListToolsRequestSchema, () => {
    const tools = Object.entries(server._registeredTools)
      .filter(([name]) => listed(name))
      .map(([name, tool]) => advertisedTool(name, tool))
    const context = getContext()
    log.info({
      transport: context.transport ?? null,
      tools: tools.map((tool) => tool.name),
    }, 'tools/list response')
    return { tools }
  })
}
