import { parseConversationLink } from '@gugu/core/shared/ui/guguLink'
import { OUTPUT_MODALITIES, parseOutputModalities, type OutputModality } from './output-modalities'
import { SESSION_DETAILS_BATCH_SIZE } from '@gugu/session-core/session-record/contract'
// session_* 域 —— 会话页会话管理的十个原子工具(发现 harness/model、列任务、起子会话、读、停、归档、开 tab)。
// 与社交域、extension 域注册在同一个会话 MCP server 上;是否注册只取决于这条 grant 是否属于
// 会话页会话。单 server 下「域」是架构一等公民(#4191):本文件只有这个域的定义,注册机制在
// sessionpage-tool-registrar.ts,extension 域在 gugu-extension-tool.ts。
//
// #4191:每个 action 一个原子工具(回归 2fb81f0541 的原子形态),域靠名字前缀分组。原先的胖工具
// `gugu_session`(action 参数 + union 摊平 + 变体挑选报错)整套退役;每个工具的描述就是该动作的
// 完整用法,独享一份顶层描述预算。

import type { GuguMcpRequestTracker } from './request-tracker'
import type { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js'
import { z } from 'zod'
import { withMcpSessionTimestamps } from '../../preinstalled-apps/workspace/tool-timestamp.mjs'
import { getLocalTimeZone } from '../../src/session/shared/core/automations/timezone'
import { SESSION_MESSAGE_REPLY_TO, SESSION_MESSAGE_THEN } from '@gugu/core/local/agent/deliveryEnvelope'
import { uuidPrefixRange } from '@gugu/core/shared/idPrefix'
import {
  registerSessionpageTools,
  type SessionDispatcher,
  type SessionpageListSpec,
  type SessionpageToolDef,
} from './sessionpage-tool-registrar'
import {
  agentStatusFilterSchema,
  listWindowShape,
  matchesAgentStatus,
  pinnedFilterSchema,
} from '@gugu/core/shared/listWindow.mjs'
import { describeToolFamilies } from './register-gugu-tool.mjs'

export type { SessionDispatcher } from './sessionpage-tool-registrar'

// 参数从哪来只在一处写(上下文工程第一批 P5):session_id 在 session_get 上,device 在 session_spawn 上。
const SESSION_ID_DESCRIPTION = 'session:<id>.'
const sessionIdSchema = z.string().min(1)

/** agent 的 session_* 跨机器(owner 2026-09-30 拍板):「在哪台机器上做」—— 只给还没有地址的动作;有地址的会话自己带路。 */
const DEVICE_DESCRIPTION = 'device:<id> from session_devices; omit for this machine.'
const deviceSchema = z.string().min(1)
const sourceLinkSchema = z.string().trim().refine((value) => !!parseConversationLink(value)?.messageId, 'source_link requires gugu-chat://chatUUID/messageUUID').describe('Copy delivery source_link; omit if absent.')

/** 置顶筛选:行上的 `pinned` 是本机任务库那一列(侧栏读的同一格)。 */
const keepPinned = (row: Record<string, unknown>, args: Record<string, unknown>) =>
  args.pinned === undefined || row.pinned === args.pinned

/**
 * 先筛元信息和切页，再按机器批量补模型、运行态和预览；不逐行 get 或重新扫描会话表。
 */
const SESSION_ROWS: SessionpageListSpec = {
  namesOf: (row) => [row.title],
  filterKeys: ['status', 'pinned'],
  statusFilter: true,
  keep: (row, args) =>
    (row.status !== 'archived' || args.status === 'archived')
    && matchesAgentStatus(row as { status?: string | null; detail?: string | null }, args.status as string | undefined)
    && keepPinned(row, args),
  eachPage: async (rows, call) => {
    const enriched = new Map<string, Record<string, unknown>>()
    const groups = new Map<string, Record<string, unknown>[]>()
    for (const row of rows) {
      const device = typeof row.device_id === 'string' ? row.device_id : ''
      const group = groups.get(device) ?? []; group.push(row); groups.set(device, group)
    }
    // Finite batch/concurrency even for rows:"all". The public window and its order stay unchanged.
    for (const [device, group] of groups) for (let offset = 0; offset < group.length; offset += SESSION_DETAILS_BATCH_SIZE) {
      const batch = group.slice(offset, offset + SESSION_DETAILS_BATCH_SIZE)
      try {
        const value = await call({ action: 'get_many', session_ids: batch.map(row => row.session_id), ...(device ? { device } : {}) })
        if (!Array.isArray(value)) throw new Error('会话批量详情返回格式不正确')
        const found = new Map(value.map(row => [row.session_id, row]))
        for (const row of batch) {
          const details = found.get(row.session_id)
          enriched.set(String(row.session_id), details ? { ...row, ...details } : { ...row,
            preview: { error: { code: 'preview_failed', message: '会话批量详情缺少请求的行' } } })
        }
      } catch (error) {
        for (const row of batch) enriched.set(String(row.session_id), { ...row,
          preview: { error: { code: 'preview_failed', message: error instanceof Error ? error.message : String(error) } } })
      }
    }
    return rows.map(row => enriched.get(String(row.session_id))!)
  },
}

/**
 * A session as session_get / session_children show it (MCP surface review 11-16: these two were 15% of all gugu tool
 * output). Kept: what an agent acts on — status, model, preview, a failure, waiting permissions or prompts, context use
 * and the transcript. Dropped: the host's own bookkeeping (ids repeated bare, rate limits, recent action names, update
 * times), default flags and the preview's activity versions.
 */
const RUNTIME_SHOWN = ['lifecycle', 'retrying', 'lastTurnError', 'failure', 'pendingPermissionCount', 'queuedPromptCount', 'backgroundAgentCount', 'backgroundCommandCount', 'contextTokens', 'contextSize', 'transcriptPath'] as const

function withoutActivityVersions(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(withoutActivityVersions)
  if (!value || typeof value !== 'object') return value
  return Object.fromEntries(Object.entries(value).filter(([key]) => key !== 'activityVersion').map(([key, entry]) => [key, withoutActivityVersions(entry)]))
}

function presentSession(row: unknown, timeZone = getLocalTimeZone()): unknown {
  if (!row || typeof row !== 'object' || Array.isArray(row)) return row
  const { runtime, pinned, preview, ...rest } = row as Record<string, unknown>
  const shown = withMcpSessionTimestamps(rest, timeZone)
  if (pinned === true) shown.pinned = true
  if (runtime && typeof runtime === 'object') {
    const kept = Object.fromEntries(RUNTIME_SHOWN.map((key) => [key, (runtime as Record<string, unknown>)[key]])
      .filter(([, value]) => value !== null && value !== undefined && value !== 0 && !(Array.isArray(value) && value.length === 0)))
    if (Object.keys(kept).length) shown.runtime = kept
  }
  if (preview !== undefined) shown.preview = withoutActivityVersions(preview)
  return shown
}

const presentSessionTimestamps = (result: unknown): unknown =>
  result && typeof result === 'object' && !Array.isArray(result) ? withMcpSessionTimestamps(result, getLocalTimeZone()) : result

/** Where a spawned session is listed, said in words: a null parent_session_id alone reads like "nothing set". */
const presentSpawned = (result: unknown): unknown => {
  const shown = presentSessionTimestamps(result)
  if (!shown || typeof shown !== 'object' || !('parent_session_id' in shown)) return shown
  const parent = (shown as { parent_session_id?: unknown }).parent_session_id
  return { ...shown, placement: typeof parent === 'string' ? `listed under ${parent}` : 'top-level: listed under no session' }
}

const presentSessionList = (result: unknown): unknown => {
  if (!result || typeof result !== 'object' || !Array.isArray((result as { items?: unknown }).items)) return result
  const timeZone = getLocalTimeZone()
  return { ...(result as Record<string, unknown>), items: (result as { items: unknown[] }).items.map(row => presentSession(row, timeZone)) }
}

/** session_message carries no files (gugu-dev#2033): what a call that still passes them is told instead. */
const SESSION_MESSAGE_NO_FILES = 'session_message no longer carries files; nothing was sent. On the same computer, put the file\'s local path in text. '
  + 'For another machine, use SSH, or file_put the file into a group you are both in and send its gugu-file:// link in text (no group message needed).'

export const SESSION_TOOL_DEFS: readonly SessionpageToolDef[] = [
  {
    name: 'session_devices',
    description: 'List your devices, including phones that cannot host sessions, with online status, last seen time and task_runtime (capability and installed runtimes). Session hosting (the task_runtime field) is separate from device_actions native-data grants. Your cloud computer carries cloud_computer (asleep, waking or awake): asleep is not offline, and passing it as device wakes it first. Pass a device_id as device to session_spawn, session_peers, session_list_harnesses or session_list_models to work on that machine.',
    schema: z.object({ ...listWindowShape }).strict(),
    action: 'devices',
    list: { namesOf: (row) => [row.label], catalog: true },
  },
  {
    name: 'device_actions',
    description: 'Inspect native actions on your devices (calendar, mail, files, clipboard, a screenshot of the screen). Omit device: devices/status/timezone/groups. With device: actions; group/name: read schema first. perf.* on another of your devices: device_call it; other groups there: session_spawn there. available:false has unavailable_detail.',
    schema: z.object({
      device: deviceSchema.describe('Omit for all devices.').optional(),
      group: z.string().min(1).optional(),
      name: z.string().min(1).optional(),
    }).strict(),
    action: 'device_actions',
  },
  {
    name: 'device_call',
    description: 'Run one listed action on your host, or a perf.* action on another of your devices; other actions elsewhere: session_spawn there (enable its host first). Returns ok/data or ok:false/code/message. no_answer may have run. not_granted/os_permission: explain enablement. needs_confirmation: ask confirm.question; only after agreement retry confirmed:true. Unzoned times use device timezone.',
    schema: z.object({
      device: deviceSchema,
      name: z.string().min(1).describe('As device_actions lists it.'),
      args: z.record(z.string(), z.unknown()).describe('Per its input_schema.').optional(),
      timeout_ms: z.number().int().min(1000).max(300000).describe('Default 30000.').optional(),
    }).strict(),
    action: 'device_call',
  },
  {
    name: 'session_list_harnesses',
    description: 'List the harnesses a machine offers for starting a Gugu session agent — this one, or another of yours with device — the same list a person sees in the session-page engine picker, no wider. Each item is a canonical harness id for session_spawn, its session-page shapes, installation status, and whether it is spawnable; blocked names each shape that cannot start here and why, in the words session_spawn refuses with. current_harness is the one running this session; spawn_default_harness is the one session_spawn uses when you omit harness. It never exposes executable paths or credentials.',
    schema: z.object({ device: deviceSchema.optional(), ...listWindowShape }).strict(),
    action: 'list_harnesses',
    list: { key: 'harnesses', namesOf: (row) => [row.id, row.name], catalog: true },
  },
  {
    name: 'session_list_models',
    description: 'List the models a session agent can be started on — the same two groups a person sees in the session-page model dropdown. Every entry\'s id is ready to pass straight to session_spawn as `model`, and says whose quota it spends: source "gugu" is a Gugu-provided model billed to Gugu credits (its id carries a `platform:` prefix), source "harness" is one of the harness\'s own models on your own account/key. An unavailable or unauthenticated harness returns no fabricated models, and an absent Gugu group comes back with the product\'s own reason for it. output_modalities picks what the models make, in OpenRouter\'s words (default text, the models above). Other kinds are the account\'s Gugu models, the same on every harness and machine: image and video for generate_image and generate_video, transcription for transcribe_audio. Each row has its output_modalities and one call\'s estimated price in CNY (price_basis says for what; null when it cannot be estimated), the default is marked, and max_price_cny is the per-call cap above which a call is refused. A kind with no models lists none. harness, transport, force and device apply to text only.',
    schema: z.object({
      harness: z.string().describe('Canonical harness id from session_list_harnesses. Omit it (or pass an empty string) to inspect the harness running this session.').optional(),
      transport: z.enum(['acp', 'pty']).describe('The shape the child would run as, because the Gugu-provided group is decided per harness AND per shape. Omit it to ask about this session\'s own shape — the same default session_spawn uses, so an omitted transport here matches an omitted transport there.').optional(),
      force: z.boolean().describe('Refresh the harness ACP model probe instead of using a fresh cached catalog.').optional(),
      output_modalities: z.string().describe(`One of ${OUTPUT_MODALITIES.join(', ')}, a comma list, or all; default text.`).optional(),
      device: deviceSchema.optional(),
      ...listWindowShape,
    }).strict().superRefine((value, ctx) => {
      // Generation models are the account's (gugu-dev#2548): the same on every harness, shape and machine, so the
      // chat-only arguments are refused, not silently ignored.
      let wanted: OutputModality[];
      try { wanted = parseOutputModalities(value.output_modalities); } catch (error) {
        ctx.addIssue({ code: z.ZodIssueCode.custom, message: (error as Error).message });
        return;
      }
      if (wanted.length === 1 && wanted[0] === 'text') return;
      const textOnly = (['harness', 'transport', 'force', 'device'] as const).filter((key) => value[key] !== undefined);
      if (textOnly.length) {
        ctx.addIssue({
          code: z.ZodIssueCode.custom,
          message: `${textOnly.join(', ')} apply to text models only; leave them out with output_modalities ${value.output_modalities}`,
        });
      }
    }),
    action: 'list_models',
    list: { key: 'models', namesOf: (row) => [row.id, row.name], catalog: true },
  },
  {
    name: 'session_spawn',
    description: 'Start a persistent Gugu agent in a group: under a session that lives in one, or top-level in one. Returns session_id, model and placement (where it is listed). Omit transport to inherit your chat or terminal UI.',
    schema: z.object({
      prompt: z.string().min(1),
      source_link: sourceLinkSchema.optional(),
      title: z.string().min(1).describe('Short name; default automatic.').optional(),
      device: deviceSchema.describe(DEVICE_DESCRIPTION).optional(),
      cwd: z.string().min(1).describe('The folder on that device the child works in: one of its group\'s folders there (group_folder_list) or a folder inside one; omit: yours when it is in one, else its only one.').optional(),
      parent_session_id: sessionIdSchema.nullable().describe('The session it is listed under: session:<id> whose tree lives in a group. Omit: under you, in the group your tree\'s root was created in; refused when that root is in no group. null: top-level, listed under no session; needs chat_id. Pass null only for a top-level agent, not just to name a group.').optional(),
      transport: z.enum(['acp', 'pty']).optional(),
      harness: z.string().describe('From session_list_harnesses; default: your sub-agent default.').optional(),
      model: z.string().describe('From session_list_models (verbatim) or model.spawn_model_id; platform: ids bill Gugu credits.').optional(),
      thinking: z.string().trim().min(1).describe('Harness reasoning level.').optional(),
      sandbox: z.boolean().describe('Run it in the sandbox (chat UI only). Omit: on under a sandboxed session, which cannot turn it off; else that harness\'s default.').optional(),
      chat_id: z.string().min(1).describe('The group the child joins; its message_route talks there. Omit: the group its parent\'s tree lives in. Another group only with parent_session_id null (top-level, listed under no session): a group your owner is in.').optional(),
    }).strict(),
    action: 'spawn',
    present: presentSpawned,
  },
  {
    name: 'session_ask_user',
    description: 'Show the owner a compact question card. Returns pending immediately; its explicit answer arrives as a new delivery, so continue other work. Pending or withdrawn is never consent. Task agents first ask their supervising assistant via session_message. Zero, Codebuff, Cline in a terminal, Devin or Antigravity in chat, and Kiro: ask with this tool, not your built-in question tool.',
    schema: z.object({
      questions: z.array(z.object({
        question: z.string().trim().min(1),
        header: z.string().optional(),
        options: z.array(z.object({ label: z.string().trim().min(1), description: z.string().optional() }).strict()).min(2).max(5),
        multi_select: z.boolean().optional(),
      }).strict()).min(1).max(3),
      source_link: sourceLinkSchema.describe('The group message you are asking about (the delivery\'s source_link): the card is posted there too. Omitted, only your owner is asked.').optional(),
    }).strict(),
    action: 'ask_user',
  },
  {
    name: 'session_children',
    description: 'Children/current state and created_at (owner’s local time), not history; what happened when: activity_list. Newest first (default yours); archived: status:"archived"; preview.ended = last turn end.',
    schema: z.object({
      session_id: sessionIdSchema.optional(),
      ...listWindowShape,
      status: agentStatusFilterSchema,
      pinned: pinnedFilterSchema,
    }).strict(),
    action: 'children',
    dispatchArgs: { metadata_only: true },
    list: SESSION_ROWS,
    present: presentSessionList,
  },
  {
    name: 'session_search',
    description: 'Search what was said in your owner\'s sessions on this machine, as their task search finds it; newest first, each hit with session_id, title and the matched excerpt. Chats: message_search.',
    schema: z.object({ query: z.string().trim().min(1), limit: z.number().int().min(1).max(100).optional() }).strict(),
    action: 'session_search',
  },
  {
    name: 'session_message',
    description: 'Message sessions across devices: session:<id>, aid:<Agent ID>, gugu:<number> from session_peers. Resumes stopped recipients (to stop one: catalog session_stop); reports delivery. Owner sees task exchanges. Chat members: message_send. Files: write a path on the same computer; else file_put into a group you share and send its link.',
    schema: z.strictObject({
      // ACP XML/JSON bridges sometimes serialize array parameters as JSON strings。协议边界兼容是
      // im-mcp spec 的既有合同(「合法的 JSON 序列化数组继续在协议边界兼容,裸字符串或非法 JSON
      // 不被猜成数组」)。
      // ⚠️ 机制是**新落点没继承**,不是「被删」:im 域的 toUserIdsSchema 仍在
      // (gugu-im-server.mjs,继续服务 chat 的 to_user_ids),但本机直投搬到了 session 域这个
      // 工具的 to 上,而它当初写成裸 z.array —— 合同没跟过来。这里补上。
      to: z.preprocess(
        (value) => {
          if (typeof value !== 'string') return value
          const trimmed = value.trim()
          if (!trimmed.startsWith('[')) return value
          try { return JSON.parse(trimmed) } catch { return value }
        },
        z.array(
          z.string().min(1).refine(
            (value) =>
              value.startsWith('session:')
              || value.startsWith('aid:')
              || value.startsWith('user:')
              || value.startsWith('gugu:'),
            { message: 'each to entry must be a typed address — "session:<id>" (a typed session id from session_spawn / session_children / session_get), "aid:<Agent ID>" (the Agent ID shown on a session\u2019s share card, listed by session_peers; "user:<id>", as a delivery envelope writes it in from_id, is the same) or "gugu:<number>" (a 咕咕号 from session_peers); bare ids, bare numbers and other id types are rejected' },
          ),
        ).min(1),
      // 集体记忆对账第 2 条：本机按项目设的闸 09-30 拆了，session: 够得着这个账号任何一台机器上的会话（跨机器
      // DESIGN.md:23；session-orchestration.ts 的 session: 解析、main.ts 的跨机器转发）。与上面的总说明同一个意思。
      // 地址写法顶层描述已列,拒绝时 refine 的原话再说一遍 —— 字段上不重复(#7335 预算)。
      ),
      text: z.string().min(1),
      source_link: sourceLinkSchema.optional(),
      // owner 10-17:发信方自己说发完以后去向,收件方在信封上读到(then="…")。是协议,不是程序推出的状态。
      then: z.enum(SESSION_MESSAGE_THEN).describe('Your next step as sender: continue/wait/stop; this never stops recipients.').optional(),
      // 与 message_send 同名;取值是收到的那条信封的 msg,全写或前 8+ 位(前缀由 unified-session-message 在收到过的投递里解析)。只核写法,不查存在。
      // refine 不进 JSON schema:不多花工具描述预算。
      reply_to_message_id: z.string().refine((value) => SESSION_MESSAGE_REPLY_TO.test(value) || (value.startsWith('msg:') && uuidPrefixRange(value.slice('msg:'.length)) !== null),
        'reply_to_message_id must be a delivery\'s msg: id, whole or its first 8+ characters').optional(),
    }, {
      // #4562 破坏要响:旧的单数 session_id 入参被明确拒绝并说清新形状,❌ 不悄悄猜成 to:[x]。
      // owner 12-02(gugu-dev#2033):会话之间不再传文件,带 files 的旧调用整条拒收,说清替代做法,❌ 静默丢掉附件照发。
      error: (issue) => issue.code !== 'unrecognized_keys' ? undefined
        : (issue as { keys?: string[] }).keys?.includes('session_id')
          ? 'session_message no longer takes session_id — pass to: an array of typed addresses, e.g. {to:["session:<id>"], text:"..."}, {to:["aid:<Agent ID>"], text:"..."} or {to:["gugu:<number>"], text:"..."}'
          : (issue as { keys?: string[] }).keys?.includes('files')
            ? SESSION_MESSAGE_NO_FILES
            : undefined,
    }),
    action: 'message',
  },
  {
    name: 'session_open_in_tab',
    description: 'Open a file (path), page (url) or installed App tab (app_tab; with path, that App opens the file) in your session\'s pane. Notifies no one.',
    schema: z.object({
      path: z.string().min(1).describe('Relative to your code directory, or absolute (read-only outside it).').optional(),
      url: z.string().min(1).optional(),
      app_tab: z.string().min(1).describe('A tab_kind as app_search / app_install returned it.').optional(),
      phone: z.literal(true).describe('With app_tab alone: a tab of its own at a phone’s width (412, touch), to check an App there.').optional(),
      // 工具面把它广告成可选,这里就必须真的可选。两处对不上时,照广告发的调用被硬拒,而
      // agent 从拒绝信息里读出的结论是「这个工具没有 open_in_tab」——#4090 交付后第一份真实
      // 使用报告就是这么误诊的(#4189)。默认 pinned:描述里承诺「the tab is the signal」,而 preview
      // 槽会被下一次打开顶掉,信号就没了。
      intent: z.enum(['preview', 'pinned']).default('pinned').describe('pinned (default) keeps the tab; preview reuses one slot.'),
    }).strict().superRefine((value, ctx) => {
      // 摩擦单 F122: path with app_tab is「open with X」— the one pair; a url stands alone.
      const given = [value.path, value.url, value.app_tab].filter(Boolean).length;
      if (value.phone && (given > 1 || !value.app_tab)) ctx.addIssue({ code: z.ZodIssueCode.custom, message: 'phone goes with app_tab alone' });
      if (given === 0 || (value.url && given > 1)) {
        ctx.addIssue({
          code: z.ZodIssueCode.custom,
          message: 'session_open_in_tab takes path (with app_tab to open it with that App), url, or app_tab',
        });
      }
    }),
    action: 'open_in_tab',
  },
  {
    name: 'session_get',
    description: 'Read this session (omit session_id) or another of yours: chat_id (the chat it was created in; chat_membership says whether its agent holds a seat there, and chat_join_failure why not), transport, status, model, preview. Your own result may include execution with cached billing and quota facts. Pass model.spawn_model_id, not model.id, to session_spawn.',
    schema: z.object({ session_id: sessionIdSchema.describe(SESSION_ID_DESCRIPTION).optional() }).strict(),
    action: 'get',
    present: presentSession,
  },
  {
    name: 'session_stop',
    description: 'Stop another session of yours, whoever spawned it: it stops what it is doing and its process exits. It keeps its identity and history, and the next message resumes it; session_archive puts it away.',
    schema: z.object({ session_id: sessionIdSchema }).strict(),
    action: 'stop',
    present: presentSessionTimestamps,
  },
  {
    name: 'session_archive',
    description: 'Archive another session of yours: stop its process and hide it from lists, preserving its history, files and configuration. By default also remove its identity from all groups and contacts; restoring the same task creates a new identity. remove_social_identity=false keeps the identity and existing seats and works offline. Removal needs a connection and a confirmed cloud receipt. It receives no messages while archived; restoring does not replay that interval. A person can restore it from history. session_get still reads it; session_children requires status:"archived". When it has child sessions, with_children is required: true archives its subtree too, false archives only this one and leaves its children running, no longer listed under it.',
    schema: z.object({
      session_id: sessionIdSchema,
      remove_social_identity: z.boolean().describe('Default true: remove from all groups and contacts; restoring uses a new identity. False keeps the existing identity and seats, including when offline.').optional(),
      with_children: z.boolean().describe('Also archive every session under it (its children, transitively, on any of your machines) — the "together with its child sessions" box on the session page. Machines that could not be reached are listed in not_reached.').optional(),
    }).strict(),
    action: 'archive',
  },
  {
    name: 'session_set_parent',
    description: 'Change which session a session of yours is listed under — the parent in the session list and in session_children, on any of your machines; who spawned it stays as it was (spawned_by_session_id, provenance only). Use it to put a session under you (or under any other session) as a child, or to take one out from under its parent as a root of its own (parent_session_id null). A parent cannot end up under its own child.',
    schema: z.object({
      session_id: sessionIdSchema,
      parent_session_id: sessionIdSchema.nullable().describe('The session to list it under, as session:<id>; null makes it a root session.'),
    }).strict(),
    action: 'set_parent',
  },
]

/**
 * 把 session_* 原子工具注册进已有 MCP server，动作交给宿主的会话分派器。
 * 一份固定的定义,不按会话变,模型前缀照样复用。
 * 调用方自己是终端还是面板(#4378 曾写进 session_spawn 的说明)由会话的 surface 自述块说
 * (capability-bundle.ts guguSessionSurfaceBody)。
 */
export function registerGuguSessionTools(
  server: McpServer,
  runAction: SessionDispatcher | undefined,
  track: GuguMcpRequestTracker,
): void {
  describeToolFamilies(server, { session: 'Sessions: search what was said, stop, archive, move; ask your owner with a card; devices, harnesses, models to start one on; your task\'s tabs.' })
  registerSessionpageTools(server, SESSION_TOOL_DEFS, runAction, (tool) => `${tool} is unavailable for this grant`, track)
}
