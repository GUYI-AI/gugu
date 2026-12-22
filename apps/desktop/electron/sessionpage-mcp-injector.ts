// The session page's MCP injector, split out of main.ts: what an ACP session start gets from the host (the gugu MCP
// bridge, identity and platform blocks, the platform model, the materialized capabilities, and the chat-page first
// turn), for a runtime fork (side chat), a session without a provisioned identity, and a provisioned one. main.ts
// still registers it at the same place, `emdash.setEmdashMcpInjector(createSessionpageMcpInjector({ ... }))`, inside
// app.whenReady's `if (emdash)` block; the arrow keeps its parameters, their default and its async-ness.
import { resolveGuguHome, type RuntimeAuth, type RuntimeAuthProvider } from '@gugu/core'
import type { FirstTurnRender } from '@gugu/core/local/agent/firstTurnRender'
import { createLogger } from './lib/logger'
import { resolveSessionPermissionMode } from '@gugu/session-core/acp'
import { SESSION_CONTEXT_BY_HOOK, withSessionContext } from '@gugu/session-core/agents/plugins/helpers'
import { GUGU_MCP_SERVER_NAME } from './mcp/gugu-mcp-name.mjs'
import {
  mcpService,
  type EmdashSessionStartInfo,
} from './sessionpage/host-api/session-state'
import type { hostedMcpToolsListedGate } from './sessionpage/mcp-ready-gate'
import { sessionBundleModelFor } from './sessionpage/sessionpage-platform-model'
import { isConnectionLaunch } from './sessionpage/connection-model-launch'
import type { SessionpagePlatformHooks } from './sessionpage/sessionpage-platform-hooks'
import {
  buildSessionBundle,
  sessionAppDelivery,
  sessionBundleUserMcpFor,
  loadSessionAcpCapabilities,
  PRODUCT_CAPABILITY_PACKAGES,
  providerDeliversModelViaConfigFile,
  providerUsesSessionProcessConfig,
  sessionAcpConfigByVersion,
} from './capability-bundle'
import { applySessionMaterialization, skillUnmountedNotice } from './session-materialization'
import { requireRuntimeAuth } from '@gugu/core/cloud/runtimeAuthProvider'
import { isRetiredAssistant } from './sessionpage/retired-assistant'
import {
  buildAgentIdentityBootstrap,
  buildSessionOnlyBridge,
  type BuildSocialBridgeDeps,
  type DesktopGuguMcpHost,
} from './acp-engine-utils'
import { GUGU_PLATFORM_BLOCK, buildSessionpageChatContextBlock } from './product-platform-prompt'
import { resolveRuntimeForkSource } from './sessionpage/sessionpage-session-agent'
import { writeCapabilityLoadReport } from './capability-report-store'
import { sessionpageSurfaceKey } from './sessionpage/session-surface'

type EmdashBridgeModule = typeof import('./sessionpage/emdash-main-bridge')
/** The injector `setEmdashMcpInjector` takes: the arrow's parameters are typed from it, as when it was written inline. */
type SessionpageMcpInjector = NonNullable<Parameters<EmdashBridgeModule['setEmdashMcpInjector']>[0]>
// The prompt carrier the injector hands back, read off the bridge's own parameters (no second copy to drift).
type SessionPromptDelivery = NonNullable<Awaited<ReturnType<SessionpageMcpInjector>>['sessionPrompt']>

/** What the injector reads from main.ts. */
export interface SessionpageMcpInjectorDeps {
  /** main.ts `let authProvider`: read at every point the old code read it. */
  authProvider: () => RuntimeAuthProvider | null
  /** main.ts `let primaryGuguMcpHost`: read at every point the old code read it. */
  primaryGuguMcpHost: () => DesktopGuguMcpHost | null
  /** main.ts `let emdashBridge`: read when the session-only bridge is built, and for a harness's installed version. */
  emdashBridge: () => EmdashBridgeModule | null
  appActionsFor: (sessionId: string) => NonNullable<BuildSocialBridgeDeps['runAppAction']>
  runLocalSessionAction: (
    auth: RuntimeAuth,
    context: Omit<EmdashSessionStartInfo, 'lifecycle'> & { executionSelf?: false },
    action: unknown,
    signal: AbortSignal,
  ) => Promise<unknown>
  sessionSocialBridge: (host: DesktopGuguMcpHost, sessionId: string, runAction: BuildSocialBridgeDeps['runHostAction'],
    ownerReads?: BuildSocialBridgeDeps['ownerReads']) => BuildSocialBridgeDeps
  /** The `const`s below are app.whenReady's, declared above the registration. */
  sessionpagePlatformHooks: SessionpagePlatformHooks
  landChatPageFirstTurn: (input: {
    sessionId: string
    guguAgentUserId: string
    knownChatId: string | null | undefined
    messageId: string
    text: string
    taskChatId?: string
    projectId: string
  }) => Promise<{ chatId: string; render: FirstTurnRender }>
  openedProviderSession: (info: { forkFromProviderSessionId?: string; providerSessionId?: string | null }) => string | undefined
  sessionToolsListed: (servers: Parameters<typeof hostedMcpToolsListedGate>[1], sessionId: string) => (() => Promise<void>)
}

export function createSessionpageMcpInjector(deps: SessionpageMcpInjectorDeps): SessionpageMcpInjector {
  const {
    authProvider, primaryGuguMcpHost, emdashBridge, appActionsFor, runLocalSessionAction, sessionSocialBridge,
    sessionpagePlatformHooks, landChatPageFirstTurn, openedProviderSession, sessionToolsListed,
  } = deps
  return async (info, provisioned, applyMaterialization = (apply) => apply()) => {
    const persistedSessionId = info.sourceSessionId ?? info.sessionId
    const harnessVersion = sessionAcpConfigByVersion(info.providerId)
      ? (await emdashBridge()!.resolveLocalAcpSpawnContext(info.providerId)).harnessVersion
      : null
    if (!provisioned) {
      if (!authProvider()) throw new Error('[sessionpage] MCP injector: runtime auth provider not ready')
      if (!primaryGuguMcpHost()) throw new Error('[sessionpage] MCP injector: Gugu MCP host not ready')
      const runAction = (action: unknown, auth: RuntimeAuth, signal: AbortSignal) =>
        runLocalSessionAction(
          auth,
          { ...info, sessionId: persistedSessionId, executionSelf: false },
          action,
          signal,
        )
      // ── 运行时分叉(侧边聊天):能力包与来源会话**一字不差** ────────────────────────
      // 为什么不给它一套「精简版」:系统提示与工具清单都在模型前缀里。分叉继承的是来源会话的
      // transcript,只要前缀有一处不同,那整段上下文就命中不了缓存 —— 主会话实测量级
      // `input=23,695 (+30,208 cached)`,等于每开一次侧边聊天都全价重算一遍。owner 2026-08-21
      // 定调:侧边聊天多是随手问询,不该为此付这笔钱。
      //
      // 「不落库、没有身份」这条**不靠削工具来表达**,而是靠 socialBridgeDeps.forkOf 那道闸:
      // IM 工具照常注册(前缀因此不变),一调用就拒(见 gugu-im-server.mjs)。身份块沿用来源的
      // —— 它本来就是那条会话的分叉,继承来的 transcript 里也这么写着。
      //
      // ❌ 这里**不 provision**:归属仲裁会 unregister 掉来源会话正在用的 app-server(owner 实测
      // 当场打死主 codex 会话),绑定盖章会把来源的 surface 从 tui 改写成 acp。只读解析,
      // 一格都不写。
      const forkSource = await resolveRuntimeForkSource(info, process.env)
      if (forkSource) {
        const configuredMcp = await sessionBundleUserMcpFor(
          info.providerId,
          () => mcpService.listForAgent(info.providerId, info.cwd),
        )
        /**
         * 分叉**也要平台额度** —— 它此前一格都不带,而那正是 owner 撞到的
         * 「claude 侧边聊天一发就 `Failed to send message`」:
         * 分叉的能力包里 `model` 恒为 `null` ⇒ 平台中转一个字段都不注入,
         * 而会话的 `config.model` 仍是咕咕网关的模型名
         * ⇒ 拿不到咕咕的票去调咕咕的模型,认证当场失败。主会话好、侧边聊天坏,正是这个差。
         *
         * ⚠️ 身份取**来源会话**(`sourceConversationId`):分叉是运行时视图,自己没有行 ——
         * 与 `readSessionInjectionFacts` 那条「运行时分叉的 view id 没有行」同一条规则。
         * ⇒ 语义随之确定:**分叉借来源的身份**,来源换了模型,分叉下次起也跟着换。
         *
         * ⚠️ `ensureAgentUserId` 回来源那个 agent —— 这一格**仍然不 provision**
         * (见上面那段:归属仲裁会打死来源正在用的 app-server)。
         */
        const forkOwnsProcessConfig = providerUsesSessionProcessConfig(info.providerId)
        const forkModelViaConfigFile = providerDeliversModelViaConfigFile(info.providerId, 'acp')
        // 与 fresh 那一处同一口 —— 理由见那边的抬头(#5552:重签会撤掉活适配器手里那张票)。
        const forkPlatform = forkOwnsProcessConfig || forkModelViaConfigFile
          ? await sessionpagePlatformHooks.acpPlatformModel(info)
          : null
        const forkBundle = await buildSessionBundle({
          runtime: { authProvider: authProvider()!, env: process.env },
          agentUserId: forkSource.agentUserId,
          sessionKey: info.sessionId,
          ...(forkPlatform
            ? {
                additionalEnv: {
                  ...forkPlatform.env,
                  ...forkPlatform.spawnEnv,
                  ...configuredMcp.env,
                },
              }
            : (Object.keys(configuredMcp.env).length > 0
              ? { additionalEnv: configuredMcp.env }
              : {})),
          additionalMcpServers: configuredMcp.servers,
          ...(info.sourceSessionId ? { libraryFrom: info.sourceSessionId } : {}),
          // 运行时分叉(侧边聊天)沿用启动输入解析出的同一权限档；ACP adapter 的进程参数
          // 与普通 app-server 由同一 session bundle 物化，不能在桥里另猜一档。
          autonomy: { permissionMode: resolveSessionPermissionMode(info) },
          model: sessionBundleModelFor(info.providerId, 'acp', forkPlatform, info.fastMode),
        // spec `mcp-session-toggle`:用户为这条会话关掉的那几台。
        // ⚠️ 原样递,`[]` 也递 —— 归一成 undefined 会让「决定过但一台没关」
        //    与「从没碰过」同形,而这条会话的适配器独占正是按前者判的。
        mcpDisabled: info.mcpDisabledServers,
          promptBlocks: {
            identity: await buildAgentIdentityBootstrap(
              { authProvider: authProvider()!, env: process.env },
              forkSource.agentUserId,
            ),
          },
          // grant key 用**分叉自己**的会话 id:它必须是独立一格,否则会顶掉来源会话的 grant。
          socialBridgeDeps: { ...sessionSocialBridge(primaryGuguMcpHost()!, info.sessionId, runAction), forkOf: forkSource.forkOf },
        })
        const forkCapabilities = loadSessionAcpCapabilities(info.providerId, forkBundle, {
          cwd: info.cwd,
          lifecycle: info.lifecycle,
          providerSessionId: openedProviderSession(info),
          harnessVersion,
        })
        let forkNotice: ReturnType<typeof skillUnmountedNotice> = null
        await applyMaterialization(async () => {
          forkNotice = skillUnmountedNotice((await applySessionMaterialization({
            cwd: info.cwd,
            guguHome: forkBundle.env.GUGU_HOME ?? '',
            materialization: forkCapabilities,
          })).unmountedSkills)
        })
        createLogger('sessionpage').info(
          { sessionId: info.sessionId, sourceSessionId: info.sourceSessionId, agentUserId: forkSource.agentUserId },
          '[sessionpage] runtime fork inherits caps from its source (IM registered but refused)'
        )
        return {
          mcpServers: forkCapabilities.sessionNewPatch?.mcpServers ?? [],
          ...(forkCapabilities.promptAwaitsGuguTools
            ? { awaitToolsListed: sessionToolsListed(forkBundle.mcpServers, info.sessionId) }
            : {}),
          extensionDelivery: sessionAppDelivery(forkBundle),
          ...(forkNotice ? { notices: [forkNotice] } : {}),
          spawnEnv: forkCapabilities.spawnEnv,
          spawnArgs: forkCapabilities.extraArgs,
          sessionMeta: forkCapabilities.sessionNewPatch?.meta,
          // The fork branch already materialized OpenCode's process-owned config (including
          // the platform model). Tell the generic ACP platform injector not to dispatch it a
          // second time; `opencode-config-content` intentionally has no generic envelope.
          platformConfigured: Boolean(
            forkPlatform && Object.keys(forkPlatform.env).length > 0
          ),
          // 重开后由 runtime 按它把模型断言一次(#6196):钉在进程配置里的模型,pi 恢复会话时不认。
          ...(forkPlatform?.model && Object.keys(forkPlatform.env).length > 0
            ? { platformModel: forkPlatform.model }
            : {}),
          ...(forkPlatform?.accessSessionId
            ? { platformAccessSessionId: forkPlatform.accessSessionId }
            : {}),
          ...(forkCapabilities.sessionPrompt
            ? {
                sessionPrompt: {
                  value: forkCapabilities.sessionPrompt,
                  carrier: forkCapabilities.sessionPromptCarrier ?? 'system',
                } satisfies SessionPromptDelivery,
              }
            : {}),
        }
      }

      const sessionMcp = await buildSessionOnlyBridge(
        { authProvider: authProvider()!, env: process.env },
        persistedSessionId,
        {
          host: primaryGuguMcpHost()!,
          grantKey: sessionpageSurfaceKey(info.sessionId),
          nativeSessionId: info.sessionId,
          runSessionAction: runAction,
          // @@@2374 不带 auth:写文件与装扩展都不代表用户去调任何云端接口。桥没
          // 加载成功时这条腿就不接,gugu_session 的 app_* 动作于是在调用时报错 ——
          // ❌ 不给一个看起来能用却调不通的动作。
          ...(emdashBridge()
            ? { runAppAction: appActionsFor(info.sessionId) }
            : {}),
        },
      )
      const sessionCapabilities = loadSessionAcpCapabilities(info.providerId, {
        mcpServers: sessionMcp,
        // 侧边聊天(运行时分叉)**没有自己的 `/mcp` 面板** ⇒ 没有用户的关闭决定可带。
        // 显式写 `undefined`:这个键是必答的,正是为了让「这条腿不带它」必须说出口,
        // 而不是和"有人忘了接"长成同一个样子(#5157 的病根就是后者)。
        // 哪天侧边聊天也能开关 MCP,这一行会是一条编译错误,而不是一个静默的空。
        mcpDisabled: undefined,
        env: { GUGU_HOME: resolveGuguHome(process.env) },
        // 侧边聊天只挂咕咕自己那台桥(已连接的集成也不挂),扩展同此。
        appSkills: [],
        apps: [],
        appServerOrigins: [],
        model: null,
        autonomy: { permissionMode: resolveSessionPermissionMode(info) },
        // ❌ 运行时分叉(侧边聊天)**不得**在这里多加一格。owner 2026-08-21 定调:分叉会话的
        // harness 自己就带系统提示,分叉又继承了来源会话那一份,再追加一块就是第三份。
        // promptBlocks 走系统提示通道(见 @@@system-prompt-channel),而系统提示在前缀最前面:
        // 分叉与来源只要不一字不差,继承来的那整段上下文就命中不了缓存。
        //
        // ⚠️ 这不等于「摘了块缓存就保住了」:分叉走 session-only 桥,工具清单里没有 gugu_message /
        // gugu_conv,而**工具清单同样在前缀里** —— 只要工具面与来源不同,前缀照样不同。IM 工具
        // 不给分叉是 owner 明确要的(没有身份的东西不该以谁的名义说话),所以这笔缓存代价现在是
        // 认下的定价,不是被这一格解决掉了。分叉继承的自述("你是 Codex 3、用 gugu_message 回话")
        // 与实际工具面不符,由工具缺席自己说话:调不存在的工具当场拿到错误。
        promptBlocks: { platform: GUGU_PLATFORM_BLOCK },
        packages: PRODUCT_CAPABILITY_PACKAGES,
      }, { cwd: info.cwd, lifecycle: info.lifecycle, providerSessionId: openedProviderSession(info), harnessVersion })
      // The session-only bridge mounts no extension skills, so there is nothing to skip and no notice to carry.
      await applyMaterialization(async () => { await applySessionMaterialization({
        cwd: info.cwd,
        guguHome: resolveGuguHome(process.env),
        materialization: sessionCapabilities,
      }) })
      await writeCapabilityLoadReport(
        { kind: 'sessionpage', sessionId: info.sessionId },
        sessionCapabilities.report,
        process.env,
      )
      return {
        mcpServers: sessionCapabilities.sessionNewPatch?.mcpServers ?? [],
        ...(sessionCapabilities.promptAwaitsGuguTools
          ? { awaitToolsListed: sessionToolsListed(sessionMcp, info.sessionId) }
          : {}),
        spawnEnv: sessionCapabilities.spawnEnv,
        spawnArgs: sessionCapabilities.extraArgs,
        sessionMeta: sessionCapabilities.sessionNewPatch?.meta,
        ...(sessionCapabilities.sessionPrompt
          ? {
              sessionPrompt: {
                value: sessionCapabilities.sessionPrompt,
                carrier: sessionCapabilities.sessionPromptCarrier ?? 'system',
              } satisfies SessionPromptDelivery,
            }
          : {}),
      }
    }
    let firstTurn: FirstTurnRender | undefined
    let provisionedChatId = provisioned.chatId
    if (info.initialMessageId && !info.startupOrigin) {
      throw new Error(`startup first turn for ${info.sessionId} requires an explicit creation surface`)
    }
    // @@@5004 首句只随首次 spawn 的载荷来(spec delivery-routing)。`startupOrigin`/`initialMessageId`
    // 是创建那一刻的事实、随会话永久持久化;`initialMessageText` 才是这次 start 的载荷 —— 渲染端只在
    // 行上 sessionId 为空时(首次 spawn / restart)才把 initialQueue 递过来。会话页 store 重建后重新
    // 挂载(渲染进程重载、页签释放过宽限)、宿主唤醒冷会话,都是「再打开一条启动过的会话」:没有
    // 载荷,注入器就无事可做。此前这里对每一次 lifecycle=fresh 的 chat-page start 都索要 id+text,
    // 于是聊天页照常回复、会话页却报 requires initial message id and text —— 把一条活着的会话读成
    // 打不开。与 PTY 腿(local-session.ts 的 chatPageFirstTurn)同一判据:有载荷才落首句。
    // 这一腿上两种不一致仍响亮失败:载荷在而稳定 id 缺(没有 id 就写不出那条幂等的聊天行);
    // 行上 sessionId 为空(首次 spawn / 重来)却没带载荷 —— 那是载荷没跟上会话行,❌ 不许静默开一条
    // 空会话冒充首轮(重来路径的载荷失联本身归 session-resume 那条票,这里只保证它响亮)。
    // gugu-dev#181:派出去的任务(taskChatId)与对话页同形 —— 首句是一条真的咕咕消息(那张 Agent 卡)。
    const chatPageFirstTurnText = (info.startupOrigin === 'chat-page' || info.taskChatId) && info.lifecycle === 'fresh'
      ? info.initialMessageText?.trim()
      : undefined
    // ⚠️ 闸的条件是「**承诺过**一份首句载荷却没交出来」,不是「来自聊天页」。承诺的凭据是
    // `initialMessageId`:创建面只在这一轮真的把首句交给 spawn 时才铸它(#5049)。少了这一格,
    // 任何**没有** startup 载荷的聊天页创建都会被这道闸打死 —— 纯附件的一轮(附件行是普通 DM 行,
    // 由读者在会话 live 后投递),以及 provider 没声明启动通道、首轮本就走普通私聊消息的那一格。
    // 它们都不欠注入器任何东西,而 `startupOrigin` 只是「这条会话由哪一面创建」的事实(#5004),
    // ❌ 不是一张欠条。
    if (
      !chatPageFirstTurnText
      && info.startupOrigin === 'chat-page'
      && info.initialMessageId
      && info.lifecycle === 'fresh'
      && info.providerSessionId === null
    ) {
      throw new Error(
        `chat-page first spawn for ${info.sessionId} reached the injector without its first-turn payload `
        + '(the session row has no provider session yet, but the start carried no initialQueue text)',
      )
    }
    if (chatPageFirstTurnText) {
      if (!info.initialMessageId) {
        throw new Error(
          `chat-page first turn for ${info.sessionId} carries text but no stable message id`,
        )
      }
      const delivered = await landChatPageFirstTurn({
        sessionId: info.sessionId,
        guguAgentUserId: provisioned.guguAgentUserId,
        knownChatId: provisionedChatId,
        messageId: info.initialMessageId,
        text: chatPageFirstTurnText,
        taskChatId: info.taskChatId,
        projectId: info.projectId,
      })
      provisionedChatId = delivered.chatId
      firstTurn = delivered.render
    }
    // #5323 能力注入这一段过去是个黑盒(真机实测 1.5 s,是 gugu 侧最大的一块)。逐步计时,
    // 才判得出哪一步真的必须挡在用户前面。
    const injectStartedAt = Date.now()
    const injectMarks: Array<[string, number]> = []
    const injectMark = (name: string): void => { injectMarks.push([name, Date.now() - injectStartedAt]) }
    try {
      if (!authProvider()) throw new Error('[sessionpage] MCP injector: runtime auth provider not ready')
      if (!primaryGuguMcpHost()) throw new Error('[sessionpage] MCP injector: Gugu MCP host not ready')
      const runAction = (action: unknown, auth: RuntimeAuth, signal: AbortSignal) =>
        runLocalSessionAction(
          auth,
          { ...info, sessionId: persistedSessionId },
          action,
          signal,
        )
      // 这一家的模型由**它自己的物化器**投递 —— 进程配置(旧)或它自己的配置文件(kimi)。
      // 两种都在这一层解析平台额度,再由下面的 `platformConfigured` 让信封注入器整个跳过:
      // 一维两条路时赢的是环境变量那条,而它带不动模型的能力声明(`support_efforts`)。
      const ownsProcessConfig = providerUsesSessionProcessConfig(info.providerId)
      const modelViaConfigFile = providerDeliversModelViaConfigFile(info.providerId, 'acp')
      // 启动提速 —— 这三样(平台模型额度、用户配置的 MCP 清单、身份引导块)互不依赖,过去是串着
      // 各等一次;并行后关键路径只剩其中最慢的那一个。
      const inputMs: Record<string, number> = {}
      const timed = async <T>(name: string, work: Promise<T>): Promise<T> => {
        const at = Date.now()
        try { return await work } finally { inputMs[name] = Date.now() - at }
      }
      const [processConfigPlatform, configuredMcp, identityBlock, assistantRole] = await Promise.all([
        // ⚠️ 走 hooks 的 `acpPlatformModel`,**❌ 不直接调 `platformModelForSession`**:
        //    后者开头就无条件「先撤旧、再签新」,而这一步跑在 worker 的幂等判断**之前** ——
        //    对一条适配器还活着的会话(刷新窗口就是),worker 什么都不会建立,这里却已经把它
        //    手里那张票撤了,之后每一轮 `Invalid token`(#5552)。「握着活令牌就沿用」那条纪律
        //    以前只写在信封注入器里,而这条路会 `platformConfigured: true` 把它整个跳过。
        timed('platform-model', (async () => {
          if (ownsProcessConfig || modelViaConfigFile) return sessionpagePlatformHooks.acpPlatformModel(info)
          // The envelope injector acts only on a platform model, so a custom connection bound to this session
          // (gemini, qwen, zcode…: MCP over the ACP session) reaches its process only through this bundle.
          if (info.platformModel) return null
          const resolved = await sessionpagePlatformHooks.acpPlatformModel({ ...info, platformModel: null })
          return isConnectionLaunch(resolved) ? resolved : null
        })()),
        timed('mcp-list', sessionBundleUserMcpFor(info.providerId, () => mcpService.listForAgent(info.providerId, info.cwd))),
        // #5323 刚铸出来的身份,persona 供给那一步已经带出来了 —— 本地拼块,不再走网络。
        timed('identity-block', buildAgentIdentityBootstrap(
          { authProvider: authProvider()!, env: process.env },
          provisioned.guguAgentUserId,
          provisioned.agentIdentityFacts,
        )),
        timed('assistant-role', requireRuntimeAuth(authProvider()!, 'retired assistant check').then(auth => isRetiredAssistant(auth, provisioned.guguAgentUserId))),
      ])
      injectMark('platform-model+mcp-list+identity-block')
      // gugu-dev#1708 The personal assistant is retired: its session is not started, and only a person's retry asks again.
      if (assistantRole) throw Object.assign(new Error('assistant_retired: the personal assistant is retired and is not started'), { awaitsPerson: true })
      const chatContextBlock = buildSessionpageChatContextBlock(provisioned.chatContext)
      const bundle = await buildSessionBundle({
        runtime: { authProvider: authProvider()!, env: process.env },
        agentUserId: provisioned.guguAgentUserId,
        sessionKey: info.sessionId,
        // spec `mcp-session-toggle`:用户为这条会话关掉的那几台。
        // ⚠️ 原样递,`[]` 也递 —— 归一成 undefined 会让「决定过但一台没关」
        //    与「从没碰过」同形,而这条会话的适配器独占正是按前者判的。
        mcpDisabled: info.mcpDisabledServers,
        // 权限档 —— 这条腿此前**一格都没递**,于是每一个把 `units.autonomy` 声明成 native 的家
        // (opencode / mimocode / qwen / copilot / grok)在 session-ACP 上都恒定物化成 degraded:
        // 声明是真的、物化器也写好了,**只是永远没人喂**。spec agent-runtime 的「持久权限意图由
        // session runtime 落地」要求这份意图随每次 ACP start input 到达,而 ACP 自报 mode 那条路
        // 盖不住的家由这一维兜(见 emdash-mcp-injector 上 `permissionMode` 的字段说明)。
        // `runtime-process/host.ts` 早就为此把档位解析在调注入器**之前**完成并递了进来,
        // 它那段注释逐字写着这一格不递就会「变成一条永远不被喂的死代码」—— 这里补上那根线。
        // ⚠️ 解析式与运行时 `applyConfiguredPermissionMode` 同源(都从 permissionMode 来),
        //    ❌ 别在这里另写一套映射:两条路对同一个用户选择解释出不同档 = 界面与实际不一致。
        autonomy: { permissionMode: resolveSessionPermissionMode(info) },
        promptBlocks: { platform: `${GUGU_PLATFORM_BLOCK}${chatContextBlock}`, identity: identityBlock },
        ...(processConfigPlatform
          ? {
              additionalEnv: {
                ...processConfigPlatform.env,
                ...processConfigPlatform.spawnEnv,
                ...configuredMcp.env,
              },
            }
          : (Object.keys(configuredMcp.env).length > 0
            ? { additionalEnv: configuredMcp.env }
            : {})),
        additionalMcpServers: configuredMcp.servers,
        // 模型声明只交给「模型走自己配置文件」的那些家(判据与理由都在这个函数里)——
        // 它们的宿主侧注入已经闭嘴,这份声明是模型唯一的来路。
        model: sessionBundleModelFor(info.providerId, 'acp', processConfigPlatform, info.fastMode),
        socialBridgeDeps: {
          ...sessionSocialBridge(primaryGuguMcpHost()!, info.sessionId, runAction, 'session'),
        },
      })
      injectMark('session-bundle-built')
      // Who the agent is, its owner, its expert and its rooms' rules (`sessionContextOf`): a harness without a
      // SessionStart hook gets them read here, once, in its system prompt or after its identity block.
      const guguGrant = SESSION_CONTEXT_BY_HOOK.has(info.providerId)
        ? undefined
        : bundle.mcpServers.find((server) => server.owner !== 'user' && server.name === GUGU_MCP_SERVER_NAME)
      const sessionContext = guguGrant && guguGrant.transport !== 'stdio'
        ? await primaryGuguMcpHost()!.sessionContextAt(guguGrant.url)
        : undefined
      const opened = guguGrant ? withSessionContext(info.providerId, bundle, sessionContext) : bundle
      const capabilities = loadSessionAcpCapabilities(info.providerId, opened, {
        cwd: info.cwd,
        lifecycle: info.lifecycle,
        providerSessionId: openedProviderSession(info),
        harnessVersion,
      })
      injectMark('capabilities-loaded')
      const { unmountedSkills } = await applySessionMaterialization({
        cwd: info.cwd,
        guguHome: bundle.env.GUGU_HOME ?? '',
        materialization: capabilities,
      })
      const skillNotice = skillUnmountedNotice(unmountedSkills)
      injectMark('materialized')
      await writeCapabilityLoadReport(
        { kind: 'sessionpage', sessionId: info.sessionId },
        capabilities.report,
        process.env,
      )
      injectMark('load-report-written')
      createLogger('sessionpage/acp-start').info(
        {
          sessionId: info.sessionId,
          providerId: info.providerId,
          totalMs: Date.now() - injectStartedAt,
          inputMs,
          steps: Object.fromEntries(injectMarks),
        },
        'capability injection steps',
      )
      const mapped = capabilities.sessionNewPatch?.mcpServers ?? []
      console.log(`[sessionpage] injected the gugu MCP into session-page conv ${info.sessionId} (agent ${provisioned.guguAgentUserId}, chat ${provisionedChatId}) via ${capabilities.report.adapterId} session adapter`)
      return {
        mcpServers: mapped,
        ...(capabilities.promptAwaitsGuguTools
          ? { awaitToolsListed: sessionToolsListed(bundle.mcpServers, info.sessionId) }
          : {}),
        extensionDelivery: sessionAppDelivery(bundle),
        ...(skillNotice ? { notices: [skillNotice] } : {}),
        ...(firstTurn ? { firstTurn } : {}),
        spawnEnv: capabilities.spawnEnv,
        spawnArgs: capabilities.extraArgs,
        sessionMeta: capabilities.sessionNewPatch?.meta,
        ...(capabilities.sessionPrompt
          ? {
              sessionPrompt: {
                value: capabilities.sessionPrompt,
                carrier: capabilities.sessionPromptCarrier ?? 'system',
              } satisfies SessionPromptDelivery,
            }
          : {}),
        platformConfigured: Boolean(
          processConfigPlatform && Object.keys(processConfigPlatform.env).length > 0
        ),
        // 重开后由 runtime 按它把模型断言一次(#6196):钉在进程配置里的模型,pi 恢复会话时不认。
        ...(processConfigPlatform?.model && Object.keys(processConfigPlatform.env).length > 0
          ? { platformModel: processConfigPlatform.model }
          : {}),
        ...(processConfigPlatform?.accessSessionId
          ? { platformAccessSessionId: processConfigPlatform.accessSessionId }
          : {}),
      }
    } catch (err) {
      console.error(`[sessionpage] MCP injector FAILED for session-page conv ${info.sessionId} (agent ${provisioned.guguAgentUserId}): ${(err as Error).message}`)
      throw err
    }
  }
}
