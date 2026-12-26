import { registerPasswordBetaTools } from './mcp/password-beta-tools'
import { guguMcpToolScope } from './mcp/password-native-identity'
import { edition } from '@gugu/edition/main'
import { loadInstallationCapabilities } from '@gugu/core/cloud/optionalServices'
import { createLogger } from './lib/logger'
import { registerGuguActivityTools } from './mcp/gugu-activity-tool'
import type { ProjectFileMessage, ProjectFileReplacement, SelectedProjectFile } from './projectFilePublication'
import type { createAttachmentUploadHost } from './attachmentUploadHost'
import { registerGuguWebSearchTool, type SessionWebSearch, type SessionWebSearchSource } from './mcp/gugu-web-search-tool'
import { GENERATE_VIDEO_TOOL, type SessionVideoGeneration } from './mcp/gugu-video-generation'
import { GENERATE_IMAGE_TOOL, type SessionImageGeneration } from './mcp/gugu-image-generation'
import { TRANSCRIBE_AUDIO_TOOL, type SessionAudioTranscription } from './mcp/gugu-audio-transcription'
// ACP 引擎运行时工具 —— 从已删除的 JSON-RPC automation 层(原 rpc/methods/acpEngine.ts)抽出的
// 纯生产函数：引擎配置加载 / provider 凭据 allowlist / 注入式社交桥。
// 由 session-page 会话路径调用。原文件的 registerAcpEngineMethods()(HTTP RPC 端点)随对外
// automation 面一起删除；这些函数只依赖保留的 ipc-bridge + supabase 工厂。

import { getSupabaseAnonKey, getSupabaseUrl } from '@gugu/core/cloud/config'
import { requireRuntimeAuth, resolveGuguHome, type RuntimeAuth, type RuntimeAuthProvider } from '@gugu/core'
import { makeIdentityClient } from './supabase'
import { loadSessionpageCanonicalAgentIdentities } from './sessionpage/sessionpage-agent-identity'
import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js'
import { handFileToSession, sessionSandbox } from './foundation/session-sandbox'
import { admitSandboxedTool } from './permissions/sandboxed-tools'
import { GuguMcpHost, type GuguMcpHostPersistence, type GuguMcpServerFactory } from './gugu-mcp-host'
// @ts-expect-error -- the MCP tool implementation is an untyped ESM module.
import { advertisedTool, createGuguImServer, createSessionState, requireSeatOf, resolveChatIdOf, resolveOwnerGroupOf, sendWidgetOf, serveToolsList, sessionContextOf } from './mcp/gugu-im-server.mjs'
import type { Tool } from '@modelcontextprotocol/sdk/types.js'
import { guguToolsOff, liveGuguServers, registeredTools, switchGuguTools } from './sessionpage/gugu-tools-off'
import { registerGuguWidgetTool } from './mcp/gugu-widget-tool'
import { GUGU_MCP_SERVER_NAME } from './mcp/gugu-mcp-name.mjs'
import { registerGuguScheduleTools } from './mcp/gugu-schedule-tool'
import { registerGuguGroupFolderTools } from './mcp/gugu-group-folder-tool'
import { registerGuguSessionTools, type SessionDispatcher } from './mcp/gugu-session-tool'
import { withResolvedChatId } from './mcp/sessionpage-tool-registrar'
import { registerGuguAppTools } from './mcp/gugu-app-tool'
import { runAppAction } from './mcp/app-tool-host'
import { registerGuguGuideTools } from './mcp/gugu-guide-tool'
import { registerGuguHtmlPreviewTool } from './mcp/gugu-html-preview-tool'
import { registerGuguComputerTools } from './mcp/gugu-computer-tool'
import { agentHomesHome, type ExtensionSkill } from '@gugu/session-core/agents/plugins'
import { GUGU_LISTED_TOOLS, registerGuguCatalogTools, type CatalogTool } from './mcp/gugu-catalog-tools'
import { registerGuguAppSearchTool, type AppSearchHit } from './mcp/gugu-app-search-tool'
import { buildAgentIdentityBlock } from '@gugu/core/local/agent/deviceCommandRuntime'
import type { McpServerOwner } from '@gugu/session-core/mcp'
import type { FileActor, FileContext, FileRef, ResolvedFile } from '@gugu/core/shared/fileResolver'
import type { GuguMcpRequestTracker } from './gugu-mcp-host'
import { anySignal } from '@gugu/core/shared/anySignal'
import { deviceKind } from '../shared/device-kind'
import { PAGE_PICTURE_WINDOW_CALL, pagePicturesInWindow } from './page-picture-window'
import { callWindow } from './server/window-calls'
import { nodeScaleImage } from '@gugu/core/local/files/nodeImagePreview'

export type AcpMcpServer =
  | {
      name: string
      transport?: 'http'
      url: string
      headers: { name: string; value: string }[]
      alwaysLoad?: boolean
      owner?: McpServerOwner
      /** 资源库 → MCP 勾上的那台(见 core 的 SessionMcpServer.library)。 */
      library?: true
    }
  | {
      name: string
      transport: 'stdio'
      command: string
      args?: readonly string[]
      /** Map of MCP env names to references in the child-process environment. */
      env?: Readonly<Record<string, string>>
      cwd?: string
      alwaysLoad?: boolean
      owner?: McpServerOwner
      /** 资源库 → MCP 勾上的那台(见 core 的 SessionMcpServer.library)。 */
      library?: true
    }

export interface AcpEngineRuntimeContext {
  authProvider: RuntimeAuthProvider
  env: NodeJS.ProcessEnv
  signal?: AbortSignal
}

async function getAuthenticatedIdentityClient(context: AcpEngineRuntimeContext) {
  const { accessToken } = await requireRuntimeAuth(context.authProvider, 'ACP identity client')
  return makeIdentityClient(accessToken)
}

// 身份 bootstrap — 新 ACP 会话(session/new,非 resume)的 session system block:agent 是谁 + 它的
// persona(special_focus)。消息 delivery 只携带 message-local facts/body，不再前置身份。
// 与 greeting 的身份块同形(participant_id/special_focus),但不带 DM 专属的行为文案
// (回复契约已由每封投递信封自带,@@@self-describing-deliver)。显示名不进这个块(#6490):它会变,agent 要知道就调 profile_whoami。
export async function buildAgentIdentityBootstrap(
  context: AcpEngineRuntimeContext,
  agentUserId: string,
  /**
   * #5323 调用方已经知道 persona 时直接给 —— 铸身份的那一步知道 persona 为空,
   * 再去 `identity.users` 读一趟纯属重复劳动(真机实测 416 ms,挡在用户面前)。
   * 不给就照旧查库(复用既有身份时 persona 可能被别处改过)。
   */
  known?: { specialFocus: string | null },
): Promise<string> {
  if (known) {
    return buildAgentIdentityBlock({
      guguUserId: agentUserId,
      specialFocus: known.specialFocus,
    }) + '\n'
  }
  const client = await getAuthenticatedIdentityClient(context)
  const { data, error } = await client
    .from('users')
    .select('special_focus')
    .eq('id', agentUserId)
    .maybeSingle()
  if (error) throw new Error(error.message)
  if (!data) return ''
  const row = data as { special_focus: string | null }
  // 模板本体在 core(@@@identity-block-ssot,与 greeting 同源);本层只负责取库里的身份字段。
  return buildAgentIdentityBlock({
    guguUserId: agentUserId,
    specialFocus: row.special_focus,
  }) + '\n'
}


// provider 凭据 allowlist（聚焦 claude + codex；对齐 core 的 safeEnvForAgentSpawn，后续收敛到一处）。
const ENGINE_ENV_ALLOWLIST = [
  'ANTHROPIC_API_KEY',
  'ANTHROPIC_BASE_URL',
  'ANTHROPIC_AUTH_TOKEN',
  'OPENAI_API_KEY',
  'OPENAI_BASE_URL',
  // qwen 的第三个 canonical 变量。这张白名单过的是**用户自己 export 的**环境(不是咕咕注入的那份),
  // 所以缺了它的后果只落在 BYOK:用户 export 的 `OPENAI_MODEL` 被静默丢掉,而 qwen 缺这个键会
  // 直接拒启动(实测 0.22.0,见 capability-bundle 的 `qwen-openai-env`)。
  // 对 codex / opencode 无影响 —— 它们都不读这个变量,各自从自己的配置面取模型。
  'OPENAI_MODEL',
  // gemini 的三个 canonical 变量(实测 0.57.0,#4655)。同 OPENAI_MODEL 那条:这张白名单过的是
  // **用户自己 export 的**环境,缺了它们的后果只落在 BYOK —— 用户 export 的 GEMINI_API_KEY /
  // GOOGLE_GEMINI_BASE_URL / GEMINI_MODEL 被静默丢掉。对其余家无影响(谁都不读这三个名字)。
  'GEMINI_API_KEY',
  'GOOGLE_GEMINI_BASE_URL',
  'GEMINI_MODEL',
  'CLAUDE_CODE_EXECUTABLE',
  'CLAUDE_CODE_AUTO_MODE_MODEL',
] as const

export function providerEnv(source: NodeJS.ProcessEnv): NodeJS.ProcessEnv {
  const env: NodeJS.ProcessEnv = {}
  for (const key of ENGINE_ENV_ALLOWLIST) {
    const v = source[key]
    if (v) env[key] = v
  }
  return env
}

/** The homes an adapter writes its session files under: this process's, and in an account's process the machine's, whose
 * `agent-homes` it uses (config-root.ts @@@agent-homes-shared). */
export function guguHomeEnv(source: NodeJS.ProcessEnv): Record<string, string> {
  return {
    GUGU_HOME: resolveGuguHome(source),
    ...(source.GUGU_MACHINE_HOME ? { GUGU_MACHINE_HOME: source.GUGU_MACHINE_HOME } : {}),
  }
}

type BoundVideoGeneration = Omit<SessionVideoGeneration, 'run'> & {
  run(input: Parameters<SessionVideoGeneration['run']>[0], signal: AbortSignal): ReturnType<SessionVideoGeneration['run']>
}
type BoundImageGeneration = Omit<SessionImageGeneration, 'run'> & {
  run(input: Parameters<SessionImageGeneration['run']>[0], signal: AbortSignal): ReturnType<SessionImageGeneration['run']>
}
type BoundAudioTranscription = Omit<SessionAudioTranscription, 'run'> & {
  run(file: File, diarize: boolean, signal: AbortSignal): ReturnType<SessionAudioTranscription['run']>
}

type RunAppAction = (action: unknown, signal?: AbortSignal, approval?: import('../src/session/shared/extensions/host-actions').AppApprovalDestination) => Promise<unknown>

interface GuguMcpContextBase {
  webSearch?: SessionWebSearch
  expectedOwnerUserId: string
  subjectId: string
  readExecution?: () => Promise<unknown>
  runSessionAction?: (action: unknown, signal?: AbortSignal) => Promise<unknown>
  /** @@@2374 `gugu_session` 的 app_* 动作:写一个会话页 tab 扩展并装上。不需要 owner 令牌。 */
  runAppAction?: RunAppAction
  /** #6615 这张卡的 key(`taskpage:<会话>`):扩展目录按它认会话。 */
  grantKey?: string
  /** Raw session ID stamped by the native bridge creator; never parse grantKey for identity. */
  nativeSessionId?: string
  /**
   * What the owner reads of this session. `session`: its own record (a structured session page), so a message to the owner
   * is committed there. `terminal`: what it prints, so a send into the owner's private chat is refused. Absent: the IM chat.
   */
  ownerReads?: 'session' | 'terminal'
}

/** #6615 会话经 catalog_* 够得到的扩展工具,与此刻被排除在外的程序(问题 16);扩展服务就绪后由宿主设上,没设 = 没有。 */
interface SessionAppCatalog {
  /** `agentUserId`: the calling agent's gugu id, stamped on its program calls (F16 `_meta['gugu/agent']`). */
  tools(grantKey: string, agentUserId?: string, name?: string, forJs?: boolean): Promise<CatalogTool[]>
  /** Every installed App and what this session can do with it now; with `withMarket`, the market's Apps not installed here too. */
  apps(grantKey: string | undefined, withMarket: boolean): Promise<{ apps: AppSearchHit[]; market?: string }>
  /** The skills of the Apps this session reaches now, listed with their tools (an App given after it opened, too). */
  skills(grantKey: string): Promise<ExtensionSkill[]>
}
let sessionAppCatalog: SessionAppCatalog | null = null

export function setSessionAppCatalog(catalog: SessionAppCatalog | null): void {
  sessionAppCatalog = catalog
}

export type GuguMcpContext = GuguMcpContextBase & (
  | {
      kind: 'social'
      supabaseUrl: string
      anonKey: string
      agentId: string
      guguHome: string
      /** Where this session's engine can read a file Gugu saved for it. */
      handFile?: (file: string) => Promise<string>
      /** It runs in the sandbox now: it reads as itself, never the owner's own conversations. */
      sandboxed?: () => boolean
      /** The computer's Gugu home, where it is not the account's own (`agentHomesHome`). */
      machineHome?: string
      getAccessToken: (signal?: AbortSignal) => Promise<string>
      canReadOwnedStickerLibrary?: (signal?: AbortSignal) => Promise<boolean>
      getEditionToolAuth?: (signal: AbortSignal) => Promise<RuntimeAuth | null>
      transcribeAudio?: BoundAudioTranscription
      generateVideo?: BoundVideoGeneration
      generateImage?: BoundImageGeneration
      resolveFile?: (ref: FileRef, actorId: string, options?: Pick<FileContext, 'progress' | 'signal'>) => Promise<ResolvedFile>
      publishFile?: ProjectFilePublish
      attachments?: Pick<ReturnType<typeof createAttachmentUploadHost>, 'declare' | 'drop'>
      runHostAction?: (action: unknown, signal?: AbortSignal) => Promise<unknown>
      /**
       * 有值 = 这条 grant 属于一条**运行时分叉**(侧边聊天),值是来源 agent 的显示名。
       *
       * 分叉拿的是和来源**一模一样**的能力包 —— 同一份系统提示、同一份工具清单。这不是偷懒:
       * 工具清单和系统提示都在模型前缀里,只要有一处不同,分叉继承来的那整段上下文就命中不了
       * 缓存(主会话实测量级 `input=23,695 (+30,208 cached)`),等于每开一次侧边聊天都全价重算。
       *
       * 但分叉**没有咕咕身份**(#3805 不落库),所以 IM 那组工具虽然照常注册,调用一律拒绝 ——
       * 见 gugu-im-server.mjs 的 handler。「注册」与「可执行」在这里被有意拆开:前者是缓存的
       * 代价,后者是身份的边界。❌ 别用「不注册」来实现「不许用」,那会连带打掉缓存。
       */
      forkOf?: string
    }
  | { kind: 'session-only' }
)

export type DesktopGuguMcpHost = GuguMcpHost<GuguMcpContext>

export { applyGuguToolsOff, guguToolsOff, setGuguToolsOffReader } from './sessionpage/gugu-tools-off'

// 侧边聊天(分叉)不带扩展,与原生条目同一条规矩。
function appsFor(context: GuguMcpContext): SessionAppCatalog | null {
  return context.kind === 'social' && context.forkOf === undefined && context.grantKey ? sessionAppCatalog : null
}

/** The tools a session of this context lists natively (GUGU_LISTED_TOOLS and what its role adds); the rest are the catalog's. */
export function guguListedTools(context: GuguMcpContext): Set<string> {
  const listed = new Set<string>(context.webSearch?.available() ? [...GUGU_LISTED_TOOLS, 'web_search'] : GUGU_LISTED_TOOLS)
  if (context.kind === 'social') {
    listed.add(TRANSCRIBE_AUDIO_TOOL)
    listed.add(GENERATE_VIDEO_TOOL)
    listed.add(GENERATE_IMAGE_TOOL)
  }
  return listed
}

/**
 * 一个 MCP 客户端连上来时组装的那台 server。`off` 里的组照常注册、标成不可用;连着的时候开关再变由 `applyGuguToolsOff` 改。
 * 同一份开关下清单不变,模型前缀照样复用。
 */
// A picture is scaled by this process's own decoder, as its previews are (sessionpage/desktop-file-host.ts): Electron main asks its
// window's canvas and never decodes itself; a plain-Node server uses sharp. Electron loads only on use (listing and tests have none).
const scaleImage: typeof nodeScaleImage = async (bytes, contentType, options) => process.versions.electron
  ? (await import('./imagePreview')).rendererScaleImage(bytes, contentType, options)
  : nodeScaleImage(bytes, contentType, options)

// The market's experts, as the App market is read; a plain-Node server has no market.
const expertMarket = process.versions.electron
  ? async () => (await import('./sessionpage/host-api/app-market')).cloudAppMarket()
  : undefined

function buildGuguMcpServer(off: ReadonlySet<string>, ...[getContext, grantSignal, trackHostRequest]: Parameters<GuguMcpServerFactory<GuguMcpContext>>): McpServer {
  const initial = getContext()
  const search = initial.webSearch?.available() ? initial.webSearch : undefined
  const listedTools = guguListedTools(initial)
  const trackRequest: GuguMcpRequestTracker = trackHostRequest
  const imState = createSessionState()
  const server = initial.kind === 'social'
    ? createGuguImServer(() => {
        const latest = getContext()
        if (latest.kind !== 'social') throw new Error('Gugu MCP grant changed context kind')
        return latest
      }, { signal: grantSignal, trackRequest, state: imState, scaleImage, expertMarket })
    : new McpServer({ name: GUGU_MCP_SERVER_NAME, version: '0.3.0' })
  // session_* 与 app_* 两个域(#4191)与社交域同 server 注册:
  // 一条 grant 只要拿得到其中任一半就两个域全部注册,缺的那一半在调用时报错 —— 工具清单不随
  // 同角色的 grant 变,否则每种组合都是一份新的模型前缀。工具面固定、复用前缀,不是按会话的动态授权清单。
  if (getContext().runSessionAction || getContext().runAppAction) {
    // A chat named to session_* / app_* is resolved as message tools resolve it; without a Gugu identity there is no one to ask.
    const socialResolver = (resolveOf: typeof resolveChatIdOf) => async (chatId: string) => {
      const context = getContext()
      if (context.kind !== 'social') throw new Error(`chat_id ${chatId}: naming a chat needs a session with a Gugu identity`)
      return await resolveOf({ ...context, getAccessToken: () => context.getAccessToken(grantSignal) }, chatId)
    }
    const resolveChatId = { chat: socialResolver(resolveChatIdOf), ownerGroup: socialResolver(resolveOwnerGroupOf) }
    const sessionDispatcher: SessionDispatcher | undefined = getContext().runSessionAction
      ? withResolvedChatId(async (action, requestSignal) => {
          const run = getContext().runSessionAction
          if (!run) throw new Error('session_* tools are unavailable for this grant')
          const context = getContext(), spawn = action as { action?: unknown } | null
          const held = context.kind === 'social' && context.sandboxed?.() && spawn?.action === 'spawn' ? { ...spawn, requireSeat: socialResolver(requireSeatOf) } : action
          return run(held, anySignal([grantSignal, requestSignal]))
        }, resolveChatId)
      : undefined
    registerGuguSessionTools(server, sessionDispatcher, trackRequest)
    registerGuguGroupFolderTools(server, sessionDispatcher, trackRequest, resolveChatId.chat)
    registerGuguActivityTools(server, sessionDispatcher, trackRequest)
    // #7221 schedule_* 与 session_* 同一个分派器:给自己排的已安排只作用于这条会话。
    registerGuguScheduleTools(server, sessionDispatcher, trackRequest)
    registerGuguAppTools(
      server,
      getContext().runAppAction
        ? withResolvedChatId((action, requestSignal) => {
            const run = getContext().runAppAction
            if (!run) throw new Error('app_* tools are unavailable for this grant')
            const signal = anySignal([grantSignal, requestSignal])
            const runSession = getContext().runSessionAction
            return runAppAction(
              action,
              getContext(),
              (ready, lifetime, approval) => run(ready, lifetime ?? signal, approval),
              runSession ? (session, lifetime) => runSession(session, lifetime ?? signal) : undefined,
              signal,
            )
          }, resolveChatId)
        : undefined,
      trackRequest,
    )
  }
  registerGuguGuideTools(server)
  // Electron is loaded only when a page is drawn: this server is also built where there is none (listing, tests).
  registerGuguHtmlPreviewTool(server, async (request, signal) => {
    // An account process of the desktop opens no window: its window draws the picture (page-picture-window.ts).
    const pictures = process.env.GUGU_SERVER_MODE === '1' && deviceKind() === 'desktop'
      ? pagePicturesInWindow(ask => callWindow(PAGE_PICTURE_WINDOW_CALL, ask))
      : (await import('./html-render-preview')).pagePictures
    if (!('card' in request)) return pictures.html(request, signal)
    const context = getContext(), catalog = appsFor(context)
    if (context.kind !== 'social' || !catalog || !context.grantKey || !context.agentId) {
      throw new Error('App card preview needs a Gugu identity in an authorized session')
    }
    const lifetime = anySignal([grantSignal, signal])
    const { app, view } = request.card
    const allowed = (await catalog.apps(context.grantKey, false)).apps.find(hit => hit.manifest.id === app && hit.state === 'on')
    lifetime.throwIfAborted()
    if (!allowed?.widgetViews?.some(tab => tab.view === view)) throw new Error('App card is not available to this session')
    return pictures.card(request, context.agentId, lifetime, async (chatId, itemId) => {
      lifetime.throwIfAborted()
      const current = getContext()
      if (current.kind !== 'social' || current.forkOf !== undefined || current.agentId !== context.agentId ||
        current.grantKey !== context.grantKey) throw new Error('App card preview no longer has its session scope')
      // @ts-expect-error -- the shared MCP resolver lives in an untyped ESM module.
      const { fileScopeOf } = await import('./mcp/gugu-im-server.mjs')
      const bound = { ...current, getAccessToken: () => current.getAccessToken(lifetime) }
      const group = await resolveOwnerGroupOf(bound, chatId)
      const scope = await fileScopeOf(bound, { chatId: group, itemId })
      lifetime.throwIfAborted()
      return scope
    })
  }, trackRequest)
  registerGuguComputerTools(server, async () => (await import('./sessionpage/computer-commands')).computerSessionOf(getContext(), async (tool, args, signal) => {
    const context = getContext(), name = `computer-use__${tool}`
    const found = (await appsFor(context)?.tools(context.grantKey!, context.kind === 'social' ? context.agentId : undefined, name, true))?.find(one => one.name === name)
    if (!found) throw new Error('This computer’s own software needs the Computer Use App: find it with catalog_call app_search { query: "computer-use" }, which says what is missing')
    return found.run(args, { signal, requestId: name, sendNotification: async () => {}, sendRequest: () => Promise.reject(new Error('Nobody is asked here')) })
  }, grantSignal), trackRequest)
  if (search) registerGuguWebSearchTool(server, {
    available: search.available,
    run: (query, signal) => {
      const latest = getContext().webSearch
      if (!latest) throw new Error('Web search is unavailable for this session')
      return latest.run(query, anySignal([grantSignal, signal]))
    },
  }, trackRequest)
  // 10-19 Finding an App is app_search's alone (owner: catalog_list lists tools, not Apps); in the catalog, not the native list.
  registerGuguAppSearchTool(server, () => appsFor(getContext())?.apps(getContext().grantKey, true) ?? null)
  registerGuguWidgetTool(server, () => appsFor(getContext())?.apps(getContext().grantKey, false) ?? null, async (args, content) => {
    const context = getContext()
    if (context.kind !== 'social') throw new Error('widget_send needs a Gugu identity')
    return trackRequest(sendWidgetOf({ ...context, getAccessToken: () => context.getAccessToken(grantSignal) }, args, content, {}, imState), 'widget_send')
  })
  registerPasswordBetaTools(server, getContext, trackRequest, grantSignal)
  // What tools/list serves now, and so what catalog_list calls native: one rule for both (a tool this session cannot
  // use is in neither).
  const lists = (name: string) => {
    if (!listedTools.has(name) || registeredTools(server)[name]?.enabled !== true) return false
    const latest = getContext()
    if (name === TRANSCRIBE_AUDIO_TOOL) return latest.kind === 'social' && latest.transcribeAudio?.available() === true
    if (name === GENERATE_VIDEO_TOOL) return latest.kind === 'social' && latest.generateVideo?.available() === true
    if (name === GENERATE_IMAGE_TOOL) return latest.kind === 'social' && latest.generateImage?.available() === true
    return true
  }
  // Last: catalog_list's description names the families of every tool registered above that only the catalog holds.
  registerGuguCatalogTools(server, async (name) => {
    const context = getContext()
    const agentUserId = context.kind === 'social' ? context.agentId : undefined
    const social = context.kind === 'social' && context.forkOf === undefined ? context : null
    const getAuth = social?.getEditionToolAuth
    const session = social && getAuth
      ? { supabaseUrl: social.supabaseUrl, anonKey: social.anonKey, getAuth, signal: grantSignal }
      : null
    if (name && edition.tools.owns(name)) return session ? await edition.tools.list(session, name) : []
    const apps = context.grantKey ? appsFor(context)?.tools(context.grantKey, agentUserId, name) : undefined
    // An unavailable edition service must not hide unrelated public or installed-app catalog entries.
    const [appTools, editionTools] = await Promise.all([apps, !name && session ? edition.tools.list(session).catch(() => []) : []])
    return [...appTools ?? [], ...editionTools]
  }, async () => {
    // #6634 问题 16: the installed Apps this session cannot use, and why — the same states app_search shows.
    const found = await appsFor(getContext())?.apps(getContext().grantKey, false)
    return (found?.apps ?? []).filter((app) => app.state !== 'on').map((app) => `${app.manifest.name} (${app.manifest.id}): ${app.next}`)
  }, async () => {
    const context = getContext()
    return context.grantKey ? await appsFor(context)?.skills(context.grantKey) ?? [] : []
  }, listedTools, lists)
  switchGuguTools(server, off)
  liveGuguServers.add(server)
  const closed = server.server.onclose
  server.server.onclose = () => { liveGuguServers.delete(server); closed?.() }
  serveToolsList(server, getContext, lists)
  return server
}

const listingOnly = async (): Promise<never> => { throw new Error('listing only') }
/** The session-page agent's role, for listing what its server registers (never connected, never run). */
export const LISTING_CONTEXT: GuguMcpContext = {
  kind: 'social', expectedOwnerUserId: '', subjectId: '', supabaseUrl: '', anonKey: '', agentId: '', guguHome: '',
  getAccessToken: listingOnly, runSessionAction: listingOnly, runAppAction: listingOnly,
  webSearch: { available: () => true, run: listingOnly },
}

/**
 * 资源库 → MCP 展开内置那台时列的工具:照会话页 agent 的角色组装一台真的(不连、不执行),列它注册的全部 ——
 * 原生列出的和 catalog 里的都算,开关一律当全开(关掉的也要列出来才能再打开)。
 */
export async function guguMcpTools(): Promise<Tool[]> {
  const context = LISTING_CONTEXT
  const server = buildGuguMcpServer(new Set(), () => context, new AbortController().signal, (work) => work)
  const tools = Object.entries(registeredTools(server)).map(([name, tool]) => advertisedTool(name, tool) as Tool)
  await server.close()
  liveGuguServers.delete(server)
  return tools
}

const mcpLog = createLogger('gugu-mcp-capabilities')

export function createDesktopGuguMcpHost(persistence?: GuguMcpHostPersistence): DesktopGuguMcpHost {
  return new GuguMcpHost<GuguMcpContext>(
    async (...args) => {
      // What a session lists (web search, account tools) follows the installation's answer: wait for it before listing.
      await loadInstallationCapabilities().catch((error: unknown) => mcpLog.error({ error: error instanceof Error ? error.message : String(error) },
        'capabilities() unreadable: this session lists no optional tools until it reconnects'))
      return buildGuguMcpServer(new Set(await guguToolsOff()), ...args)
    },
    (context) => ({
      ownerId: context.expectedOwnerUserId,
      subjectId: context.subjectId,
      // 分叉的 IM 工具「注册但不可执行」—— 台账要照实记,否则一条不能收发消息的 grant 会以
      // 「gugu+session」的面目留在审计里。
      toolScope: guguMcpToolScope(context),
    }),
    persistence,
    undefined,
    (context) => sessionContextOf(context),
    (context, tool, args) => admitSandboxedTool(context.nativeSessionId ? sessionSandbox(context.nativeSessionId) : undefined, tool, args),
  )
}

/** chat, file on this machine, acting agent, its message → the sent message; null when the chat does not keep files here. */
/**
 * `next`: the folder file this is new content for, from the stamp it was read at (message_send with file and file_path).
 * `folder`: where a new file goes (file_put's folder), a path from the top ("" the top); not given, the attachments folder.
 */
type ProjectFilePublish = (chatId: string, file: SelectedProjectFile, actor: string, message: ProjectFileMessage,
  next?: ProjectFileReplacement, folder?: string) => Promise<{ message?: Record<string, unknown> } | null>

export interface BuildSocialBridgeDeps {
  webSearch?: SessionWebSearchSource
  transcribeAudio?: SessionAudioTranscription
  generateVideo?: SessionVideoGeneration
  generateImage?: SessionImageGeneration
  resolveFile?: (ref: FileRef, actor: FileActor, options?: Pick<FileContext, 'progress' | 'signal'>) => Promise<ResolvedFile>
  /** The host's file publisher (the composer's): keeps the file on this device when it keeps what it sends; else null. */
  publishFile?: ProjectFilePublish
  attachments: Pick<ReturnType<typeof createAttachmentUploadHost>, 'declare' | 'drop'>
  getSupabaseUrl?: () => string
  getSupabaseAnonKey?: () => string
  host: DesktopGuguMcpHost
  grantKey: string
  /** Required: which session this is decides whether its calls are held to the sandbox. */
  nativeSessionId: string
  readExecution?: () => Promise<unknown>
  ownerReads?: 'session' | 'terminal'
  runHostAction?: (action: unknown, auth: RuntimeAuth, signal: AbortSignal) => Promise<unknown>
  runSessionAction?: (action: unknown, auth: RuntimeAuth, signal: AbortSignal) => Promise<unknown>
  /** @@@2374 无需 owner 令牌:写文件与装扩展都不代表用户去调任何云端接口。 */
  runAppAction?: RunAppAction
  /** 运行时分叉:来源 agent 的显示名。见 GuguMcpContext.forkOf。 */
  forkOf?: string
}

export async function buildSocialBridge(
  context: AcpEngineRuntimeContext,
  agentUserId: string,
  deps: BuildSocialBridgeDeps,
): Promise<AcpMcpServer[]> {
  try {
    const supabaseUrl = (deps.getSupabaseUrl ?? getSupabaseUrl)()
    const anonKey = (deps.getSupabaseAnonKey ?? getSupabaseAnonKey)()
    const { userId: expectedOwnerUserId } = await requireRuntimeAuth(
      context.authProvider,
      'gugu MCP bridge',
    )
    if (!deps.attachments) throw new Error('Device attachment upload host is required')
    await deps.host.start()
    const getBoundAuth = async (signal?: AbortSignal): Promise<RuntimeAuth> => {
      signal?.throwIfAborted()
      const auth = await requireRuntimeAuth(context.authProvider, 'gugu MCP tool call')
      signal?.throwIfAborted()
      if (auth.userId !== expectedOwnerUserId) {
        throw new Error('gugu MCP owner changed; revoke the old session grant')
      }
      return auth
    }
    const ownsLiveAgent = async (auth: RuntimeAuth, unavailable: string, signal?: AbortSignal) => {
      const identities = await loadSessionpageCanonicalAgentIdentities(auth, [agentUserId]).catch(() => {
        signal?.throwIfAborted()
        throw new Error(unavailable)
      })
      await getBoundAuth(signal)
      // Canonical reads retain archived session cards; owner-delegated effects/reads never use them.
      return identities.some(identity => identity.id === agentUserId && identity.session_archived_at == null)
    }
    const transcription = deps.transcribeAudio
    const video = deps.generateVideo
    const image = deps.generateImage
    const grantContext = {
      kind: 'social' as const,
      expectedOwnerUserId,
      subjectId: agentUserId,
      supabaseUrl,
      anonKey,
      agentId: agentUserId,
      guguHome: resolveGuguHome(context.env),
      machineHome: agentHomesHome(context.env),
      grantKey: deps.grantKey,
      nativeSessionId: deps.nativeSessionId,
      handFile: (file: string) => handFileToSession(deps.nativeSessionId, file),
      sandboxed: () => sessionSandbox(deps.nativeSessionId) !== undefined,
      ...(deps.readExecution ? { readExecution: deps.readExecution } : {}),
      ...(deps.ownerReads ? { ownerReads: deps.ownerReads } : {}),
      ...(transcription ? { transcribeAudio: {
        available: transcription.available,
        run: async (file: File, diarize: boolean, signal: AbortSignal) => {
          const bytes = await transcription.run(file, diarize, getBoundAuth, signal)
          await getBoundAuth(signal)
          return bytes
        },
      } } : {}),
      ...(video ? { generateVideo: {
        available: video.available,
        run: async (input, signal) => {
          const artifact = await video.run(input, getBoundAuth, signal)
          await getBoundAuth(signal)
          return artifact
        },
      } satisfies BoundVideoGeneration } : {}),
      ...(image ? { generateImage: {
        available: image.available,
        run: async (input, signal) => {
          const picture = await image.run(input, getBoundAuth, signal)
          await getBoundAuth(signal)
          return picture
        },
      } satisfies BoundImageGeneration } : {}),
      ...(deps.webSearch ? { webSearch: {
        available: deps.webSearch.available,
        run: async (query: string, signal: AbortSignal) => {
          const output = await deps.webSearch!.run(query, getBoundAuth, signal)
          await getBoundAuth(signal)
          return output
        },
      } } : {}),
      getAccessToken: async (signal?: AbortSignal) => (await getBoundAuth(signal)).accessToken,
      canReadOwnedStickerLibrary: async (signal?: AbortSignal) => {
        const auth = await getBoundAuth(signal)
        return ownsLiveAgent(auth, 'The current Agent’s sticker authorization could not be verified', signal)
      },
      getEditionToolAuth: async (signal: AbortSignal) => {
        const auth = await getBoundAuth(signal)
        if (deps.forkOf !== undefined || !edition.tools.offeredTo(auth.accessToken)) return null
        return await ownsLiveAgent(auth, 'The current Agent could not be verified', signal) ? auth : null
      },
      ...(deps.resolveFile ? { resolveFile: (ref: FileRef, actorId: string, options?: Pick<FileContext, 'progress' | 'signal'>) => deps.resolveFile!(ref, { accountId: expectedOwnerUserId, actorId }, options) } : {}),
      ...(deps.publishFile ? { publishFile: async (...args: Parameters<ProjectFilePublish>) => {
        await getBoundAuth()
        return deps.publishFile!(...args)
      } } : {}),
      attachments: {
        declare: async (request: Parameters<BuildSocialBridgeDeps['attachments']['declare']>[0]) => {
          await getBoundAuth()
          return deps.attachments.declare(request)
        },
        drop: async (messageId: string) => { await getBoundAuth(); return deps.attachments.drop(messageId) },
      },
      ...(deps.forkOf === undefined ? {} : { forkOf: deps.forkOf }),
      ...(deps.runHostAction
        ? { runHostAction: async (action: unknown, signal?: AbortSignal) => {
            const result = await deps.runHostAction!(action, await getBoundAuth(signal), signal!)
            signal?.throwIfAborted()
            return result
          } }
        : {}),
      ...(deps.runAppAction ? { runAppAction: deps.runAppAction } : {}),
      ...(deps.runSessionAction
        ? { runSessionAction: async (action: unknown, signal?: AbortSignal) => {
            const result = await deps.runSessionAction!(action, await getBoundAuth(signal), signal!)
            signal?.throwIfAborted()
            return result
          } }
        : {}),
    }
    const grant = await deps.host.grant(deps.grantKey, grantContext)
    return [{
      name: GUGU_MCP_SERVER_NAME,
      transport: 'http',
      url: grant.url,
      headers: [{ name: 'Authorization', value: `Bearer ${grant.capability}` }],
      alwaysLoad: true,
      owner: 'gugu',
    }]
  } catch (err) {
    throw new Error(`gugu MCP bridge unavailable: ${(err as Error).message}`)
  }
}

export async function buildSessionOnlyBridge(
  context: AcpEngineRuntimeContext,
  subjectId: string,
  deps: Pick<BuildSocialBridgeDeps, 'host' | 'grantKey' | 'nativeSessionId' | 'runSessionAction' | 'runAppAction'>,
): Promise<AcpMcpServer[]> {
  if (!deps.runSessionAction) throw new Error('session_* action dispatcher is required')
  const { userId: expectedOwnerUserId } = await requireRuntimeAuth(
    context.authProvider,
    'gugu session MCP bridge',
  )
  await deps.host.start()
  const getBoundAuth = async (signal?: AbortSignal): Promise<RuntimeAuth> => {
    signal?.throwIfAborted()
    const auth = await requireRuntimeAuth(context.authProvider, 'session_* MCP tool call')
    signal?.throwIfAborted()
    if (auth.userId !== expectedOwnerUserId) {
      throw new Error('gugu session MCP owner changed; revoke the old session grant')
    }
    return auth
  }
  const grant = await deps.host.grant(deps.grantKey, {
    kind: 'session-only',
    nativeSessionId: deps.nativeSessionId,
    expectedOwnerUserId,
    subjectId,
    runSessionAction: async (action, signal) => {
      const result = await deps.runSessionAction!(action, await getBoundAuth(signal), signal!)
      signal?.throwIfAborted()
      return result
    },
    // #6387 调用方传了扩展分派器就接上 —— 从前这里只挑了 session 那半,于是侧边聊天里的
    // app_* 全部报「unavailable」,哪怕调用方明明给了分派器。
    ...(deps.runAppAction ? { runAppAction: deps.runAppAction } : {}),
  })
  return [{
    name: GUGU_MCP_SERVER_NAME,
    transport: 'http',
    url: grant.url,
    headers: [{ name: 'Authorization', value: `Bearer ${grant.capability}` }],
    alwaysLoad: true,
    owner: 'gugu',
  }]
}
