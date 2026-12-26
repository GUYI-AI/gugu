// @@@sessionpage — gugu-side esbuild ENTRY for the session-page backend bundle. The session backend is a
// cohesive submodule (owner #43), not a set of gugu subsystems: its boot orchestration lives on its OWN
// side (apps/desktop/electron/session/main/embedded-boot.ts), which exposes exactly ONE entry
// `bootEmdashModule` (+ `disposeEmdashModule`). This file merely re-exports that module entry so the
// `gugu-bundle-emdash-taskpage` esbuild plugin (vite.config.mts) has a stable entry point to bundle
// → dist-electron/taskpage/emdash-main-bridge.cjs. The host (gugu main.ts) requires that .cjs and calls
// the ONE entry + bridges IPC — it never reaches into the session backend's DB / pty / services individually.
import { wireProvidedTools } from './provided-tools-wiring'
import { wireAppCloudRealtime } from './app-cloud-realtime'
// 资源库 → MCP: the host's gugu / connected-apps tool listers, handed in when this module loads, before any boot.
wireProvidedTools()
wireAppCloudRealtime()
export { injectEmdashPromptDetached } from '../session/main/core/acp/inject-prompt'
export { resolveLocalAcpSpawnContext } from '../session/main/core/acp/transport/local-acp-process-host'
export { setSessionIdentityHost } from '../session/main/core/sessions/session-identity-host'
export { recordConfirmedDeviceSleep } from '../session/main/core/activity/collector'
export { commitOwnerNotification } from '../session/main/core/sessions/owner-notifications'
export { deliverPasswordBetaDecision, deliverPasswordBetaSaveResult, deliverPasswordRunResult } from './password-beta-delivery'
export { runPasswordCommand } from './password-run-exec'
export { passwordRunRefusal } from './password-run-gate'
/** A session of this process was archived or deleted. */
export function onSessionGone(listener: (sessionId: string) => void): void {
  sessionEvents.on('session:archived', listener)
  sessionEvents.on('session:deleted', listener)
}
export { installPasswordBetaHost, passwordBetaAgent, passwordBetaRemoteHandlers, passwordVaultOwnerChanged } from '../password-vault/beta-host'
import { answerPasswordWindowCall, passwordAccountProcessLost } from '../password-vault/beta-host'
import { PASSWORD_WINDOW_CALL } from '../password-vault/server-delivery'
import { answerComputerPageRequest, type ComputerPageRequest } from '@main/core/browser/computer-tabs'
import { takeBack } from '@main/core/lent-to-account'
import { answerTaskPageRequest, type TaskPageRequest } from '@main/core/apps/task-page-window'
import { answerAppSurfaceRequest, type AppSurfaceRequest } from '@main/core/apps/app-surface-window'
export { setAppSurfaceWindow } from '@main/core/apps/app-surface-window'
import { answerNotificationWindow } from '@main/core/apps/app-notification-window'
export { setNotificationWindow } from '@main/core/apps/app-notification-window'
import { answerAppLink } from '@main/core/apps/app-link-events'
export { setAppLinkWindow } from '@main/core/apps/app-link-events'
import { answerPageLink } from '@main/core/apps/app-page-link'
export { setPageLink, resumePageLinks } from '@main/core/apps/app-page-link'
export { syncAppBackgrounds } from '@main/core/apps/app-background'
import { answerAppWindow } from '@main/core/apps/app-window'
export { setAppWindowCall, flushPendingAppStorage } from '@main/core/apps/app-window-link'
export { setComputerPageWindow } from '@main/core/browser/computer-tabs'
export { setTaskPageWindow } from '@main/core/apps/task-page-window'
import { answerAppIconCall } from '@main/core/apps/app-icon'
import { answerScaleImage } from '../imagePreview'
export { setAppIconHost } from '@main/core/apps/app-icon'
import { answerWindowCall as answerRelayWindowCall } from '@main/core/apps/app-bridge-relay'
import { passwordVaultForHost } from '../password-vault/beta-host'
import { accountAppWorkspace as answerAccountWorkspace } from '@main/core/session-timeline/app-workspace'
import type { AppAccountRequest } from '@main/core/apps/app-workspace-account'
import { mayRunPasswordCommand } from '../password-vault/account-runs'
import { bindHostPasswordVault } from '../session/main/core/password-vault/host-password-vault'
import { events } from '@main/lib/events'
import { sessionEvents } from '@main/core/sessions/session-events'
import type { EventDefinition } from '@shared/lib/ipc/events'
// The session backend reaches the host's vault through this port; bound when this module loads, before installPasswordBetaHost.
// In an account's own process the host binds the window's instead (password-vault/desktop-host-wiring.ts).
bindHostPasswordVault(passwordVaultForHost)
export { bindHostPasswordVault }
export { createServerPasswordAgent } from '../password-vault/server-agent'
export { passwordRequestPresentation } from '../session/main/core/sessions/password-beta-presentation'
export { serverSessionPrivateLogin } from '../session/main/core/apps/session-app-page-host'
export { archiveSession } from '../session/main/core/sessions/archiveSession'
// The agents this computer publishes it has (gugu-dev#2902): what the dependency manager found, and when it first had.
export { installedOfferedAgents, offeredAgentsInventoried } from '../session/main/core/dependencies/dependency-managers'
// #3938 The bound session's model for the agent's card (presence `model_name`), and when to ask again.
export { sessionModelName } from '../session/main/core/sessions/session-model-name'
export { readOwnSessionExecution } from '../session/main/core/sessions/orchestration/rows'
export { onSessionModelChanged } from '../session/main/core/sessions/session-model-events'
// #3884 The host's quit intent reaches session starts before the shutdown closes what an engine needs.
export { beginSessionLifeHostQuit } from '../session/main/core/sessions/session-life'
export { createDesktopAccountClosureHost } from './desktop-account-closure'
export { createDesktopAccountClosureV2Host } from './desktop-account-closure-v2'
// Session ids written as a prefix are matched against this machine's session list (main.ts localAddressRows).
export { listSessions as listLocalSessions } from '../session/main/core/session-timeline/service'
// session_message's reply_to_message_id written short is matched against the deliveries the caller was given.
export { receivedMessageIds } from '../session/main/core/sessions/session-orchestration'
export { appInbox } from '../session/main/core/apps/app-inbox'
// #1607 node 5: pushes from another computer for an App projection watched from here; the host's requester hands them over.
export { projectionRemoteEvent } from '../session/main/core/app-pages/projection-remote-viewer'
export {
  bootEmdashModule,
  startSessionpageSearchBackfill,
  startNativeConversationInboxHost,
  setSessionAdmissionPreparation,
  connectionLocal,
  readCurrentActivityInput,
  readCurrentOwnerPanelInput,
  disposeEmdashModule,
  emdashRpcRouter,
  // @@@sessionpage TASKPAGE-FUSION — control-channel entries: the host injects a new ACP turn into a
  // live session-page conversation (inter-agent messaging in the 任务 tab) + reads live-session summaries for
  // a liveness pre-check. Both fail-loud; never a pty write.
  cancelSessionTurn,
  ensureEmdashSession,
  reloadEmdashSession,
  applyEmdashSessionModelSelection,
  // 宿主往活会话里递一件事(见 SessionManager.announce)。
  announceEmdashSession,
  exportEmdashRawAcpLog,
  emdashSessionSummaries,
  emdashSessionpageSessionFacts,
  emdashProjectRoot,
  emdashBirthGroup,
  emdashBirthExpert,
  emdashPrivateFolder,
  emdashStartToBind,
  // 资源库 → MCP:这条任务带上的那几台(会话能力包的桥问它)。
  emdashLibraryMcpForSession,
  emdashLibrarySkillsForSession,
  emdashRecordLibraryMcp,
  // #4277 日志按账号分文件:宿主在 owner 边界处叫它,会话页那份 gugu-task.log 跟着切。
  setSessionpageLogFileOwner,
  emdashSessionExists,
  // #7167 私聊头部模式按钮:这条会话现在以哪种展示开。
  emdashSessionView,
  emdashStopSession,
  emdashSessionProvisionInput,
  startSessionpageAgentSession,
  ensureSessionpageAgentInstalled,
  openAllEmdashProjects,
  disposeSessionpageAgentSession,
  // #7199 个人助理搬走:它在那条会话上排的已安排一并撤掉(retireSessionpageAgent 用;漏在这张清单外只会在真搬家时才炸)。
  removeSessionSchedules,
  type SessionpageAgentSessionProvisioner,
  type SessionpageAgentSessionStartInput,
  type SessionpageAgentSessionProvisioned,
  emdashOpenSessionFile,
  // @@@sessionpage TASKPAGE-FUSION — every task's archival state + an archive/restore trigger, so the host can
  // project archival onto its roster and synchronize it; archived conversations keep their original identities.
  emdashSessionpageInventory,
  emdashSessionArchivalState,
  emdashSessionMessageRefused,
  onEmdashSessionpageArchivalTrigger,
  runSessionAction,
  // agent 的 session_* 跨机器(owner 2026-09-30):别的机器发来的动作、本机发起方的自述、「这个 id 在不在本机」。
  // 同 runEmdashExtensionAction 那条教训:漏在这张清单外只会在真有人跨机器时才炸。
  runRemoteSessionAction,
  sessionCallerFacts,
  localSessionIds,
  // 宿主的唤醒入口要读它:引擎进程在不在跑、归宿主还是 tmux(漏在这里只会在唤醒时才发现)。
  sessionProcess,
  setOtherMachines,
  // A session is named at creation; the identity host numbers default names (session-name.ts).
  setSessionNamer,
  setSessionNameOwner,
  hasPendingSessionNames,
  adoptLegacySessionNames,
  // 打开会话那一条路上只有宿主知道的两件事(agent 的会话在哪、本机会话的平台恢复)。
  setSessionOpening,
  setAssistantProjectCleanupOwner,
  runPendingAssistantProjectCleanup,
  // agent 的 session_* 跨机器:别的机器问 `agentSession.*` 时由宿主答;别的机器上的 App 发来的消息由这台的 App 发信答。
  setAgentSessionHost,
  answerAppMessage,
  spawnAgentForApp,
  answerAppCall,
  // @@@2374 —— `gugu_session` 的 app_* 动作分派。宿主(main.ts)按 `EmdashBridgeModule`
  // 调它,而那只是个 TS 类型:漏在这张清单外**不会**有任何编译期或加载期报错,直到 agent 真
  // 去建/装扩展,才在回合中间收到一句被压缩过的 `Jt.runEmdashExtensionAction is not a
  // function`。#3873 把动作接进 main.ts 时没同步这里,于是打包版的 app_* 从那天起就
  // 全是坏的(dev 上实证)。
  runEmdashExtensionAction,
  // #6387 系统交给咕咕的 gugu://ext/… 链接。同上一条教训:漏在这里只会在有人点链接时才发现。
  openEmdashLink,
  // #6387 每条会话开场时读:已启用扩展带来的 MCP 程序与 skill。
  emdashAppAgentContributions,
  // #6615 扩展网关经它调 main 托管的扩展程序。
  emdashAppPrograms,
  // D-30 每条会话开场时读:一个 App 在这台电脑上给了哪些地方,和它在库里的身份。
  emdashAppGiven,
  // 少了它,guide_read apps/ui 只有字没有图 —— agent 写之前看不到咕咕的样子长什么样。
  emdashLookPicture,
  // #4008 —— 会话页会话的 agent 状态(working/…)是「这个 agent 在不在干活」的事实源;宿主读它、发布成
  // 权威 activity,咕咕的单聊/会话列表/群于是显示同一件事,而不再各自从投递命令的执行区间反推。
  onAgentStatus,
  agentStatusSnapshot,
  onSessionsGone,
  // The pill's lifecycle: each session-life transition, and a session's current view.
  onSessionLifeView,
  sessionLifeStatusOf,
  // TEST-ONLY (host exposes env-gated) — feed a real AgentEvent into the real pipeline for the otty e2e.
  emitSessionpageAgentEventForTest,
  emitSessionpageAgentEvent,
  // @@@sessionpage TASKPAGE-FUSION — register a gugu-built MCP injector so session-page codex sessions get
  // the gugu MCP send tool + gugu identity at session start (enables the target agent to reply).
  // 会话页写给人看的字的注入口(见 core/host-copy.ts)。
  setSessionHostCopy,
  setSystemNotificationsUsable,
  // 宿主的界面语言的注入口(见 host-locale.ts)。
  setSessionHostLocale,
  setEmdashMcpInjector,
  setEmdashIdentityProvisioner,
  // session-life: the ACP lifecycle owner, and the host's cloud-source hooks for its pending rows.
  sessionLife,
  setSessionLifeSourceHost,
  claimedSessionSources,
  // @@@2503 平台额度:给走咕咕模型的 Chat UI(ACP)会话按会话签发中转令牌并随 `_meta` 送进适配器。
  setEmdashPlatformInjector,
  setPlatformRecoveryReadyGate,
  setEmdashPlatformCheckpoint,
  setEmdashPlatformRelease,
  // 模型目录第二遍探测的占位凭据注入口(实现在宿主的 harness-catalog-probe-env.ts)。
  setProbePlatformEnvResolver,
  setNativeHistoryProviderResolver,
  // @@@4972 会话发现工具的「咕咕提供的模型」读取口 —— 宿主装的就是 composer 那条 IPC 调的
  // 同一个 sessionpagePlatformCatalog,于是 agent 查到的和用户看到的是同一次计算。
  setPlatformModelCatalogResolver,
  setPlatformDraftResolver,
  setCustomModelEffortResolver,
  setAccountToolModelsResolver,
  // 那道门本身(composer 从 `agents.modelCatalog` 读它的答案,platform-model-catalog-hook.ts)。
  setPlatformModelGate,
  // @@@sessionpage TASKPAGE-FUSION — register the PTY-divert hook + teardown so a session-page codex TUI
  // conversation runs as `codex --remote … resume <tid>` against a gugu-started app-server (native TUI +
  // socket delivery, same session); teardown disposes that app-server when the conversation truly ends.
  setEmdashPtySessionpageHook,
  setEmdashPtySessionpageTeardown,
  // #4653 —— 对话页「新建 Agent」首轮的 route=chat 信封解析口。宿主不装它,一条声明了启动通道
  // 的 PTY 会话在对话页首轮就会 fail loud(❌ 不退回裸文本、更 ❌ 不退回 pty 打字)。
  setEmdashPtyChatStartupEnvelope,
  setSessionMessageRouter,
  // 投递叫不醒时,宿主据此分「等人修」还是「退避再试」(session-injection 的 wake gate)。
  getRuntimeUpgradeRequirement,
  // 手机看管 agent 的设备 RPC 处理器。经桥拿 ⇒ 与 router / conversation provider 同一份实例;
  // 宿主直接 import 会打出第二份,写侧的运行时状态就都看不见了。
  createSessionpageSessionDeviceRpcHandlers,
  captureSessionpageProjectionViewer,
  // 随心跳上云的会话状态摘要:机器离线后手机只剩它可读。同上,经桥拿。
  sessionpageSessionDigest,
  // server 换版看的忙闲(activity.json)。同上,经桥拿。
  sessionpageVersionSwitchActivity,
  // 离开这个账号之前:会打断哪些会话,先停下 tmux 里的 Claude。
  sessionsLeavingInterrupts,
  stopTerminalsBeforeLeaving,
  sessionpageBootFailures,
  onSessionpageAuthorizationActivityChange,
  recordFailedSessionDirectMessage,
  markDeliveryLive,
  failDeliveryLive,
  setLocalSessionDeliveryBridge,
  type LocalSessionDeliveryBridge,
  // @@@sessionpage 导入本机会话 (spec session-page-import) — 把 gugu 侧的本机 transcript 扫描/解析
  // 注入给会话页；不注入时会话页的导入入口自动隐藏。
  setEmdashLocalSessionSource,
  type LocalSessionSource,
  // @@@2374 — 宿主把自己的 renderer 通道交给扩展 relay。❌ 别让会话页这侧相对 import
  // `electron/ipc-bridge`:那样只会把它复制进本 bundle,复制品的窗口永不被赋值,
  // 于是 setTabTitle / setTabBadge / openBrowserTab / reportError / compose
  // 五个动词一律「Renderer not ready」(实机实证)。
  setAppHostWindowChannel,
  setUserPathRefresher,
  setLoginShellEnvProvider,
  setHostCredentialsProbe,
  type AppHostWindowChannel,
  type EmdashRpcRouter,
  type SessionAction,
  type SessionCallerContext
} from '@main/embedded-boot'
// @@@2374 — <webview> 准入策略。单独导出是为了让宿主在**加载到本模块时**就能装上,
// 不必等 bootEmdashModule 成功(它可失败,失败后宿主继续跑)。注册幂等。
export { registerWebviewAttachPolicy } from '@main/app/webview-policy'
// @@@window-host 账号各在自己进程里时,窗口只答 account-process-routes.ts 里归窗口的那几条(window-host-boot.ts)。
export { bootWindowHost, setWindowAppAccount } from '@main/window-host-boot'
/** What the window asks an account's process; a saved-secret command is the password tools' to answer. */
export const accountAppWorkspace = async (input: AppAccountRequest): Promise<unknown> =>
  input?.kind === 'passwordRun' ? mayRunPasswordCommand(input) : answerAccountWorkspace(input)
export { setWindowWorkspaceRequest } from '@main/core/apps/app-workspace-account'
// @@@account-unread 账号进程按页面同一套数法数自己的未读(server/account-unread.ts):本机隐藏的会话在这个进程的视图状态里。
export { listHidesOf, onViewStateStaged } from '@main/core/view-state/view-state-service'
// @@@window-calls 窗口替自己的账号进程答它问的那几件(server/window-calls.ts):App 图标、App 与会话的动作,以及密码库(只答它显示的账号)。
export function answerWindowCall(method: string, params: unknown, account: string): Promise<unknown> {
  if (method === 'appNotification') return answerNotificationWindow(params, account)
  if (method === 'appLink') return answerAppLink(params, account)
  if (method === 'appBridge') return answerPageLink(params, account)
  if (method === 'appPage') return answerAppWindow(params, account)
  if (method === 'computerPage') return answerComputerPageRequest(params as ComputerPageRequest, account)
  if (method === 'taskPage') return answerTaskPageRequest(params as TaskPageRequest, account)
  if (method === 'appSurface') return answerAppSurfaceRequest(params as AppSurfaceRequest, account)
  if (method === 'appIcon') return answerAppIconCall(params)
  if (method === 'scaleImage') return answerScaleImage(params, account)
  return method === PASSWORD_WINDOW_CALL ? answerPasswordWindowCall(params, account) : answerRelayWindowCall(method, params)
}
/** The link to an account's process of this computer is gone: what it held or waited for in this window ends. */
export function accountLinkLost(account: string): void {
  takeBack(account)
  passwordAccountProcessLost(account)
}
// @@@session-data-dir 这个进程开着哪个账号的会话数据;换成别的账号要重启进它的目录(device-runtime-start.ts)。
export { sessionDataOfAnotherAccount } from '@main/db/session-data-dir'
export { onAnotherAccountShown } from '@main/core/view-state/controller'
// #6615 问题 11 扩展网关给程序盖的调用方上下文(任务、工作副本),每次调用现读。
export { callerSessionContext as emdashAgentSessionContext } from '@main/core/apps/app-programs'
// @@@touchid-passkey 网页要选通行密钥时,对话框挂在那张网页此刻所在、看得见的咕咕窗口上(停放着 / 窗口收起 ⇒ 无)。
export { visibleHostOfPage as emdashVisibleHostOfPage } from '@main/core/browser/browser-page-views'
// #6264「别的机器上的编程只给用 SSH 装上的机器」:
//  · server 模式:账号进程开本机套接字,设备连接(`gugu-server link`)与 open-url 经它到账号进程;
//  · 桌面:宿主注入「这台机器怎么直连」(SSH 一步装好时记下的映射),会话页据此开直连终端。
export { startSessionPtyAttachServer } from '@main/core/pty/attach/start-attach-server'
export { setDeviceSessionHostShellHandlers } from '@main/host-ws/device-session-host'
/** A host event to every session view: this window's, other desktops' over the device link, the dev browser's. */
export function emitSessionHostEvent<T>(event: EventDefinition<T>, data: T): void {
  events.emit(event, data)
}
export { setDirectTerminalResolver, type DirectTerminalResolver } from '@main/core/pty/direct-terminal/controller'
export { sessionBootTasks } from '../session/main/core/boot-tasks'
export { flushViewState } from '@main/core/view-state/view-state-service'
// @@@device-preferences — the first-frame answer (with the one-time move of the old keys) and the host's followers.
export { onKeyboardSettingsChanged } from '@main/core/settings/keyboard-settings'
export { answerDevicePreferences, devicePreferencesNow, onDevicePreferencesChanged, writeDevicePreferences } from '@main/core/settings/device-preferences'
export { applyWindowSettings } from '@main/core/settings/window-settings'

export { announceAgentVoiceCall } from '../session/main/core/acp/runtime-process/host'
