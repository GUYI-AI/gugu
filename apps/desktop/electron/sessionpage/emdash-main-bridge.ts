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
export { setSessionIdentityHost } from '../session/main/core/sessions/session-identity-host'
export { recordConfirmedDeviceSleep } from '../session/main/core/activity/collector'
export { commitOwnerNotification } from '../session/main/core/sessions/owner-notifications'
export { deliverPasswordBetaDecision, deliverPasswordBetaSaveResult } from './password-beta-delivery'
export { installPasswordBetaHost, passwordBetaAgent, passwordBetaRemoteHandlers } from '../password-vault/beta-host'
import { passwordVaultForHost } from '../password-vault/beta-host'
import { bindHostPasswordVault } from '../session/main/core/password-vault/host-password-vault'
// The session backend reaches the host's vault through this port; bound when this module loads, before installPasswordBetaHost.
bindHostPasswordVault(passwordVaultForHost)
export { createServerPasswordAgent } from '../password-vault/server-agent'
export { passwordRequestPresentation } from '../session/main/core/sessions/password-beta-presentation'
export { serverSessionPrivateLogin } from '../session/main/core/extensions/session-app-page-host'
export { startTeamActivityUpload, resumeTeamActivityUpload } from '../session/main/core/activity/collector'
export { archiveSession } from '../session/main/core/sessions/archiveSession'
// #3938 The bound session's model for the agent's card (presence `model_name`), and when to ask again.
export { sessionModelName } from '../session/main/core/sessions/session-model-name'
export { onSessionModelChanged } from '../session/main/core/sessions/session-model-events'
// #3884 The host's quit intent reaches session starts before the shutdown closes what an engine needs.
export { beginSessionLifeHostQuit } from '../session/main/core/sessions/session-life'
export { createDesktopAccountClosureHost } from './desktop-account-closure'
export { createDesktopAccountClosureV2Host } from './desktop-account-closure-v2'
// Session ids written as a prefix are matched against this machine's session list (main.ts localAddressRows).
export { listSessions as listLocalSessions } from '../session/main/core/session-timeline/service'
// session_message's reply_to_message_id written short is matched against the deliveries the caller was given.
export { receivedMessageIds } from '../session/main/core/sessions/session-orchestration'
export { appInbox } from '../session/main/core/extensions/app-inbox'
// #1607 node 5: pushes from another computer for an App projection watched from here; the host's requester hands them over.
export { projectionRemoteEvent } from '../session/main/core/extensions/projection-remote-viewer'
export {
  bootEmdashModule,
  startSessionpageSearchBackfill,
  startNativeConversationInboxHost,
  setSessionAdmissionPreparation,
  connectionLocal,
  readCurrentActivityInput,
  disposeEmdashModule,
  emdashRpcRouter,
  // @@@sessionpage TASKPAGE-FUSION — control-channel entries: the host injects a new ACP turn into a
  // live session-page conversation (inter-agent messaging in the 任务 tab) + reads live-session summaries for
  // a liveness pre-check. Both fail-loud; never a pty write.
  cancelEmdashTurn,
  ensureEmdashSession,
  reloadEmdashSession,
  applyEmdashSessionModelSelection,
  // 宿主往活会话里递一件事(见 SessionManager.announce)。
  announceEmdashSession,
  exportEmdashRawAcpLog,
  emdashSessionSummaries,
  emdashSessionpageSessionFacts,
  // @@@sessionpage TASKPAGE-FUSION — a project's display name, so the host can name the gugu group it
  // mirrors that project onto (spec ⑨「项目 = 群」) without deep-importing the session backend's projects/DB layer.
  emdashProjectName,
  emdashProjectRoot,
  emdashProjectOfGroup,
  emdashBirthGroup,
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
  // @@@sessionpage TASKPAGE-FUSION — the live-conversation set + a "something may have been removed"
  // trigger, so the host can reconcile its contacts/groups projection and reap agents whose conversation
  // was truly deleted; archived conversations keep their original identities.
  emdashSessionpageInventory,
  emdashSessionArchivalState,
  emdashSessionMessageRefused,
  onEmdashSessionpageReapTrigger,
  runSessionAction,
  // agent 的 session_* 跨机器(owner 2026-09-30):别的机器发来的动作、本机发起方的自述、「这个 id 在不在本机」。
  // 同 runEmdashExtensionAction 那条教训:漏在这张清单外只会在真有人跨机器时才炸。
  runRemoteSessionAction,
  // 离开这台机器的动作:本地项目 id 不出这台机器(cross-machine-sessions 的唯一出口 call 调它)。
  assertOutboundProjectIds,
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
  // #7341 第二步 项目跨设备:`projects.*` 的项目群四件事由宿主实现(sessionpage-project-group-binding.ts),
  // 对照变了经 notify 让渲染层重读。漏在这张清单外只会在有人「并进来」时才炸。
  setProjectGroupHost,
  setAssistantProjectCleanupOwner,
  runPendingAssistantProjectCleanup,
  notifyProjectGroupBindingChanged,
  type ProjectGroupHost,
  // agent 的 session_* 跨机器:别的机器问 `agentSession.*` 时由宿主答;别的机器上的 App 发来的消息由这台的 App 发信答。
  setAgentSessionHost,
  answerAppMessage,
  spawnAgentForExtension,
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
  emdashExtensionAgentContributions,
  // #6615 扩展网关经它调 main 托管的扩展程序。
  emdashExtensionPrograms,
  // D-30 每条会话开场时读:一个 App 在这台电脑上给了哪些地方,和它在库里的身份。
  emdashAppGiven,
  // F14 少了它,app_check 在哪儿都不列 —— 而症状只是「agent 从来不自检」。
  emdashExtensionCheckAvailable,
  // 少了它,guide_read apps-ui 只有字没有图 —— agent 写之前看不到咕咕的样子长什么样。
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
  withEmdashPlatformSessionRestart,
  // 模型目录第二遍探测的占位凭据注入口(实现在宿主的 harness-catalog-probe-env.ts)。
  setProbePlatformEnvResolver,
  setNativeHistoryProviderResolver,
  // @@@4972 会话发现工具的「咕咕提供的模型」读取口 —— 宿主装的就是 composer 那条 IPC 调的
  // 同一个 sessionpagePlatformCatalog,于是 agent 查到的和用户看到的是同一次计算。
  setPlatformModelCatalogResolver,
  setCustomModelEffortResolver,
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
  sessionpageBootFailures,
  onSessionpageAuthorizationActivityChange,
  listPendingSessionDirectMessages,
  acceptPendingSessionDirectMessage,
  rejectPendingSessionDirectMessage,
  recordFailedSessionDirectMessage,
  // 会话可用那一刻要排一次 outbox：收件箱 pull 的本机投影只捞 session-direct 行，
  // 用户打的第一句是 ordinary，只有 drain 能送出去（codex 的 90s 死锁即出在这一格）。
  drainSessionMessageOutboxById,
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
  setExtensionHostWindowChannel,
  setUserPathRefresher,
  setLoginShellEnvProvider,
  setHostCredentialsProbe,
  type ExtensionHostWindowChannel,
  type EmdashRpcRouter,
  type SessionAction,
  type SessionCallerContext
} from '@main/embedded-boot'
// @@@2374 — <webview> 准入策略。单独导出是为了让宿主在**加载到本模块时**就能装上,
// 不必等 bootEmdashModule 成功(它可失败,失败后宿主继续跑)。注册幂等。
export { registerWebviewAttachPolicy } from '@main/app/webview-policy'
// #6615 问题 11 扩展网关给程序盖的调用方上下文(任务、工作副本),每次调用现读。
export { callerSessionContext as emdashAgentSessionContext } from '@main/core/extensions/extension-programs'
// @@@touchid-passkey 网页要选通行密钥时,对话框挂在那张网页此刻所在、看得见的咕咕窗口上(停放着 / 窗口收起 ⇒ 无)。
export { visibleHostOfPage as emdashVisibleHostOfPage } from '@main/core/browser/browser-page-views'
// #6264「别的机器上的编程只给用 SSH 装上的机器」:
//  · server 模式:账号进程开本机套接字,设备连接(`gugu-server link`)与 open-url 经它到账号进程;
//  · 桌面:宿主注入「这台机器怎么直连」(SSH 一步装好时记下的映射),会话页据此开直连终端。
export { startSessionPtyAttachServer } from '@main/core/pty/attach/start-attach-server'
export { broadcastDeviceSessionHostEvent, setDeviceSessionHostShellHandlers } from '@main/host-ws/device-session-host'
export { setDirectTerminalResolver, type DirectTerminalResolver } from '@main/core/pty/direct-terminal/controller'
// #113 这台机器的项目记到账号上:那一份,与「它可能变了」的信号(订阅在 boot 之后,同 onEmdashSessionpageReapTrigger)。
export { deviceProjectsPublished, listDeviceProjectRecords, onDeviceProjectsMaybeChanged } from '@main/core/projects/operations/device-project-records'
export { projectFoldersPublished } from '@main/core/extensions/extension-bridge'
export { sessionBootTasks } from '../session/main/core/boot-tasks'
export { flushViewState, viewStateSnapshot } from '@main/core/view-state/view-state-service'
// @@@device-preferences — the first-frame answer (with the one-time move of the old keys) and the host's followers.
export { onKeyboardSettingsChanged } from '@main/core/settings/keyboard-settings'
export { answerDevicePreferences, devicePreferencesNow, onDevicePreferencesChanged } from '@main/core/settings/device-preferences'
