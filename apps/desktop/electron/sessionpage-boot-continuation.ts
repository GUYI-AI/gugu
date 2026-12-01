// What runs once the session page backend has booted, split out of main.ts: the boot OK line, the server's account
// socket and remote tunnel, the direct terminal resolver, pending links, the extension catalog and bridges, the
// library bridges, the reap trigger, the device projects publisher, the agent status feed and the boot reap passes.
// main.ts still writes `await emdashBoot.then(createSessionpageBootContinuation(deps), <onRejected>)` at the same
// place; deps is built when `.then` is called, so every main.ts let is read through a getter when the body runs.
import { app, type ipcMain } from 'electron'
import { requireRuntimeAuth, type RuntimeAuthProvider } from '@gugu/core'
import { createLogger } from './lib/logger'
import { PROJECT_FILE_STREAM } from './projectFileHost'
import { createWorkingCopyStreamer } from './sessionpage/host-api/app-host'
import { MACHINE_FILE_STREAM } from './sessionpage/host-api/file-streams'
import { loadProjectUtils } from './sessionpage/host-api/projects'
import { loadContextThreshold } from './sessionpage/host-api/platform-models'
import { givesAgentTools } from '@shared/extensions/app-places'
import { makeIdentityClient } from './supabase'
import { applyOwnerTimeZoneContext } from './server/owner-timezone'
import type { createAccountResumeHandler } from './server/account-resume-wiring'
import { createDeviceLinkHost } from './server/device-link-host'
import { noteTunnelActivity } from '@gugu/core/cloud/remoteTunnel'
import type { TunnelMachines } from './server/tunnel-machines'
import { agentStatusFeed } from './sessionpage/agent-status-feed'
import { refreshAgentNamingFacts } from './sessionpage/emdash-agent-provisioning'
import { forgetProjectGroupId } from './sessionpage/sessionpage-project-groups'
import {
  setSessionExtensionBridge,
  setSessionLibraryMcpBridge,
  setSessionLibrarySkillBridge,
  setSessionContextThresholdReader,
} from './capability-bundle'
import { cloudExtensionMarket, toolsRuntimePath } from './sessionpage/host-api/app-market'
import { buildExtensionGateway, createExtensionCatalog, setSessionAppScope, type ExtensionGatewayHost } from './extension-gateway'
import { appScopeOf, inAppScope } from './app-scope'
import { sessionpageSessionOfGrantKey } from './stable-mcp-persistence'
import { setSessionExtensionCatalog } from './acp-engine-utils'
import { agentAppsOf, extensionAgentPrograms } from './extension-session-mcp'
import type { createAccountAuth } from './foundation/account'
import { callServerUpdate } from './server/server-updater'
import { guguKeyDir } from './server/ssh-key-install'
import { createDirectTerminalResolver, createMachineKeyInstaller, type SshMachineStore } from './server/ssh-machines'
import { createDeviceProjectsPublisher, type DeviceProjectsPublisher } from '@gugu/core/cloud/deviceProjectsPublisher'
import type { DeviceProjectsRpcClient } from '@gugu/core/cloud/deviceProjects'
import type { createDesktopFileAccess } from './desktopFileAccess'

type EmdashBridgeModule = typeof import('./sessionpage/emdash-main-bridge')

/** What the body reads and writes in main.ts and in app.whenReady's `if (emdash)` block. */
export interface SessionpageBootContinuationDeps {
  /** main.ts `let sessionpageAgentRehydration`: awaited when the body runs. */
  sessionpageAgentRehydration: () => Promise<void>
  /** main.ts `const SERVER_MODE`. */
  SERVER_MODE: boolean
  /** The whenReady callback's `const emdash`, inside `if (emdash)`. */
  emdash: EmdashBridgeModule
  /** main.ts `const remoteShellHandlers`. */
  remoteShellHandlers: Map<string, Parameters<typeof ipcMain.handle>[1]>
  /** main.ts `const desktopFiles`. */
  desktopFiles: ReturnType<typeof createDesktopFileAccess>
  createPrimaryDeviceRpcHandlers: Parameters<typeof createDeviceLinkHost>[0]['createHandlers']
  /** main.ts `const resumeAccountMessaging`. */
  resumeAccountMessaging: ReturnType<typeof createAccountResumeHandler>
  recordDeviceSleep: (sleep: { since: number; until: number; source: 'native-power' | 'fc-confirmed' }) => void
  ensureServerTunnelEndpoint: () => void
  /** main.ts `const sshMachineStore`. */
  sshMachineStore: SshMachineStore | null
  desktopAuthProvider: () => RuntimeAuthProvider
  /** main.ts `let tunnelMachines`: read when the body runs, as before. */
  tunnelMachines: () => TunnelMachines | null
  /** main.ts `const { flushPendingGuguLinks }` from installDeepLinkHost. */
  flushPendingGuguLinks: () => void
  /** main.ts `const { GUGU_LINK_SCHEME }` from installDeepLinkHost. */
  GUGU_LINK_SCHEME: string
  extensionCallerSessionContext: NonNullable<Parameters<typeof createExtensionCatalog>[0]['sessionContext']>
  /** main.ts `let authProvider`: read each time a session's extension bridge runs, where the old code read it. */
  authProvider: () => RuntimeAuthProvider | null
  getExtensionGatewayHost: () => ExtensionGatewayHost
  /** The whenReady callback's `const runSessionpageReap`. */
  runSessionpageReap: (reason: string) => void
  /** main.ts `let deviceProjectsPublisher`: created here when still empty, then read where the old code read it. */
  deviceProjectsPublisher: () => DeviceProjectsPublisher | null
  setDeviceProjectsPublisher: (publisher: DeviceProjectsPublisher) => void
  /** main.ts `const localDeviceId`. */
  localDeviceId: () => Promise<string | null>
  /** main.ts `const sessionpageActivityLogger`. */
  sessionpageActivityLogger: ReturnType<typeof createLogger>
  /** The whenReady callback's `const bootOwnerWithin`. */
  bootOwnerWithin: (ms: number) => Promise<string | null>
  /** The whenReady callback's `const getSessionpageAuth`. */
  getSessionpageAuth: ReturnType<typeof createAccountAuth>['sessionpageAuth']
}

/** The fulfilment callback of `await emdashBoot.then(…)` in app.whenReady: same parameters (none), same async-ness. */
export function createSessionpageBootContinuation(deps: SessionpageBootContinuationDeps): () => Promise<void> {
  const {
    sessionpageAgentRehydration, SERVER_MODE, emdash, remoteShellHandlers, desktopFiles, createPrimaryDeviceRpcHandlers,
    resumeAccountMessaging, recordDeviceSleep, ensureServerTunnelEndpoint, sshMachineStore, desktopAuthProvider,
    tunnelMachines, flushPendingGuguLinks, GUGU_LINK_SCHEME, extensionCallerSessionContext, authProvider,
    getExtensionGatewayHost, runSessionpageReap, deviceProjectsPublisher, setDeviceProjectsPublisher, localDeviceId,
    sessionpageActivityLogger, bootOwnerWithin, getSessionpageAuth,
  } = deps
  // @@@2302 正向信号:产物启动冒烟(scripts/appimage-boot-smoke.sh)靠这一行断言「会话页
  // 后端活着」——只有失败日志的系统无法被冒烟断言。文案改动须同步冒烟脚本的 grep。
  return async () => {
    console.log('[sessionpage] boot OK — session page backend serving')
    // 重注册在这里先做完,再起下面的一切(渲染层、生命周期恢复、收残):离线登记会摘掉同一 agent 的 live 登记
    // (local-session-delivery.ts registerOfflineInLocalMap),得赶在任何会话转 live 之前。失败照旧不拦启动。
    await sessionpageAgentRehydration().catch(() => undefined)
    // server 没有渲染层替它打开项目:先打开,再开始收发(否则重启后第一条消息 `Project … not found`)。
    if (SERVER_MODE) await emdash.openAllEmdashProjects()
    // #6264 桌面与 server 都是别的电脑的会话宿主(behavior gugu-server.md 第 8 条),见 handleShellChannel。
    emdash.setDeviceSessionHostShellHandlers(
      (channel) => remoteShellHandlers.get(channel) as ((...args: unknown[]) => unknown) | undefined,
    )
    // #6264 账号进程的本机套接字:SSH 装上的这台机器与桌面之间的整条设备连接(`gugu-server link`,见
    // server/device-link-host.ts)与 open-url(这台机器上的程序「打开网页」)都走它。开不出来,这台机器对桌面就是断的:
    // 响亮记一笔、不挡启动(聊天与云端通道照旧)。
    if (SERVER_MODE) {
      const link = createDeviceLinkHost({
        userId: () => process.env.GUGU_SERVER_ACCOUNT ?? null,
        createHandlers: () => createPrimaryDeviceRpcHandlers(),
        warn: (message) => createLogger('server/link').warn({}, message),
        // #7199 心跳随行报「隧道最近一次有流量」(会话页宿主的心跳不算):云电脑的管家据此判闲置。
        onActivity: () => noteTunnelActivity(),
        streams: {
          [PROJECT_FILE_STREAM]: desktopFiles.stream,
          // The link's own account: a working copy streams only to it, as its app calls answer only it.
          [MACHINE_FILE_STREAM]: createWorkingCopyStreamer(async () => process.env.GUGU_SERVER_ACCOUNT ?? '', async (projectId, workspaceId) => {
            const { resolveWorkspace } = await loadProjectUtils()
            const workspace = await resolveWorkspace(projectId, workspaceId)
            if (!workspace) throw new Error(`No workspace ${workspaceId} in project ${projectId}`)
            return workspace.path
          }),
        },
      })
      await emdash.startSessionPtyAttachServer(app.getPath('userData'), { link, serverUpdate: callServerUpdate,
        timeZone: context => applyOwnerTimeZoneContext(context), resume: since => {
        if (since !== undefined) recordDeviceSleep({ since, until: Date.now(), source: 'fc-confirmed' })
        resumeAccountMessaging('controller')
      } }).then(
        (server) => createLogger('server').info({ socket: server.socketPath }, '账号进程套接字已开(设备连接 link 与 open-url 走它)'),
        (err: unknown) => createLogger('server').error({ err }, '账号进程套接字开不出来 —— 设备连接(link)与 open-url 不可用'),
      )
      // 远程隧道:别的电脑经中转连到这里的终端 / 浏览器 / 端口(不挡启动,失败原因留给 tunnel.open 答)。
      ensureServerTunnelEndpoint()
    }
    // #6264 桌面:会话页打开 SSH 装上的机器上的「编程」会话时,问这里怎么连。
    if (sshMachineStore) {
      emdash.setDirectTerminalResolver(createDirectTerminalResolver({
        store: sshMachineStore,
        currentUserId: async () => {
          const auth = await desktopAuthProvider().getAuth().catch(() => null)
          return auth?.userId ?? null
        },
        // 开不出 askpass 时 ssh 退回在终端里自己问;记一笔,不挡终端。
        onAskpassError: (err: unknown) => createLogger('server').warn({ err }, '直连终端的 askpass 开不出来 —— ssh 会在终端里自己问密码'),
        // #6264「下次免密」:密码登上之后替人装咕咕的钥匙(钥匙在咕咕数据目录里,❌ 碰 ~/.ssh)。
        installKey: createMachineKeyInstaller({
          store: sshMachineStore,
          keyDir: guguKeyDir(app.getPath('userData')),
          log: (message, detail) => createLogger('server').info(detail ?? {}, message),
        }),
        // 远程隧道连通了的机器:浏览器 / 端口的转发骑在它那条共享连接上。
        ...(tunnelMachines() ? { tunnels: tunnelMachines()! } : {}),
      }))
    }
    // #6387 扩展服务就绪之后才处理链接 —— 之前到的都在排队。
    flushPendingGuguLinks()
    // #6387 扩展服务就绪之后,会话开场才读得到扩展带来的 MCP 程序与 skill;程序经扩展网关给会话(#6615)。
    const onProblem = (message: string) => createLogger('extension-session').error({ message }, 'extension contribution left out of the session')
    const programHost = { nodeExecutable: process.execPath, toolsRuntime: toolsRuntimePath(), linkPrefix: `${GUGU_LINK_SCHEME}://ext`, onProblem }
    // The programs installed now, read at every call by the catalog, the gateway and the extension's own pages (#6635):
    // the very descriptors sessions get, and those of extensions that may not give tools too — every reader asks
    // agentToolsRefusal first. A broken skill was already reported when the session opened; only programs here.
    emdash.emdashExtensionPrograms().setSource(() =>
      extensionAgentPrograms(emdash.emdashExtensionAgentContributions(), { ...programHost, onProblem: () => {} }).programs)
    const extensionCatalog = createExtensionCatalog({
      programs: () => emdash.emdashExtensionPrograms(),
      onProblem,
      sessionContext: extensionCallerSessionContext,
      // A broken skill was reported when the session opened (extensionAgentPrograms below); the catalog only leaves it out.
      skills: () => extensionAgentPrograms(emdash.emdashExtensionAgentContributions(), { ...programHost, onProblem: () => {} }).skills,
      apps: () => emdash.emdashExtensionAgentContributions().map(({ manifest, enabled }) => ({
        manifest, enabled, givesAgents: givesAgentTools(manifest),
      })),
      market: () => cloudExtensionMarket().entries(),
    })
    setSessionExtensionCatalog({
      tools: (grantKey, agentUserId, name) => extensionCatalog.tools(grantKey, sessionpageSessionOfGrantKey(grantKey) ?? undefined, agentUserId, name),
      apps: (grantKey, withMarket) => extensionCatalog.apps(grantKey, withMarket),
      skills: (grantKey) => extensionCatalog.skills(grantKey),
    })
    setSessionExtensionBridge(async (session) => {
      // D-30 (主人 10-06「肯定是能选的啊」): an App's tools and skills reach this agent only where its owner gave them — this
      // computer's places (every agent unless the person chose), or a chat the agent is in. Read whenever asked (编号 4,
      // 10-12): a place given while this session runs counts from its next call; waited for here only when a skill or the
      // opening's App lines must be decided (the catalog and the native cards wait for it themselves, #5331).
      const provider = authProvider()
      const readScope = () => (provider
        ? appScopeOf(session.subjectId, () => requireRuntimeAuth(provider, 'App scope'))
        : Promise.resolve<ReadonlySet<string>>(new Set())
      ).catch((error: unknown) => {
        onProblem(`Apps given at chats left out this time: ${(error as Error).message}`)
        return new Set<string>()
      })
      let contributions = emdash.emdashExtensionAgentContributions()
        .filter((contribution) => !emdash.emdashExtensionPrograms().agentToolsRefusal(contribution.extensionId))
        // Do not change the person's App settings or grants. Only this
        // assistant's opening uses the existing progressive-disclosure path.
        .map((contribution) => session.extensionTools === 'catalog'
          ? { ...contribution, disclosure: 'progressive' as const }
          : contribution)
      const inScope = (extensionId: string) => {
        const given = emdash.emdashAppGiven(extensionId)
        return inAppScope(given.here, given.app, readScope)
      }
      setSessionAppScope(session.grantKey, inScope)
      // Skills go into the session now or never: when there are any, the scope is waited for.
      if (contributions.some((contribution) => contribution.skillsDir)) {
        const kept = await Promise.all(contributions.map((contribution) => inScope(contribution.extensionId)))
        contributions = contributions.filter((_, index) => kept[index])
      }
      const { programs: installed, skills } = extensionAgentPrograms(contributions, programHost)
      // D-10:开场只给「完全披露」的扩展开网关卡,其余经 catalog_*。
      const full = new Set(contributions.filter((c) => c.disclosure === 'full').map((c) => c.extensionId))
      const programs = installed.filter((program) => full.has(program.extensionId))
      // 上下文工程第二批 P3 (D-27, owner 10-07 chose (c)): the opening names the Apps that give this session programs or
      // skills — now or never, like a skill, so their scope is waited for too.
      const agentApps = agentAppsOf(contributions, installed)
      const appsKept = await Promise.all(agentApps.map((app) => inScope(app.extensionId)))
      const apps = agentApps.filter((_, index) => appsKept[index])
      // 网关起不来只让扩展工具缺席,❌ 把会话拖死 —— 会话永远要能开。
      const gateway = programs.length === 0 || !authProvider()
        ? { servers: [], origins: [] }
        : await requireRuntimeAuth(authProvider()!, 'extension gateway')
          .then(({ userId }) => buildExtensionGateway(getExtensionGatewayHost(), { ...session, ownerUserId: userId }, programs, onProblem))
          .catch((error: unknown) => {
            onProblem(`extension gateway left out of the session: ${(error as Error).message}`)
            return { servers: [], origins: [] }
          })
      extensionCatalog.listedNatively(session.grantKey, gateway.origins.map((origin) => origin.extensionId))
      return { ...gateway, skills, apps }
    })
    setSessionContextThresholdReader(async (id) => {
      const { sessionContextThreshold } = await loadContextThreshold()
      return sessionContextThreshold(id)
    })
    // 资源库 → MCP:这条任务带上的那几台,经能力包送进去。包建好以后连同留在外面的(让给这一家自己的、
    // 这条腿收不到的、和咕咕自己的撞了的、资源库里已删的)记成这一次的事实,任务的 `/mcp` 面板读它。
    // #1800 资源库 → 技能:与 App 的技能同一条路(extensionSkills),各家原样挂。
    setSessionLibrarySkillBridge((sessionId) => emdash.emdashLibrarySkillsForSession(sessionId))
    setSessionLibraryMcpBridge(async (sessionId, selectionFrom) => {
      const picked = await emdash.emdashLibraryMcpForSession(selectionFrom ?? sessionId)
      const servers = picked.servers.map((server) => ({
        name: server.name,
        transport: server.transport,
        ...(server.command ? { command: server.command } : {}),
        ...(server.args ? { args: server.args } : {}),
        ...(server.env ? { env: server.env } : {}),
        ...(server.cwd ? { cwd: server.cwd } : {}),
        ...(server.url ? { url: server.url } : {}),
        ...(server.headers ? { headers: server.headers } : {}),
        providers: [],
      }))
      return {
        servers,
        settle: ({ delivered, collided }) => {
          const leftOut = [...picked.leftOut, ...collided.map((item) => ({ name: item.name, reason: 'collides' as const, with: item.with }))]
          if (leftOut.length > 0) createLogger('library-mcp').info({ sessionId, leftOut }, 'library MCP left out of the session')
          // 分叉没有自己的行可记;来源任务那一份是来源自己那一次起进程的事实,❌ 拿分叉的盖掉它。
          if (selectionFrom) return
          void emdash.emdashRecordLibraryMcp(sessionId, { delivered, leftOut }).catch((error: unknown) =>
            createLogger('library-mcp').warn({ sessionId, error: String(error) }, 'could not record the library MCP delivery'))
        },
      }
    })
    // 订阅必须在 boot 之后:会话页后端主进程图被打成一个 esbuild 包,过早订阅会读到还没初始化的单例并抛
    // unhandledRejection —— 会话页后端直接起不来(e2e 的 launchApp 阶段现形,dev 的 vite 产物顺序
    // 不同所以只在生产打包里暴露)。
    emdash.onEmdashSessionpageReapTrigger(runSessionpageReap)
    // #113 这台机器的项目记到账号上(桌面与 server 同一份):现在记一次,之后一变就再记。订阅同上要在 boot 之后。
    if (deviceProjectsPublisher() == null) setDeviceProjectsPublisher(createDeviceProjectsPublisher({
      getAuth: () => desktopAuthProvider().getAuth(),
      deviceId: () => localDeviceId(),
      client: (accessToken) => makeIdentityClient(accessToken) as unknown as DeviceProjectsRpcClient,
      records: () => emdash.listDeviceProjectRecords(),
      dropBindings: async (ownerUserId, localProjectIds) => {
        for (const projectId of localProjectIds) await forgetProjectGroupId(projectId, ownerUserId)
      },
      warn: (message, fields) => createLogger('device-projects').warn(fields, message),
      onPublished: () => {
        emdash.projectFoldersPublished()
        emdash.deviceProjectsPublished()
      },
    }))
    try {
      emdash.onDeviceProjectsMaybeChanged(() => deviceProjectsPublisher()?.notify())
    } catch (error) {
      createLogger('device-projects').error({ err: error }, '订不上项目变化:账号上这台机器的项目只在开机与登录时更新')
    }
    deviceProjectsPublisher()!.notify()
    // #4008 —— 把会话页会话的 agent 状态接成咕咕侧的运行事实:「它在不在干活」是**读**会话页的状态,
    // 不再从「有没有一条投递命令正在执行」反推 —— 用户在会话页自己敲的回合、agent 之间的接力、以及
    // 一注入就返回的 transport,在咕咕的单聊/列表/群里都如实显示运行中。
    // 与上面同一条纪律,而且还多一条:启动快照要读会话页后端的库,而 boot 之前那张表既没初始化、
    // 也还没跑 agentStatusWriter.settleAfterRestart —— 太早读会把上一个进程留下的 working 行当成现在时。
    agentStatusFeed.attach(
      {
        onAgentStatus: (cb) => emdash.onAgentStatus(cb),
        agentStatusSnapshot: () => emdash.agentStatusSnapshot(),
        onSessionsGone: (cb) => emdash.onSessionsGone(cb),
        onSessionLifeView: (cb) => emdash.onSessionLifeView(cb),
        sessionLifeStatusOf: (sessionId) => emdash.sessionLifeStatusOf(sessionId),
        sessionModelName: (sessionId) => emdash.sessionModelName(sessionId),
        onSessionModelChanged: (cb) => emdash.onSessionModelChanged(cb),
      },
      { env: process.env, warn: (message) => sessionpageActivityLogger.warn(message) },
    )
    // Deletion-sync boot pass (spec ⑨) — ONLY here: it reads the session backend's DB, which the boot above is
    // what initializes, so running it any earlier races an uninitialized database.
    runSessionpageReap('boot')
    // 删身份、读「项目 → 群」映射都要账号令牌,而开机那一刻归属未定、令牌
    // 拿不到(#5025):归属定下来之后再对一轮。令牌在归属定下与 session 真正恢复之间还有一小段空窗,
    // 所以有界地等它到位;等不到就喊出来,留给下一次触发。不在任何关键路径上。
    void bootOwnerWithin(60_000)
      .then(async (ownerUserId) => {
        if (!ownerUserId) return
        const deadline = Date.now() + 60_000
        while (Date.now() < deadline) {
          const auth = await getSessionpageAuth()
          if (auth) {
            // #6396 各前缀用到几号在这里就先取回来:它是一次云往返(实测 0.40 s),
            // 而它问的是账号级的事实,和「哪条会话」无关 ⇒ 不该挂在用户按下回车之后。
            if (auth.accessToken && auth.userId) {
              refreshAgentNamingFacts({ accessToken: auth.accessToken, userId: auth.userId })
            }
            runSessionpageReap('boot-owner')
            return
          }
          await new Promise((resolve) => setTimeout(resolve, 500))
        }
        createLogger('sessionpage/reap').warn(
          { ownerUserId },
          'owner decided but no access token within 60s — the owner-scoped reap is left to the next trigger',
        )
      })
      .catch((err) =>
        createLogger('sessionpage/reap').warn({ err: (err as Error).message }, '#4277 boot-owner reap pass skipped'),
      )
  }
}
