import { registerAgentVoiceCall } from './agent-voice-call'
import { createVoiceCallGateway } from './agent-voice-call/gateway'
import { oneVoiceCall } from './agent-voice-call/one-call'
import { createSessionReloadHandler } from './sessionpage-reload-host'
import './sessionpage/host-api/platform-models' // load order only: used by ./sessionpage-platform-recovery-host
import { registerHtmlPreviewAnnotationIpc } from './sessionpage/html-preview-annotation-ipc'
import './attachmentUploadHost' // load order only: used by ./sessionpage/desktop-file-host
import './password-vault/beta-runtime-port' // load order only: used by ./password-vault/desktop-host-wiring
import './password-vault/server-delivery' // load order only: used by ./password-vault/desktop-host-wiring
import './password-vault/beta-policy-reader' // load order only: used by ./password-vault/desktop-host-wiring
import { registerDesktopClosureIpc } from './account-closure/ipc'
import './account-closure/v2-auth' // load order only: used by ./account-closure-host
import { registerDesktopClosureAgentResumeIpc, registerDesktopClosureV2Ipc } from './account-closure/v2-ipc'
import { createClosureAuthChange } from './account-closure/auth-change'
import type { createDesktopClosureService } from './account-closure/service'
import './browser-user-agent-bootstrap'
import './page-navigation-bootstrap'
import './tab-history-swipe' // load order only: used by ./main-window
import './server/usage-sync' // load order only: used by ./server/desktop-server-boot
import { createSelfGuguNumber, lookupOwnGuguNumber } from './self-gugu-number'
import { createAppState } from './app-state'
import { noteExitReason } from './lib/exit-reason'
import { registerFileViewerMenus } from './file-viewer-context-menu'
import { registerContentContextMenus } from './sessionpage/content-context-menu'
import { registerHostLayer } from './host-layer'
import '@gugu/core/local/agent/firstTurnRender' // load order only: used by ./sessionpage-pty-start
import './desktopFileAccess' // load order only: used by ./sessionpage/desktop-file-host
import './sessionpage/host-api/app-host' // load order only: used by ./sessionpage/desktop-file-host
import './sessionpage/host-api/file-streams' // load order only: used by ./sessionpage/desktop-file-host
import '@gugu/core/local/files/nodeImagePreview' // load order only: used by ./sessionpage/desktop-file-host
import './imagePreview' // load order only: used by ./sessionpage/desktop-file-host
import './nativeFileHost' // load order only: used by ./sessionpage/desktop-file-host
import { registerExternalImportIpc } from './external-import/ipc'
import './resource-monitor-window' // load order only: used by ./main-window
import { writeSharedUserDataPointer } from './foundation/shared-user-data'
import { endHeldThreads, killAllProgramsSync } from './foundation/run-program'
import { setTimeout as sleep } from 'node:timers/promises'
import './sessionpage/host-api/resources' // load order only: used by ./device-actions-runtime-host
import {
  app,
  session,
  type BrowserWindow,
  ipcMain,
  dialog,
  powerMonitor,
  protocol,
} from 'electron'
import { deviceKind } from '../shared/device-kind'
import './device-free-credits' // load order only: used by ./device-free-credits-host
import './device-actions/capability-ask' // load order only: used by ./local-session-actions
import './device-actions/runtime' // load order only: used by ./device-actions-runtime-host
import './native-appearance' // load order only: used by ./desktop-host-presentation
import '@gugu/core/cloud/deviceActionCaller' // load order only: used by ./cross-machine-host
import type { DeviceActionCaller } from '@gugu/core/cloud/deviceActionCaller'
import {
  createLogger,
  currentLogFile,
  initLogging,
  installConsoleBridge,
} from './lib/logger'
import { registerAccountSessionIpcHandlers } from './account-session-ipc'
import { createRendererLogForwarder } from './local-renderer-diagnostics'
import { collectFeedbackAttachments } from './lib/feedback-bundle'
import { createBetaTypingDiagnosticsHandler } from './beta-typing-diagnostics'
import { BETA_TYPING_DIAGNOSTICS_BUILD, typingDiagnosticsEnabled } from '../shared/beta-typing-diagnostics'
import { registerErrorSummaryReporting } from './error-summary-reporting-host'
import { registerProductEvents } from './product-events-host'
import { registerErrorSummaryConsent } from './error-summary-consent-host'
import './lib/fatal-triage' // Preserve the process-failure handler's early module evaluation.
import { join } from 'path'
import 'electron-updater' // load order only: used by ./update-host
import './main-window-size' // load order only: used by ./main-window
import { saveMainWindowState } from './main-window-state'
import { createDesktopAccountProcessHost } from './account-process/account-process-host'
import { createPageSignIns } from './account-process/page-sign-ins'
import { serveAccountAuth, serveAccountWindowCalls } from './account-ready'
import { ACCOUNT_PROCESS_HOME_CHANNEL, ACCOUNT_UNREAD_CHANNEL } from '../shared/account-process-mode'
import '@shared/extensions/app-places' // load order only: used by ./sessionpage-boot-continuation
import './harness-catalog-probe-env' // load order only: used by ./emdash-bridge-loader
import './updaterCache' // load order only: used by ./update-host
import './installer-failure-log' // load order only: used by ./update-host
import './macDmgUpdater' // load order only: used by ./update-host
import './macWebAuthn' // load order only: used by ./mac-webauthn-host
import { installDeepLinkHost } from './deep-link-host'
import { registerAppServicesIpcHandlers, registerAuthLinkIpcHandlers } from './app-services-ipc'
import '../shared/update-state' // load order only: used by ./update-host
import './renderer-protocol' // load order only: used by ./desktop-ready-stages
import { holdProxyAnswersForQuit } from './egress/install' // early for load order: ./desktop-ready-stages installs it
import './shellPath' // load order only: used by ./desktop-ready-stages
import { bindElectronSupabaseAuth, onElectronAccessTokenExpired, refreshElectronSupabaseAuth, resumeElectronSupabaseRealtime } from './supabase'
import { requestRendererAuthRenewal } from './ipc-bridge'
import { createAccountResumeHandler, createDesktopSleepRecorder } from './server/account-resume-wiring'
import { applyOwnerTimeZoneContext, ownerTimeZoneFromEnvironment } from './server/owner-timezone'
import './wechat/handoff' // load order only: used by ./wechat/handoff-host
import './wechat/store' // load order only: used by ./wechat/handoff-host
import './device-command-wake' // load order only: used by ./device-runtime-start
import './owned-agent-changes' // load order only: used by ./sessionpage/desktop-owner-connections
import './sessionpage/cloud-session-names' // load order only: used by ./sessionpage/desktop-identity-boot
import './device-rpc-responder' // load order only: used by ./device-runtime-start
import { registerAgentCreationToolsIpc } from './sessionpage/agent-creation-tools-ipc'
import { refreshAgentNamingFacts } from './sessionpage/agent-naming'
import { createOwnedAgentsChanged } from './sessionpage/owned-agents-changed'
import { createPlatformCredentialRefresh } from './sessionpage/desktop-platform-credentials'
import { installResourceMonitorHost } from './sessionpage/resource-monitor-host'
import '@gugu/session-core/session-record/message-preview' // load order only: used by ./sessionpage/primary-device-rpc-host
import './server/device-link-host' // load order only: used by ./sessionpage-boot-continuation
import './server/server-names' // load order only: used by ./ssh-machines-host
import './server/tunnel-endpoint' // load order only: used by ./server-tunnel-host
import { createServerTunnelHost } from './server-tunnel-host'
import './server/tunnel-machines' // load order only: used by ./ssh-machines-host
import type { TunnelMachines } from './server/tunnel-machines'
import '../shared/tunnel-machines' // load order only: used by ./ssh-machines-host
import {
  stopRuntimeHostWithTimeout,
  runtimeAuthFromSupabaseTokens,
  clearHumanAuthSession,
  writeHumanAuthSession,
  type DeviceRuntimeHost,
  setCoreLoggerFactory
} from '@gugu/core'
import { createDeviceSelfHost } from './device-self-host'
import { edition as windowEdition } from '@gugu/edition/window'
import { startInstallationCapabilities } from '@gugu/core/cloud/optionalServices'
import '@gugu/core/cloud/chatChannels' // load order only: used by ./wechat/handoff-host
import { isOwnPage, registerAuxWindowShow } from './aux-window'
import { forwardWindowSeen } from './animation-visibility'
import './phone-device-file' // load order only: used by ./local-session-actions
// Session-page delivery is the only local agent runtime bridge. Unmapped agents fail loud.
import './sessionpage/session-injection' // load order only: used by ./sessionpage/desktop-local-delivery-host
import {
  resolveGuguIds as resolveGuguIdsForInbox,
} from '@gugu/core/local/agent/deviceCommandRuntime'
import { agentsWithInbox } from '@gugu/core/local/agent/agentInboxReader'
import '@shared/core/sessions/session-life' // load order only: used by ./local-session-actions
// #4280 —— 壳的唯一 producer 住在这里,三条渠道都从它出字节。
import './unified-session-message' // load order only: used by ./session-message-routing
import './sessionpage/agent-card-first-turn' // load order only: used by ./sessionpage-pty-start
import './sessionpage/question-card' // load order only: used by ./sessionpage/question-card-store
import './sessionpage/question-card-sync' // load order only: used by ./sessionpage/question-card-store
import { startDesktopQuestionCardSync } from './question-card-host'
import './sessionpage/session-addressing' // load order only: used by ./sessionpage/desktop-session-identities
import './sessionpage/life-source-host' // load order only: used by ./sessionpage-ready-stages
import { createDesktopSessionLifeHost } from './sessionpage/desktop-session-life-host'
import { createSessionInboxHost } from './sessionpage/inbox-host'
import { droidDaemonSessionDelivery } from './sessionpage/droid-daemon-session-delivery'
import { opencodeServeAttachSessionDelivery } from './sessionpage/opencode-serve-attach-delivery'
import './sessionpage/turn-lifecycle-relay' // load order only: used by ./sessionpage-pty-start
import { fatalSessionpageBoot as showFatalSessionpageBoot, type FatalBootDeps } from './sessionpage/fatal-boot'
// 该模块的加载副作用把 app-server 认领者注册进投递注册表(spec session-injection「认领者是注册表」)。
import {
  killAllCodexAppServerProcessGroupsSync,
  resumeAllCodexAppServerTurnWaiters,
} from './sessionpage/codex-app-server-delivery'
import './sessionpage/agent-rename-notice' // load order only: used by ./sessionpage/session-identity-events
import './sessionpage/codex-pty-provisioning' // load order only: used by ./sessionpage-platform-recovery-host
import './sessionpage/session-tui-host-start' // load order only: used by ./sessionpage-pty-start
import './sessionpage/boot-owner' // load order only: used by ./sessionpage-ready-stages
import './sessionpage/sessionpage-agent-archival' // load order only: used by ./sessionpage-ready-stages
import type { startSessionpageAgentArchivalSync } from './sessionpage/sessionpage-agent-archival'
import './sessionpage/local-session-source' // load order only: used by ./sessionpage-ready-stages
import type { HostLocalSessionSource } from './sessionpage/local-session-source'
import './sessionpage/sessionpage-agent-identity' // load order only: used by ./sessionpage/desktop-session-identities
import { installSessionIdentityEvents } from './sessionpage/session-identity-events'
import type { EventDefinition } from '../src/session/shared/lib/ipc/events'
import { MAIN_UI_EVENTS } from '../shared/main-ui-events'
import './sessionpage/sessionpage-identity-host' // load order only: used by ./sessionpage/desktop-identity-boot
import './sessionpage/sessionpage-agent-mapping' // load order only: used by ./cross-machine-host
import { liveTmuxSessionIds } from './sessionpage/detached-runtime'
import type { SessionpagePlatformHooks } from './sessionpage/sessionpage-platform-hooks'
import './sessionpage/host-resume-test-signal' // load order only: used by ./desktop-ready-stages
import './sessionpage/sessionpage-platform-recovery' // load order only: used by ./sessionpage-platform-boot
import type { SessionpagePlatformRecoveryCoordinator } from './sessionpage/sessionpage-platform-recovery'
import { SESSIONPAGE_SESSION_RELOAD_CHANNEL } from '../src/session/shared/core/agents/session-reload'
import { installSessionBackendRecovery } from './sessionpage/backend-outage-recovery-host'
import { installSessionTitleNaming } from './sessionpage/session-title-naming'
import { installSessionStatusLines } from './sessionpage/session-status-line'
import { registerClipboardNotificationIpcHandlers, registerDialogIpcHandlers, registerSessionpagePlatformIpcHandlers } from './sessionpage-platform-ipc'
import './sessionpage/sessionpage-platform-search' // load order only: used by ./device-runtime-start
import './sessionpage/desktop-delivery-lifecycle' // load order only: used by ./sessionpage-ready-stages
import './sessionpage/host-api/app-market' // load order only: used by ./sessionpage-boot-continuation
import './app-gateway' // load order only: used by ./app-gateway-runtime-host
import './app-scope' // load order only: used by ./sessionpage-boot-continuation
import { installSessionIntegrationMcp } from './sessionpage/session-integration-mcp-host'
import './sessionpage/connection-runtime' // load order only: used by ./sessionpage/desktop-owner-connections
import { createDeviceSessionpageBridgeFactory } from './device-sessionpage-bridge'
import {
  type DesktopGuguMcpHost,
} from './acp-engine-utils'
import { createDeviceRuntimeStarter } from './device-runtime-start'
// 零依赖常量模块:与会话页模块共用同一个 scheme 字面量,不把它抄成两份(见 @@@2374-ext-scheme)。
import { APP_SCHEME } from '../src/session/shared/extensions/scheme'
// 同上:零依赖常量模块。❌ 别从 files/preview-protocol 里取 —— 那条会把会话页主进程图提上来。
import { previewSchemePrivilege } from '../src/session/shared/preview/preview-url'
import { adoptEmdashBridge } from './emdash-bridge-loader'

// @@@gugu-app-scheme — 生产渲染层走自定义协议而非 file://。file:// 下动态插入的
// <script type=module> 被 Chromium 静默拒载(会话页子应用白屏根因),且 file://
// 无 V8 code cache。standard+secure 让 module/fetch/localStorage 都按正常 https 语义工作。
// 注册必须在 app ready 之前;'gugu' scheme 已被 deeplink 占用,故渲染层用 'gugu-app'。
// @@@2374-ext-scheme — 扩展包走 gugu-ext://<extensionId>/,与渲染层同理由(file:// 拒载 module
// script),另加一条:每个扩展拿到**各自独立的 secure origin**,存储彼此隔离、CSP 可按扩展钉死。
// 与 gugu-app 一起在此注册,因为 registerSchemesAsPrivileged 必须早于 app ready;协议的 handler
// 在会话页模块 boot 时装(extension-protocol.ts),那里才知道扩展装在哪。
// ❌ corsEnabled:扩展跨源取数由主进程按 manifest 白名单逐条授权(extension-network-policy.ts),
// 不给这个 scheme 开全局 CORS 通行。
protocol.registerSchemesAsPrivileged([
  {
    scheme: 'gugu-app',
    privileges: {
      standard: true,
      secure: true,
      supportFetchAPI: true,
      corsEnabled: true,
      stream: true,
      codeCache: true
    }
  },
  {
    scheme: APP_SCHEME,
    privileges: {
      standard: true,
      secure: true,
      supportFetchAPI: true,
      stream: true
    }
  },
  // @@@6156-preview-scheme — 网页预览的文件供给。与上面两个同理由在此注册(必须早于 app
  // ready);handler 在会话页模块 boot 时装(files/preview-protocol.ts),那里才拿得到工作区。
  // 每次打开预览发一个新 id 当 host,于是两份预览各自一个 secure origin、存储互不相见。
  // Who may read an address is decided by the request gate in preview-protocol.ts (previewRequestRefused), not by a
  // response's CORS headers: Chromium runs no CORS check on these responses.
  previewSchemePrivilege()
])
import { createDesktopAccountChangeHandler, createHumanAuthSessionIpc, createPushedRuntimeAuthProvider, type PushedRuntimeAuth } from './runtime-auth-provider'
import { createAccountAuth, type OwnDataAuthProvider } from './foundation/account'
import './server/server-auth' // load order only: used by ./server/desktop-server-boot'
import type { ServerAuthProvider } from './server/server-auth'
import './server/server-locale' // load order only: used by ./desktop-ready-stages
import { SESSION_FILE } from './server/server-layout'
import { storedPathPresent } from './server/stored-path'
import { EXIT_RESTART, EXIT_SIGNED_OUT, isSingleServerRun } from './server/server-exit'
import { singleServerUpdater } from './server/server-updater'
import { markStopped } from './server/server-keeper'
import './server/ssh-install/ipc' // load order only: used by ./ssh-machines-host
import './server/ssh-uninstall-ipc' // load order only: used by ./ssh-machines-host
import './server/ssh-link-ipc' // load order only: used by ./ssh-machines-host
import { callAccountApp } from './server/account-app-calls'
import type { registerSshLinkIpc } from './server/ssh-link-ipc'
import './device-rpc-requester' // load order only: used by ./cross-machine-host
import { createDeviceRpcRequester } from '@gugu/core/cloud/deviceRpcRequester'
import './cross-machine-sessions' // load order only: used by ./cross-machine-host
import type { CrossMachineSessions } from './cross-machine-sessions'
import { linkReachesDevice, sharedCrossMachineSessions, sharedDeviceActionCaller, sshTargetOfDevice } from './cross-machine-host'
import './activity-summary-query' // load order only: used by ./local-session-actions
import {
  createSshMachineStore,
  defaultSshMachinesFile,
  findSshMachine,
  sshTargetOf,
} from './server/ssh-machines'
import { setScriptDeviceTarget } from './server/run-script'
import { createDeviceHeartbeatHost } from './device-heartbeat-host'
import { createRuntimeBeforeQuitHandler, type ShutdownPhaseEvent } from './runtime-quit'
import { holdSessionStartsForDesktopQuit, runDesktopOwnedShutdown } from './desktop-owned-shutdown'
import './projection-device-runtime' // load order only: used by ./desktop-projection-host
import './projection-device-transport' // load order only: used by ./desktop-projection-host
import './update-quit' // load order only: used by ./update-host
import './update-flow' // load order only: used by ./update-host
import './update-check' // load order only: used by ./update-host
import { createSignalExit } from './signal-exit'
import { provideAccountStop } from './account-stop'
import { createNativeLegReap, createStartupFailureHandler, installDesktopProcessFailureHandlers, watchDesktopChildProcesses } from './process-exit'
import './server/activity-host' // load order only: used by ./server/desktop-server-boot
import { installDevtoolsLock } from './devtools-lock'
import { installPageFullscreen } from './page-fullscreen'
import { createMainWindowFocus, createMainWindowHost } from './main-window'
import './app-menu' // load order only: used by ./desktop-menu-host
import { createMainRendererGoneHandler, createMainRendererResponsivenessLog } from './renderer-crash-recovery'
import { menuCloseHandlerChannel } from '@shared/events/appEvents'
import { createMenuCloseRouting } from './menu-close-routing'
import './linux-pointer-media' // load order only: used by ./desktop-startup-environment
import './linux-notification-service' // load order only: used by ./app-notification-host
import { hostCopy } from './host-locale-store'
import { installedAppearance, type InstalledAppearance } from './installed-appearance'
import { loadNativeControls } from './mac-sidebar-window-controls'
import { createDesktopTrayHost } from './desktop-tray-host'
import { registerDeviceFreeCreditsHost } from './device-free-credits-host'
import { registerWebImageHost } from './web-image-host'
import { registerStickerTextIpc } from './sticker-text-ipc'
import { provideBrowserKeychainHelper } from './sessionpage/host-api/browser-keychain'
import { createCloudComputerClientHost } from './cloud-computer-client-host'
import { createWechatHandoffHost } from './wechat/handoff-host'

// ── Dual-instance support ────────────────────────────────────────────────────

import { acquireDesktopInstance } from './desktop-startup-maintenance'
import './working-directory' // load order only: used by ./desktop-startup-environment
import { registerWindowChromeIpcHandlers } from './window-chrome-ipc'
import { installDesktopFileHost } from './sessionpage/desktop-file-host'
import { createPrimaryDeviceRpcHost } from './sessionpage/primary-device-rpc-host'
import { createRecordingStreamHandlers } from './recording-stream'
import { createShellChannelRegistry, registerSessionpageAgentIpcHandlers, registerSessionpageShellIpcHandlers } from './sessionpage-shell-ipc'
import { configureAutoUpdater, createUpdateHost } from './update-host'
import { installSshMachines } from './ssh-machines-host'
import { createLocalSessionActionPort } from './local-session-actions'
import './sessionpage-pty-start' // load order only: used by ./sessionpage-ready-stages
import './sessionpage-mcp-injector' // load order only: used by ./sessionpage-ready-stages
import './sessionpage/boot-roster' // load order only: used by ./sessionpage-ready-stages
import './sessionpage-boot-continuation' // load order only: used by ./sessionpage-ready-stages
import './session-test-hooks' // load order only: used by ./sessionpage-ready-stages
import './session-message-routing' // load order only: used by ./sessionpage-ready-stages
import { createDeviceActionsRuntimeHost } from './device-actions-runtime-host'
import { getDesktopClosureHost, createDesktopClosureV2Host, createAccountClosureV2Recovery, createDesktopClosureAuthMutation } from './account-closure-host'
import { createDesktopNotificationGate, createNativeAppNotifications } from './app-notification-host'
import './sessionpage-platform-boot' // load order only: used by ./sessionpage-ready-stages
import { createSessionAgentRosterHost } from './sessionpage/session-agent-roster-host'
import './password-vault/desktop-host-wiring' // load order only: used by ./sessionpage-ready-stages
import { createSessionMcpPersistence } from './mcp-startup-host'
import { configureDesktopLaunchSwitches, configureDesktopRuntimeEnvironment, configureDesktopUserData } from './desktop-startup-environment'
import './mac-webauthn-host' // load order only: used by ./desktop-ready-stages
import { createMainWindowPresentation } from './main-window-presentation'
import { createDesktopServerAuth, serverDeviceRemovedHandler } from './server/desktop-server-boot'
import { createAppGatewayRuntimeHost } from './app-gateway-runtime-host'
import { createDesktopMenuHost } from './desktop-menu-host'
import './sessionpage/desktop-identity-boot' // load order only: used by ./sessionpage-ready-stages
import { createDesktopHostPresentation } from './desktop-host-presentation'
import { createDesktopLocalDeliveryHost } from './sessionpage/desktop-local-delivery-host'
import './sessionpage/desktop-owner-connections' // load order only: used by ./sessionpage-ready-stages
import './sessionpage/desktop-project-host' // load order only: used by ./sessionpage-ready-stages
import { createDesktopProjectionHost } from './desktop-projection-host'
import { envelopeSenderIdentities, localSessionPeers } from './sessionpage/desktop-session-identities'
import { createAccountRestart, scheduleDesktopRelaunch } from './desktop-relaunch'
import { TERMINALS_LEFT_MS } from '../shared/account-switch'
import { confirmInterrupt, showTerminalStillRunning } from './confirm-interrupt'
import { interruptCopy } from '../shared/host-localization'
import { quitCaller } from './quit-caller'
import { createAgentModelSelectionHost } from './sessionpage/agent-model-selection-host'
import { createDesktopReadyStages } from './desktop-ready-stages'
import { createSessionpageReadyStages } from './sessionpage-ready-stages'
import { logMainEventLoopStalls } from './main-event-loop-log'
import { setAccountDirectoryLock } from './sessionpage/host-api/session-data'
import { holdDirectory, releaseDirectory } from './server/server-account-instance-lock'
import { dataPath } from '@gugu/core/local/state/localData'

// Session data opens under its directory's lock, taken in this process's lock table (@@@process-locks): a window, or an
// account process that already holds its directory; the kernel lets it go when this process ends.
setAccountDirectoryLock(holdDirectory, releaseDirectory)

const IS_TEST_MODE = process.env.GUGU_TEST_MODE === '1'
// 咕咕 server(product spec):同一份主进程,没有窗口。由 server-entry.ts 置位。
// 没有窗口 ⇒ 不建窗口、不建托盘、不弹界面更新;登录态由主进程自己持有(server/server-auth.ts)。
const SERVER_MODE = process.env.GUGU_SERVER_MODE === '1'

const userDataDir = configureDesktopUserData(SERVER_MODE, writeSharedUserDataPointer)
// @@@logging (#2382) - 日志要尽早起来,但必须在 userData 定好之后(日志文件就落在 userData/logs 里)。
// installConsoleBridge:存量 console.* 立刻进文件(逐个改成结构化调用是增量的事)。
// 未捕获异常/未处理拒绝在这之前是彻底静默的 —— 打包后连崩在哪都不知道。
const logDir = dataPath(app.getPath('userData'), 'logs')
initLogging({
  dir: logDir,
  // 生产/开发由 app.isPackaged 判(打包后 NODE_ENV 是 undefined,靠它会把生产当成 dev)
  level: app.isPackaged ? 'info' : 'debug',
  stdout: !app.isPackaged || process.env.GUGU_LOG_STDOUT === '1',
})
installConsoleBridge()
const mainLoopLogger = createLogger('process/event-loop')
app.once('will-quit', logMainEventLoopStalls((detail, message) => mainLoopLogger.info(detail, message)))
// core 是 transport-agnostic 的(同一份代码也跑在 cloud worker / 脚本里),所以它只认接口;
// 主进程在这里把 pino 塞进去,core 的日志就和主进程同流、同脱敏、同落盘。
setCoreLoggerFactory((scope) => createLogger(`core/${scope}`))
const autonomyDebugLogger = createLogger('autonomy-debug')
// #4008 会话页会话状态 → 咕咕运行事实这条路上的告警(身份解析不到、快照读失败)。
const sessionpageActivityLogger = createLogger('sessionpage/activity')
// 应用重启(设置 → 设备动作里的「重启」)这条路上的日志必须落盘 —— 进程都没了,stdout 没人接。
const relaunchLogger = createLogger('relaunch')
const integrationMcpLogger = createLogger('sessionpage/integration-mcp')
// @@@devtools-lock — 锁定态本身与它被突破时都要落盘:装机包上出问题时,日志文件是唯一的现场。
const devtoolsLockLogger = createLogger('devtools-lock')
const notificationLogger = createLogger('notification')
const windowMenuLogger = createLogger('window-menu')

const notificationGate = createDesktopNotificationGate(notificationLogger)
const deviceHeartbeatLogger = createLogger('device/heartbeat')
const assistantRetireLogger = createLogger('assistant/retire')
// @@@2125 Crash and rejection logging share the existing handlers below so each incident is recorded once.
// pid 已在每行的 base 里,❌ 别再显式带一次(实测落盘那行出现两个 "pid" 键 —— 合法但脏,jq 只取后一个)
createLogger('process').info({ logFile: currentLogFile() }, '日志已就绪')
autonomyDebugLogger.info({ enabled: process.env.GUGU_DEBUG_AUTONOMY === '1' }, 'boot')
const processGoneLogger = createLogger('process-gone')
watchDesktopChildProcesses(app, () => state.isQuitting, processGoneLogger)
configureDesktopLaunchSwitches(devtoolsLockLogger)
forwardWindowSeen()
// @@@devtools-lock — 必须在任何窗口创建之前注册 'web-contents-created',否则主窗口漏在守卫外面。
installDevtoolsLock((url) => {
  // 走到这里说明前面几层漏了 —— 这是要查的 bug,不是正常态,所以留证不静默。
  devtoolsLockLogger.error({ url }, 'DevTools 在锁定态下被打开,已强制关闭')
})
installPageFullscreen()
registerContentContextMenus(ipcMain)
registerHostLayer(ipcMain)
registerAuxWindowShow(ipcMain)
registerFileViewerMenus(app, () => hostCopy().fileViewerMenu, (error) => {
  processGoneLogger.error({ error: String(error) }, 'Content context menu failed')
}, (host) => isOwnPage(host.getURL(), state.mainWindow?.webContents.getURL() ?? ''))
// @@@gugu-tier - inlined at build time by vite (define in vite.config.mts), default 'production'.
declare const __GUGU_TIER__: string
declare const __GUGU_BUILD_DISTRIBUTION__: string

configureDesktopRuntimeEnvironment(userDataDir, __GUGU_TIER__, __GUGU_BUILD_DISTRIBUTION__, message => console.log(message))
// ────────────────────────────────────────────────────────────────────────────

const hasSingleInstanceLock = acquireDesktopInstance(SERVER_MODE)

let startSessionpageAgentRehydration!: (rehydration: Promise<void>) => void
const state = {
  mainWindow: null as BrowserWindow | null,
  mainRendererDocument: 0,
  // F33: Renderer-pushed identity. Undefined means the window has not reported; null means signed out.
  pushedHumanAuth: undefined as PushedRuntimeAuth,
  humanAuthRevision: 0,
  sessionLifeBooted: false,
  desktopClosureBootReady: false,
  desktopClosureService: undefined as ReturnType<typeof createDesktopClosureService> | undefined,
  emdashBridge: null as EmdashBridgeModule | null,
  // @@@4865 This chunk is imported at readiness. Adoption and hook registration follow synchronously.
  emdashBridgeModule: null as EmdashBridgeModule | null,
  // #777: Device identification uses the same live provider as the host.
  authProvider: null as OwnDataAuthProvider | null,
  serverAuth: null as ServerAuthProvider | null,
  deviceRuntimeHost: null as DeviceRuntimeHost | null,
  primaryGuguMcpHost: null as DesktopGuguMcpHost | null,
  crossMachineRequester: null as ReturnType<typeof createDeviceRpcRequester> | null,
  isQuitting: false,
  sessionpagePlatformRecovery: null as SessionpagePlatformRecoveryCoordinator | null,
  sessionpagePlatformRecoveryHooks: null as SessionpagePlatformHooks | null,
  // Starts watching the active account after the session host boots.
  watchOwnerConnections: null as (() => void) | null,
  notifyNativePublicationIdentityChanged: null as (() => void) | null,
  notifyNativePublicationAuthRefreshed: null as (() => void) | null,
  adoptCloudSessionNames: null as (() => Promise<void>) | null,
  reconcileSessionpagePlatformOnResume: null as (() => Promise<void>) | null,
  sessionpageArchival: undefined as ReturnType<typeof startSessionpageAgentArchivalSync> | undefined,
  sessionpageLocalSessionSource: null as HostLocalSessionSource | null,
  hostThemeColors: undefined as Record<string, string> | undefined,
  sshLinks: null as ReturnType<typeof registerSshLinkIpc> | null,
  tunnelMachines: null as TunnelMachines | null,
  closeTunnelMachines: null as (() => void) | null,
  // Deliveries and restored cards wait for boot to attach the real rehydration promise.
  sessionpageAgentRehydration: new Promise<void>((resolve, reject) => {
    startSessionpageAgentRehydration = rehydration => rehydration.then(resolve, reject)
  }),
}
const focusMainWindow = createMainWindowFocus({ get window() { return state.mainWindow } })
let installed: InstalledAppearance | null | undefined
function desktopAppearance() {
  if (SERVER_MODE || !app.isReady()) return null
  if (installed === undefined) installed = installedAppearance(__GUGU_TIER__)
  return installed
}
const trayHost = createDesktopTrayHost({
  appearance: desktopAppearance,
  state,
  focusMainWindow,
  setDockBadge: (count) => app.setBadgeCount(count),
  setTaskbarBadge: (window, icon, label) => window.setOverlayIcon(icon, label),
})
const createDeviceSessionpageBridge = createDeviceSessionpageBridgeFactory(() => ({
  getSessionpageLocalDelivery, stopSessionpageAgent, retireSessionpageAgent, ensureSessionpageSessionReady,
  applyAgentModelSelectionOnDevice, desktopAuthProvider, loadEmdashBridge,
  authProvider: () => state.authProvider,
  localDeviceId: () => localDeviceId(),
}))
const { kickInboxForAgent, settleSessionLifeSources, onSessionpageSessionLive } = createSessionInboxHost({
  getAuth: () => state.authProvider?.getAuth(),
  loadEmdashBridge,
  getSessionpageLocalDelivery: () => getSessionpageLocalDelivery(),
  createDeviceSessionpageBridge,
})
const anotherAccount = (id: string): boolean => state.emdashBridge?.sessionDataOfAnotherAccount(id) ?? false
const mainAccount = createAccountAuth({
  anotherAccount,
  provider: () => state.authProvider,
  adopt: (created) => { state.authProvider = created },
  createProvider: () => createPushedRuntimeAuthProvider(() => state.pushedHumanAuth, { requestRenewal: requestRendererAuthRenewal }),
  pushedAuth: () => state.pushedHumanAuth,
  ...(SERVER_MODE ? { serverAccountId: () => state.serverAuth?.signedInUserId() ?? null } : {}),
})
const {
  accountId, auth: readAuth, provider: desktopAuthProvider, requireAuth, sessionpageAuth: getSessionpageAuth, signedIn,
} = mainAccount
// server 模式下没有渲染进程可问:登录态由主进程持有,四处 `state.authProvider ??= …` 因此直接拿到它。
const projectionDeviceRuntime = createDesktopProjectionHost({
  readAuth,
  getDeviceRuntimeHost: () => state.deviceRuntimeHost,
  loadEmdashBridge,
})
if (SERVER_MODE) {
  state.serverAuth = createDesktopServerAuth(() => projectionDeviceRuntime.invalidate())
  mainAccount.adoptSource(state.serverAuth)
  serveAccountAuth(readAuth)
  serveAccountWindowCalls({
    announceVoiceCall: ({ sessionId, active, callId, prompt }) => announceVoiceCallHere(sessionId, active, callId, prompt),
    deviceSlept: sleep => recordDeviceSleep(sleep),
    // The shim's powerMonitor never fires on its own: whatever listens to it here hears the window's.
    hostResumed: () => { powerMonitor.emit('resume') },
    busySessions: () => sessionBridge().sessionsLeavingInterrupts(),
    stopTerminals: () => sessionBridge().stopTerminalsBeforeLeaving(),
  })
}
function sessionBridge() {
  const bridge = loadEmdashBridge()
  if (!bridge) throw new Error('The session host is not up')
  return bridge
}
const rendererAccountKnown = Promise.withResolvers<void>()
// @@@account-processes - with GUGU_ACCOUNT_PROCESS_MODE=1 (Beta and dev builds by default): each signed-in account's sessions in a
// process of its own (account-process/account-processes.ts). That process is the account's device; the window then
// starts no device runtime of its own, so no two processes write one device row.
/** account id → its unread badge, as its process last reported it (an account whose process runs and has counted). */
const accountUnread = new Map<string, number>()
const accountProcessHost = createDesktopAccountProcessHost({
  accountId,
  // Resolving it announces the device the account process just reported to whoever waits (local-device-identity.ts).
  deviceReported: () => { void localDeviceId() },
  getAuth: async () => (state.authProvider ? state.authProvider.getAuth() : null),
  window: () => state.mainWindow,
  copy: () => hostCopy().accountProcess,
  homeChanged: (home) => {
    state.emdashBridgeModule?.setWindowAppAccount(home?.accountId ?? null)
    windowDeviceActions().accounts.shown(home?.accountId ?? null)
    const window = state.mainWindow
    if (window && !window.isDestroyed()) window.webContents.send(ACCOUNT_PROCESS_HOME_CHANNEL, home)
  },
  unreadReported: (account, count) => {
    createLogger('account-unread').info({ account, count }, 'unread badge from the account process')
    if (count === null) accountUnread.delete(account)
    else accountUnread.set(account, count)
    const window = state.mainWindow
    if (window && !window.isDestroyed()) window.webContents.send(ACCOUNT_UNREAD_CHANNEL, Object.fromEntries(accountUnread))
  },
  appearance: () => ({ locale: currentHostLocale(), dark: readWindowTone() === 'dark' }),
})
ipcMain.handle(ACCOUNT_PROCESS_HOME_CHANNEL, () => accountProcessHost?.home() ?? null)
// Each signed-in account's unread badge as its process counts it (server/account-unread.ts, design §3): for the switcher.
ipcMain.handle(ACCOUNT_UNREAD_CHANNEL, () => Object.fromEntries(accountUnread))
// Every signed-in account's page sign-in, kept sealed for a switch (page-sign-ins.ts): only with accounts in their own processes.
const pageSignIns = accountProcessHost && createPageSignIns(app.getPath('userData'))

const cloudComputerClient = createCloudComputerClientHost(readAuth)
const handOffWechatIfAny = createWechatHandoffHost({ serverMode: SERVER_MODE, readAuth })
bindElectronSupabaseAuth(async (forceRefresh) =>
  (await readAuth({ forceRefresh }))?.accessToken ?? null)
// The backend refused a main request's token as expired: the window that pushed it renews it (no window: a server, whose own
// refresher renews before exp).
onElectronAccessTokenExpired(requestRendererAuthRenewal)
// The installation's optional services (official models, hosting, billing): read once, retried until answered.
const capabilitiesLogger = createLogger('installation-capabilities')
void app.whenReady().then(() => startInstallationCapabilities(error =>
  capabilitiesLogger.error({ err: error }, 'capabilities() unreadable; optional services stay hidden, retrying')))
const questionCardSync = startDesktopQuestionCardSync(readAuth)
void app.whenReady().then(() => questionCardSync.wake())
app.once('will-quit', questionCardSync.stop)

const stableMcpPersistence = createSessionMcpPersistence({
  state, loadEmdashBridge,
})
const integrationMcp = installSessionIntegrationMcp({
  getAuthProvider: () => state.authProvider,
  persistence: () => stableMcpPersistence('integration-mcp'),
  logger: integrationMcpLogger,
})
const {
  currentHost: currentAppGatewayHost, getAppGatewayHost, appCallerSessionContext, appActionsFor,
} = createAppGatewayRuntimeHost({
  stableMcpPersistence,
  loadEmdashBridge,
  emdashBridge: () => state.emdashBridge,
})
const getSessionpageLocalDelivery = createDesktopLocalDeliveryHost({
  sessionpageAgentRehydration: () => state.sessionpageAgentRehydration,
  sessionpageArchival: () => state.sessionpageArchival,
  isQuitting: () => state.isQuitting,
  loadEmdashBridge,
  kickInboxForAgent,
})
void state.sessionpageAgentRehydration.catch(() => undefined)
function noteQuitIntent(): void {
  state.isQuitting = true
  holdSessionStartsForDesktopQuit(() => state.emdashBridge)
}

const { revokeAgentCards, onLocalAgentRosterRemoved, retireSessionpageAgent, stopSessionpageAgent } = createSessionAgentRosterHost({
  loadEmdashBridge,
  mcpHosts: () => [state.primaryGuguMcpHost, integrationMcp.currentHost(), currentAppGatewayHost()],
  assistantRetireLogger,
})

const applyAgentModelSelectionOnDevice = createAgentModelSelectionHost({
  currentAuthProvider: () => state.authProvider,
  getSessionpageLocalDelivery,
  loadEmdashBridge,
})

// ⌘W 交给主窗渲染层的前提是它认领了「关闭」(menu-close-routing.ts);认领随那一页的文档与进程走。
const menuCloseRouting = createMenuCloseRouting()
ipcMain.on(menuCloseHandlerChannel.name, (event, handles: unknown) => menuCloseRouting.claim(event.sender.id, handles === true))

const { refresh: refreshApplicationMenu, keyboardChanged } = createDesktopMenuHost({
  state,
  focusMainWindow,
  menuCloseRouting,
  onMenuInstalled: () => {
    if (process.platform !== 'darwin') return
    const look = desktopAppearance()
    if (look) loadNativeControls()?.setAppMenuTitle(look.name)
  },
})

const {
  publishSessionHostLocale, applyHostLocale, applyDevicePreferences, currentHostLocale,
  hostPresentationListeners, tellHostPresentationChanged,
} = createDesktopHostPresentation({
  state,
  trayHost,
  refreshApplicationMenu,
})
if (accountProcessHost) hostPresentationListeners.add(() => accountProcessHost.appearanceChanged())

const selfGuguNumber = createSelfGuguNumber({
  userId: accountId,
  lookup: userId => lookupOwnGuguNumber(userId, readAuth, resolveGuguIdsForInbox),
  changed: tellHostPresentationChanged,
  failed: (error) => createLogger('extensions/self').error({ error: String(error) }, 'Looking up the account\'s own 咕咕号 failed'),
})

const { readAppState, writeAppState } = createAppState(() => app.getPath('userData'))

const {
  readWindowTone, windowBackground, syncWindowTone, loadMainWindowContents, askAfterRepeatedRendererCrashes, contentsRequested,
} = createMainWindowPresentation({
  state,
  IS_TEST_MODE,
  readAppState,
  writeAppState,
  tellHostPresentationChanged,
})

const { maybeShowCloseToTrayHint, showAuthExpiredNotification, notifyPasswordVault, showNotification } = createNativeAppNotifications({
  notificationGate,
  isTestMode: IS_TEST_MODE,
  notificationLogger,
  state,
  readAppState,
  writeAppState,
  notifyClicked: (chatId) => sendUiEvent(MAIN_UI_EVENTS.notificationClicked, { chatId }),
  reportAuthExpired: message => console.warn(message),
})

// 主窗口渲染进程没了:说出来并重新载入,连着崩就停下来当面问(renderer-crash-recovery.ts)。
const handleMainRendererGone = createMainRendererGoneHandler({
  isQuitting: () => state.isQuitting,
  now: () => Date.now(),
  reload: () => loadMainWindowContents(),
  ask: askAfterRepeatedRendererCrashes,
  quit: () => app.quit(),
  log: processGoneLogger,
})
const mainRendererResponsiveness = createMainRendererResponsivenessLog({
  now: () => Date.now(),
  isQuitting: () => state.isQuitting,
  stackFrame: () => {
    const contents = state.mainWindow?.webContents
    if (!contents || contents.isDestroyed()) return
    return contents.mainFrame ?? undefined
  },
  rendererPid: () => state.mainWindow?.webContents.getOSProcessId() ?? -1,
  gpuProcess: () => {
    const gpu = app.getAppMetrics().find((metric) => metric.type === 'GPU')
    return gpu ? { pid: gpu.pid, workingSetKb: gpu.memory.workingSetSize, cpuPercent: gpu.cpu.percentCPUUsage } : null
  },
  log: processGoneLogger,
})
app.on('before-quit', mainRendererResponsiveness.stop)

const createWindow = createMainWindowHost(() => ({
  mainWindow: () => state.mainWindow,
  assignMainWindow: (win) => { state.mainWindow = win },
  windowBackground,
  IS_TEST_MODE,
  isQuitting: () => state.isQuitting,
  tray: trayHost.currentTray,
  updateQuit: () => updateQuit,
  updaterLogger: () => updaterLogger,
  maybeShowCloseToTrayHint,
  mainRendererDocument: () => state.mainRendererDocument,
  setMainRendererDocument: (value) => { state.mainRendererDocument = value },
  menuCloseRouting,
  handleMainRendererGone,
  mainRendererResponsiveness,
  reconcileSessionpagePlatformOnResume: () => state.reconcileSessionpagePlatformOnResume,
  loadMainWindowContents,
}))

const serverTunnelHost = createServerTunnelHost({
  SERVER_MODE, localDeviceId: () => localDeviceId(), deviceRuntimeHost: () => state.deviceRuntimeHost,
})
const { ensureServerTunnelEndpoint, tunnelRpcHandlers } = serverTunnelHost

const { deviceActionsRuntime, windowDeviceActions, deviceActionsRuntimeInstance } = createDeviceActionsRuntimeHost({
  localDeviceId: () => localDeviceId(), deviceRuntimeHost: () => state.deviceRuntimeHost,
})
installResourceMonitorHost(deviceActionsRuntimeInstance)

const claimFreeCreditsForOwner = registerDeviceFreeCreditsHost(() => state.authProvider)
registerWebImageHost()
registerStickerTextIpc(() => deviceActionsRuntime().macHelper())
provideBrowserKeychainHelper(() => deviceActionsRuntime().macHelper())

const restartForAccount = createAccountRestart({
  log: relaunchLogger,
  serverMode: SERVER_MODE,
  exitForSupervisor: () => exitOnSignal('SIGTERM', EXIT_RESTART),
  terminalsGivenTimeToStop,
  relaunch: () => scheduleDesktopRelaunch(relaunchLogger),
})
const startDeviceRuntimeWhenRendererReady = createDeviceRuntimeStarter(() => ({
  SERVER_MODE,
  accountProcessesOwnDevice: accountProcessHost !== null,
  mainWindow: () => state.mainWindow,
  signedInProvider: signedIn.provider,
  anotherAccount,
  primaryGuguMcpHost: () => state.primaryGuguMcpHost,
  setPrimaryGuguMcpHost: (host) => { state.primaryGuguMcpHost = host },
  stableMcpPersistence,
  integrationMcpServersFor: integrationMcp.serversFor,
  signedInMcpServerFor: integrationMcp.signedInServerFor,
  integrationMcpLogger,
  deviceRuntimeHost: () => state.deviceRuntimeHost,
  setDeviceRuntimeHost: (host) => { state.deviceRuntimeHost = host },
  ensureServerTunnelEndpoint,
  watchOwnerConnections: () => state.watchOwnerConnections,
  desktopClosureBootReady: () => state.desktopClosureBootReady,
  desktopClosureHost,
  createPrimaryDeviceRpcHandlers,
  uploadHeldFile,
  heartbeatRowSources: () => heartbeatRowSources,
  deviceLabelOption,
  localCapabilities,
  localDeviceId,
  createDeviceSessionpageBridge,
  onLocalAgentRosterRemoved,
  claimFreeCreditsForOwner,
  emdashBridge: () => state.emdashBridge,
  showAuthExpiredNotification,
  serverAuth: () => state.serverAuth,
  serverDeviceRemovedHandler,
  restartForAccount,
}))

const { localCapabilities, getLocalDeviceSelfSnapshot } = createDeviceSelfHost({
  // With accounts in their own processes, the device runtime is the account process's; its reported id is the verified one.
  runtimeReady: () => accountProcessHost !== null || !!state.deviceRuntimeHost,
  localDeviceId: () => localDeviceId(),
  loadEmdashBridge,
})

const { heartbeatRowSources, deviceLabelOption, localDeviceId } = createDeviceHeartbeatHost({
  serverMode: SERVER_MODE,
  accountProcessDevice: accountProcessHost && ((options) => accountProcessHost.deviceId(options?.owner)),
  getAuth: async () => (state.authProvider ? state.authProvider.getAuth() : null),
  loadEmdashBridge,
  deviceActionsRuntime,
  localCapabilities,
  warn: (message) => deviceHeartbeatLogger.warn({}, message),
})

// The window chrome's IPC (badge, title bar, app focus and presence, tone, system languages, first frame): window-chrome-ipc.ts.
const { appPresence } = registerWindowChromeIpcHandlers({
  setUnreadChatMessages: trayHost.setUnreadChatMessages,
  applyUnreadBadge: trayHost.applyUnreadBadge,
  state,
  applyHostLocale,
  windowMenuLogger,
  readWindowTone,
  syncWindowTone,
  tellHostPresentationChanged,
})
// @@@logging (#2382) - renderer 的日志回传到主进程,和主进程日志同流、同脱敏、同落盘:
// 渲染侧崩在用户机器上时,`console` 只活在 devtools 里,拿不回来。
const betaTypingDiagnosticsEnabled = typingDiagnosticsEnabled(BETA_TYPING_DIAGNOSTICS_BUILD, process.env.GUGU_TYPING_DIAGNOSTICS)
const typingDiagnostics = createBetaTypingDiagnosticsHandler({
  enabled: betaTypingDiagnosticsEnabled,
  directory: () => dataPath(app.getPath('userData'), 'diagnostics', 'typing'),
  mainWindowId: () => state.mainWindow && !state.mainWindow.isDestroyed() ? state.mainWindow.webContents.id : undefined,
  version: app.getVersion(),
  captureTarget: () => state.mainWindow && !state.mainWindow.isDestroyed() ? state.mainWindow.webContents : null,
})
const forwardRendererLog = createRendererLogForwarder({ getMetrics: () => app.getAppMetrics(), typing: typingDiagnostics })
registerHtmlPreviewAnnotationIpc()
registerAppServicesIpcHandlers({
  mainWindow: () => state.mainWindow,
  collectFeedbackAttachments,
  forwardRendererLog,
  // Declared further down this file: read when a channel is invoked, never here.
  updateChecks: () => updateChecks,
  updaterState: () => updaterState,
  downloadUpdate: () => updateHost.downloadUpdate(),
  installUpdate: () => updateHost.installUpdate(),
  updaterLogger: () => updaterLogger,
})
const editionHost = windowEdition.register({ auth: readAuth, getWindow: () => state.mainWindow })
registerAuthLinkIpcHandlers({ mainWindow: () => state.mainWindow, linkScheme: () => GUGU_LINK_SCHEME, openedLinks: () => openedLinks })
const {
  remoteFileTempRoot, desktopFiles, nativeFiles, uploadHeldFile, resumeDeclaredUploads, sessionSocialBridge,
} = installDesktopFileHost({
  readAuth,
  requireAuth,
  accountProcessDevice: accountProcessHost?.deviceId,
  links: () => state.sshLinks,
  linkReaches,
  hasEmdashBridge: () => !!state.emdashBridge,
  readOwnSessionExecution: sessionId => state.emdashBridge?.readOwnSessionExecution?.(sessionId),
  appActionsFor,
})

// The window's calls and the ones phones make through this computer are all announced here, so here a new one replaces the last.
const voiceCalls = oneVoiceCall()
/** A voice call told to a session this process hosts. A replaced call no longer speaks for its session. */
async function announceVoiceCallHere(sessionId: string, active: boolean, callId: string, prompt?: string): Promise<boolean | 'replaced'> {
  return voiceCalls.announce(callId, active, async () => await state.emdashBridge?.announceAgentVoiceCall(sessionId, active, callId, prompt) ?? false)
}
// An account's process of this desktop answers it too: it is the device a phone calls (no window there, so no window IPC).
const voiceCallRpc = deviceKind() === 'server' ? {} : registerAgentVoiceCall(
  () => state.mainWindow?.webContents, accountId,
  accountProcessHost?.announceVoiceCall ?? announceVoiceCallHere,
  createVoiceCallGateway(() => state.authProvider),
)
const recordingLog = createLogger('recording-stream')
const createPrimaryDeviceRpcHandlers = createPrimaryDeviceRpcHost({
  voiceCallRpc,
  loadEmdashBridge, projectionDeviceRuntime, deviceActionsRuntime, tunnelRpcHandlers, desktopFiles,
  recordings: SERVER_MODE ? {} : createRecordingStreamHandlers({
    directory: dataPath(app.getPath('userData'), 'recordings'),
    ownerId: async () => (await readAuth())?.userId ?? null,
    logged: event => recordingLog.info(event, 'phone recording chunk staged'),
  }),
})

// @@@payment-window (#1907) - 支付在专用 BrowserWindow 原生 POST 落地,主窗不再被支付页顶掉。
// @@@local-runtime-open - Opening a terminal window is strictly local, so it bypasses cloud device commands.
// The renderer's harness selectors consume this exact main-process reachability decision.
registerAgentCreationToolsIpc()
const { remoteShellHandlers, handleShellChannel } = createShellChannelRegistry()

registerSessionpagePlatformIpcHandlers({ handleShellChannel, desktopAuthProvider, readAuth, desktopFiles })

installSessionBackendRecovery(() => state.sessionLifeBooted ? bootedSessionLife() : null)

handleShellChannel(SESSIONPAGE_SESSION_RELOAD_CHANNEL, createSessionReloadHandler(loadEmdashBridge))

registerClipboardNotificationIpcHandlers({ showAppNotification: showNotification })

const externalImport = SERVER_MODE ? null : registerExternalImportIpc({
  ipc: ipcMain,
  getWindow: () => state.mainWindow,
  getOwner: accountId,
})

const onHumanAuthSessionChanged = createDesktopAccountChangeHandler({
  notifyPublication: (sameAccount) => sameAccount
    ? state.notifyNativePublicationAuthRefreshed?.() : state.notifyNativePublicationIdentityChanged?.(),
  state,
  markRendererAccountKnown: () => rendererAccountKnown.resolve(),
  resumeClosure: () => resumeAccountClosureV2(),
  wakeQuestions: () => questionCardSync.wake(),
  notifyExternalImport: () => externalImport?.ownerChanged(),
  resumeDeclaredUploads,
  invalidateProjection: () => projectionDeviceRuntime.invalidate(),
  accountId,
  adoptCloudSessionNames: () => state.adoptCloudSessionNames?.(),
  notifyNativeFiles: (owner) => nativeFiles.ownerChanged(owner),
  refreshRealtimeAuth: refreshElectronSupabaseAuth,
  notifyDevice: () => state.deviceRuntimeHost?.notifyAuthChanged(),
  notifyTunnels: () => state.tunnelMachines?.accountChanged(),
  localDeviceId,
  handOffWechat: handOffWechatIfAny,
  refreshPlatformCredentials: () => refreshPlatformCredentials(),
})
const { refresh: refreshPlatformCredentials, watchBoot: watchPlatformCredentialsBoot } = createPlatformCredentialRefresh()
// F33 渲染进程的协调器每接受一次会话(登录、每次续期)都写这份镜像,登出 / 会话永久丢失时清掉 ——
// 这就是它把令牌推给主进程的那一条路,主进程记下来,平时的 getAuth 就不再问渲染进程。
// 先记再写盘:落盘失败也不该让主进程继续用续期前的那份。
// session-life runs for exactly one account. Its sign-out tears sessions down with the old credentials, so it is
// awaited before they are replaced or cleared (contract v3.1 #10); a renewal of the same account changes nothing.
const desktopClosureReady = Promise.withResolvers<void>()
void desktopClosureReady.promise.catch(() => undefined)
// No session host boots here when the accounts run in their own processes: closing an account from here fails, said.
if (accountProcessHost) desktopClosureReady.reject(new Error('Account closure is not available while accounts run in their own processes'))
function desktopClosureHost() {
  return getDesktopClosureHost({
    serverMode: SERVER_MODE,
    state,
    loadEmdashBridge,
    humanAuthUserId: signedIn.accountId,
    bootedSessionLife,
    errorSummaryConsent: () => errorSummaryConsent,
    projectionDeviceRuntime,
    nativeFiles,
    onHumanAuthSessionChanged,
  })
}
if (!SERVER_MODE) registerDesktopClosureIpc(ipcMain, () => state.mainWindow, desktopClosureHost)
const desktopClosureV2Host = createDesktopClosureV2Host(() => ({
  desktopClosureReady,
  loadEmdashBridge,
  desktopClosureHost,
  state,
  localDeviceId,
  bootedSessionLife,
  humanAuthUserId: signedIn.accountId,
}))
if (!SERVER_MODE) registerDesktopClosureV2Ipc(ipcMain, () => state.mainWindow, desktopClosureV2Host)
if (!SERVER_MODE) registerDesktopClosureAgentResumeIpc(ipcMain, () => state.mainWindow, desktopClosureV2Host)
const resumeAccountClosureV2 = createAccountClosureV2Recovery({
  serverMode: SERVER_MODE,
  state, desktopClosureV2Host,
})
const {
  bootedSessionLife, sessionLifeLeaveIfChanging, sessionLifeEnter, watchSessionLifeBoot,
} = createDesktopSessionLifeHost({
  serverMode: SERVER_MODE, accountId, readAuth, loadEmdashBridge, desktopClosureHost,
  state,
})
// 「帮助改进咕咕」开关在所有桌面版上都记;发送由已发布桌面构建、接收地址和同一个本机开关共同控制。
const errorSummaryConsent = registerErrorSummaryConsent({
  eligible: !SERVER_MODE,
  owner: () => state.pushedHumanAuth === undefined ? undefined : signedIn.accountId(),
})
registerErrorSummaryReporting({
  serverMode: SERVER_MODE,
  tier: __GUGU_TIER__,
  distribution: __GUGU_BUILD_DISTRIBUTION__,
  owner: () => state.pushedHumanAuth === undefined ? undefined : signedIn.accountId(),
})
registerProductEvents({ serverMode: SERVER_MODE, tier: __GUGU_TIER__, distribution: __GUGU_BUILD_DISTRIBUTION__ })
const humanAuthSessionIpc = createHumanAuthSessionIpc({
  toAuth: runtimeAuthFromSupabaseTokens,
  set: (auth) => {
    state.pushedHumanAuth = auth
    state.humanAuthRevision += 1
    errorSummaryConsent.identityChanged()
    // The account processes follow the window's identity the moment it changes, not once it is written to disk. Never
    // rejects: a start that fails is shown on the window by the host itself.
    void accountProcessHost?.accountChanged()
  },
  revoke: () => {
    projectionDeviceRuntime.invalidate()
    editionHost.identityChanged(state.pushedHumanAuth && typeof state.pushedHumanAuth === 'object' ? state.pushedHumanAuth : null)
  },
  persist: (mirror: Parameters<typeof writeHumanAuthSession>[0]) => writeHumanAuthSession(mirror),
  erase: () => clearHumanAuthSession(),
  // Accounts in their own processes: signing out is recorded for the account leaving, and its process stops and its
  // sign-in goes after (account-process-host.ts); nothing waits for it. The window runs no sessions of its own to drain.
  leaveIfChanging: accountProcessHost ? (next) => accountProcessHost.leave(next) : sessionLifeLeaveIfChanging,
  enter: sessionLifeEnter,
  changed: onHumanAuthSessionChanged,
  // Account closure guards the sessions this process runs: none when they run in the accounts' own processes.
  prepareChange: SERVER_MODE || accountProcessHost ? undefined : createClosureAuthChange({
    ready: () => desktopClosureReady.promise,
    fence: desktopClosureHost,
    source: () => ({ ownerId: signedIn.accountId(), generation: state.humanAuthRevision }),
    leave: (source, next, qualify) => state.sessionLifeBooted
      ? bootedSessionLife().leaveForAuthChange(source, next, qualify) : qualify(),
  }),
  mutate: accountProcessHost ? undefined : createDesktopClosureAuthMutation({
    serverMode: SERVER_MODE,
    ready: () => desktopClosureReady.promise,
    desktopClosureHost,
  }),
})
const stopTerminals = async () => accountProcessHost ? accountProcessHost.stopTerminals() : sessionBridge().stopTerminalsBeforeLeaving()
/** Before an account is left: its Claude terminals stop. When they did not, the window says so and the account is not left. */
async function terminalsStopped(): Promise<boolean> {
  try {
    const running = await stopTerminals()
    if (running === null) return true
    showTerminalStillRunning(state.mainWindow, hostCopy(), running)
  } catch (error) {
    relaunchLogger.error({ error: String(error) }, 'Terminals of the account could not be stopped')
    showTerminalStillRunning(state.mainWindow, hostCopy(), null)
  }
  return false
}
/** An account left either way: its Claude terminals get this long to stop. One that did not is logged, and holds nothing up. */
async function terminalsGivenTimeToStop(): Promise<void> {
  const stopped = stopTerminals().then((running) => running === null ? null : `Claude in ${running} would not stop`, String)
  const left = await Promise.race([stopped, sleep(TERMINALS_LEFT_MS, 'not stopped in time', { ref: false })])
  if (left !== null) relaunchLogger.warn({ reason: left }, 'The account was left with a Claude terminal running')
}
registerAccountSessionIpcHandlers({
  terminalsStopped,
  terminalsGivenTimeToStop,
  mayLeaveAccount: async () => {
    const count = await accountProcessHost!.busySessions().then((sessions) => sessions.length, () => null)
    if (count !== 0 && !await confirmInterrupt(state.mainWindow, interruptCopy(hostCopy(), 'accountSwitch', count))) return false
    return terminalsStopped()
  },
  state,
  accountId: signedIn.accountId,
  humanAuthSessionIpc,
  accountProcesses: accountProcessHost,
  pageSignIns,
  desktopFiles,
  getLocalDeviceSelfSnapshot,
  serverMode: SERVER_MODE,
  handleShellChannel,
})

registerDialogIpcHandlers({ mainWindow: () => state.mainWindow })

// ── Auto-updater ──────────────────────────────────────────────────────────────
// Switches, feed and start-up housekeeping: ./update-host (configureAutoUpdater).
const updaterSetup = configureAutoUpdater({ tier: __GUGU_TIER__ })
const { updaterLogger, purgeUpdaterCacheOnce, reportInstallerFailuresOnce } = updaterSetup

// #6264「别的机器上的编程只给用 SSH 装上的机器」:这台桌面上用 SSH 装上的机器(本机映射,不上云)。
const sshMachineStore = SERVER_MODE ? null : createSshMachineStore(defaultSshMachinesFile(app.getPath('userData')))
// 这台桌面到远程 SSH 机器的设备连接,一台机器一条:窗口(经 ssh-link-ipc)与主进程(agent 的 session_* 跨机器)共用。
installSshMachines({
  serverMode: SERVER_MODE,
  sshMachineStore,
  state,
  rendererAccountKnown: rendererAccountKnown.promise,
  readAuth,
  requireAuth,
  windowDeviceActions,
  crossMachine,
  localAccountSocket: accountProcessHost && ((deviceId) => accountProcessHost.localSocket(deviceId)),
  localAccountOf: accountProcessHost && ((deviceId) => accountProcessHost.localAccount(deviceId)),
})

// The rest of the auto-updater (policy and feed, update state, checks, download, install): ./update-host.
const updateHost = createUpdateHost({
  setup: updaterSetup,
  buildDistribution: __GUGU_BUILD_DISTRIBUTION__,
  isTestMode: IS_TEST_MODE,
  mainWindow: () => state.mainWindow,
  focusMainWindow,
  noteQuitIntent,
  sendUiEvent,
  // The sessions are where their host runs: with accounts in their own processes, this window has none of its own.
  busyAgents: async () => accountProcessHost ? (await accountProcessHost.busySessions()).length
    : loadEmdashBridge()?.sessionpageVersionSwitchActivity().busyAgents ?? null,
})
const { updaterState, updateChecks, squirrelHandoff, updateQuit } = updateHost

app.setAboutPanelOptions({
  applicationName: '咕咕',
  applicationVersion: app.getVersion(),
  copyright: `© ${new Date().getFullYear()} 咕咕`
})

const shutdownLogger = createLogger('shutdown')
const reportShutdownPhase = (event: ShutdownPhaseEvent): void => {
  const error = event.error ? ` error=${JSON.stringify(event.error)}` : ''
  shutdownLogger.info(event, `[shutdown] phase=${event.phase} state=${event.state} elapsedMs=${event.elapsedMs}${error}`)
}

app.on('before-quit', () => shutdownLogger.info({ from: quitCaller(new Error().stack) }, 'quit asked'))
// 正常退出:留一句,下次开机收残据此说「重启打断了这一轮」,❌ 说成没正常退出。
app.on('before-quit', () => noteExitReason(app.getPath('userData'), 'restart'))
app.on('before-quit', createRuntimeBeforeQuitHandler({
  getHost: () => state.deviceRuntimeHost,
  setQuitting: (value) => {
    state.isQuitting = value
    if (value) holdProxyAnswersForQuit()
    if (value) noteQuitIntent()
    if (value) projectionDeviceRuntime.invalidate()
    // @@@5793 停机已经开始,看门狗的使命结束 —— 别在停机中途再捅一次 app.quit()。
    if (value) updateQuit.noteShutdownStarted()
  },
  exit: (code) => {
    // The hard exit below skips will-quit, so the owned-process reap runs here too: whatever the bounded stop left
    // running (a worker past its grace, with the agent CLIs under it) goes now instead of outliving the app.
    killEnginesOnCrash('quit')
    const hardExit = (): never => {
      endHeldThreads()
      return (process as NodeJS.Process & { reallyExit: (exitCode: number) => never }).reallyExit(code)
    }
    squirrelHandoff.exit(updateQuit.forUpdate, hardExit)
  },
  warn: (message) => console.warn(message),
  reportPhase: reportShutdownPhase,
  stopOwnedResources: stopDesktopOwnedResources,
  flushDurableStorage: () => {
    saveMainWindowState()
    return session.defaultSession.flushStorageData()
  },
}))

// 崩溃/信号路径同步回收 Desktop 自己拥有的**每一条**原生腿的进程组。
//
// @@@5163 - 这里原来只收 Codex app-server —— 那是它写下时的实情(那时 codex 是唯一的原生腿)。
// 之后 opencode serve/attach(#4607)与 droid daemon 各自又拉起一个 sidecar,却没被加进来,
// 于是 gugu 被 TERM / 崩溃退出时它们**活下来**:mac1 实测停掉 app 之后 serve pid 84374 仍在,
// 日积月累攒到 45 个常驻 `opencode serve`,每个还占着一个 loopback 端口。
// 各腿自己那条 `process.once('exit')` 挡不住这一格 —— 信号路径不保证走到它。
// ⇒ 这个回收点按「Desktop 拥有的原生腿」逐条收,加一条腿就在这里加一行,
//    ❌ 不要再让某条腿只靠自己的 exit 钩子。
const killEnginesOnCrash = createNativeLegReap({
  logDir,
  serverMode: SERVER_MODE,
  logger: shutdownLogger,
  legs: () => [
    ['codex-app-server', killAllCodexAppServerProcessGroupsSync],
    ['opencode-serve-attach', () => opencodeServeAttachSessionDelivery.disposeSync()],
    ['droid-daemon', () => droidDaemonSessionDelivery.disposeSync()],
    ['extension-programs', () => state.emdashBridge?.emdashAppPrograms().killAllSync()],
    ['programs', killAllProgramsSync],
    ['remote-tunnel', () => {
      state.closeTunnelMachines?.()
      serverTunnelHost.currentEndpoint()?.stop()
    }],
  ],
})
// #156 server 模式下这两个信号就是「停掉服务」(`gugu-server stop`、systemd、守护进程收账号进程):先停设备循环 ——
// 它最后把设备行标成离线,名下别的设备当场看见,❌ 等两分钟租约过期、看起来和崩溃一样 —— 再同步收组退出。
// 有上限(停不下来照样退);再来一个信号 = 不等了。
// 桌面:macOS 上 SIGTERM 由 Chromium 接走,走的是 before-quit 的正常退出(12-20 实测 7 次,这里一次也没被调到);
// 退出途中再来一个 SIGTERM,进程当场结束,设备行就只能等租约过期。
const SERVER_SIGNAL_STOP_TIMEOUT_MS = 5_000
let stopServerActivity = (): void => {}
let startServerActivity = (): void => {}
const signalExit = createSignalExit({
  serverMode: SERVER_MODE,
  exitRestart: EXIT_RESTART,
  exitSignedOut: EXIT_SIGNED_OUT,
  stopActivity: () => stopServerActivity(),
  singleRun: isSingleServerRun,
  sessionFileExists: () => storedPathPresent(join(app.getPath('userData'), SESSION_FILE)),
  supervisedBy: () => process.env.GUGU_SERVER_SUPERVISED,
  markStopped: () => markStopped(process.env.GUGU_SERVER_HOME!),
  noteExitReason: () => noteExitReason(app.getPath('userData'), 'restart'),
  flushStorage: () => state.emdashBridgeModule?.flushViewState(),
  killEngines: (label) => killEnginesOnCrash(label),
  completed: (label, code) => shutdownLogger.info({ label, code }, 'shutdown complete'),
  exit: (code) => process.exit(code),
  host: () => state.deviceRuntimeHost,
  stopHost: (host) => stopRuntimeHostWithTimeout(host, SERVER_SIGNAL_STOP_TIMEOUT_MS),
  warn: (detail, message) => shutdownLogger.warn(detail, message),
})
const exitOnSignal = signalExit.exitOnSignal
signalExit.listen((signal, handler) => { process.on(signal, handler) })
provideAccountStop(signalExit.stop)
const serverVersionSwitchActivity = () => loadEmdashBridge()?.sessionpageVersionSwitchActivity?.()
if (isSingleServerRun()) singleServerUpdater()?.bindRuntime({
  // A5 includes work pending hydration and authorization; do not sample activity.json.
  isBusy: () => serverVersionSwitchActivity()?.busy ?? true,
  versionSwitchActivity: serverVersionSwitchActivity,
  beforeSwitch: () => { stopServerActivity(); return () => startServerActivity() },
  announce: () => state.deviceRuntimeHost?.notifyHostInfoChanged() ?? Promise.resolve(),
  shutdown: () => {
    noteExitReason(app.getPath('userData'), 'update')
    exitOnSignal('SIGTERM', EXIT_RESTART)
  },
})
process.on('SIGCONT', () => {
  // Node timers resume with wall-clock debt after SIGSTOP. Provider turn
  // completion waiters must not consume that debt as a lost turn.
  resumeAllCodexAppServerTurnWaiters()
})
installDesktopProcessFailureHandlers(logDir, killEnginesOnCrash, () => state.emdashBridgeModule?.flushViewState())
// will-quit:before-quit 之后、真退出前的最后兜底(优雅路径已 stopAll → sessions 空 → no-op)。
app.on('will-quit', () => {
  killEnginesOnCrash('will-quit')
})

// #6387 Registers second-instance and open-url, so it stays before app ready (macOS hands a cold-start link to open-url).
const { GUGU_LINK_SCHEME, openedLinks } = installDeepLinkHost({
  state,
  focusMainWindow,
})

// The bundled session-page bridge owns its database, workers, and task runtime lifecycle. Its type is the module itself
// (B2, 10-17): a hand-written shape beside it drifted, and the compiler checks the real exports at every call.
type EmdashBridgeModule = typeof import('./sessionpage/emdash-main-bridge')
// Shapes this file hands the bridge, read off the bridge's own parameters (same reason: no second copy to drift).

const { run: runLocalSessionAction, set: setLocalSessionActionDispatcher } = createLocalSessionActionPort()

// Agent native actions, built on first use and kept: ./cross-machine-host.
function deviceActionCaller(): DeviceActionCaller {
  return sharedDeviceActionCaller({
    crossMachine, desktopAuthProvider, localDeviceId, deviceActionsRuntime,
    state,
  })
}


setScriptDeviceTarget((deviceId) => sshTargetOfDevice(deviceId, { requireAuth, findSshMachine, sshTargetOf, sshMachineStore: () => sshMachineStore, state }))

function linkReaches(deviceId: string): Promise<boolean> {
  // This computer's own account process: reached over the local link, as an SSH machine is over its link.
  if (accountProcessHost?.localSocket(deviceId)) return Promise.resolve(true)
  return linkReachesDevice(deviceId, {
    requireAuth, findSshMachine, sshMachineStore: () => sshMachineStore, state,
  })
}

// The cross-machine requester and sessions, built on first use and kept: ./cross-machine-host.
function crossMachine(): CrossMachineSessions {
  return sharedCrossMachineSessions({
    requireAuth, linkReaches, localDeviceId, cloudComputerClient,
    state,
  })
}

const inheritedOwnerTimeZone = ownerTimeZoneFromEnvironment()
if (inheritedOwnerTimeZone) applyOwnerTimeZoneContext(inheritedOwnerTimeZone)

const resumeAccountMessaging = createAccountResumeHandler({
  kickInbox: kickInboxForAgent,
  readRosterAuth: () => state.authProvider?.getAuth(),
  agentsWithInbox,
  reconnect: resumeElectronSupabaseRealtime,
  reconcile: async () => { await state.reconcileSessionpagePlatformOnResume?.() },
  notifyCommands: () => state.deviceRuntimeHost?.notifyCommandsChanged(),
})

// With accounts in their own processes, the sessions and their activity are there: each is told of a sleep and a wake.
const recordDeviceSleep = accountProcessHost?.deviceSlept ?? createDesktopSleepRecorder(loadEmdashBridge)
const resumeFromNativeSleep = accountProcessHost
  ? (source: string): void => { resumeAccountMessaging(source); accountProcessHost.hostResumed() }
  : resumeAccountMessaging

// @@@fail-loud(owner 拍板 2026-07-24):会话页起不来(桥缺件/资产损坏/boot 失败)= 应用级
// 顶级错误,App 直接拒绝启动并显式报错——❌ 半残运行(聊天活着、会话页永远转)。
// 诊断日志必须先打(冒烟/CI 靠 FAILED 行断言)再退。错误框挂在主窗口上、不堵主线程,被导航打断的不算
// (sessionpage/fatal-boot.ts)。
const fatalBootDeps: FatalBootDeps = { copy: () => hostCopy().fatalBoot, userData: () => app.getPath('userData'), window: () => state.mainWindow, dialog, exit: (code) => app.exit(code), log: createLogger('sessionpage') }
function fatalSessionpageBoot(err: unknown): void {
  showFatalSessionpageBoot(err, fatalBootDeps)
}
ipcMain.handle('app:relaunch', () => { void scheduleDesktopRelaunch(relaunchLogger) })

registerSessionpageShellIpcHandlers({
  handleShellChannel,
  fatalBootDeps,
  authProvider: () => state.authProvider,
  loadEmdashBridge,
  localSessionPeers,
  sendUiEvent,
})

async function ensureSessionpageSessionReady(
  sessionId: string,
  trigger: string,
): Promise<{ status: 'ready' } | { status: 'failed'; error: string }> {
  return state.sessionpagePlatformRecovery?.ensureReady(sessionId, trigger)
    ?? { status: 'ready' }
}

/** Ask the process of the account this window shows, over the link the window has to it. */
function askAccountProcess(request: Parameters<typeof callAccountApp>[2]): Promise<unknown> {
  const home = accountProcessHost?.home()
  if (!home?.deviceId || !accountProcessHost?.localSocket(home.deviceId)) throw new Error('No local App account')
  return callAccountApp(state.sshLinks, home, request)
}
const ownedAgentsChanged = createOwnedAgentsChanged({
  tellAccountProcess: accountProcessHost && (async (removed) =>
    askAccountProcess({ kind: 'ownedAgentsChanged', accountId: accountProcessHost.home()?.accountId ?? '', removed })),
  endRemovedSessions: () => state.deviceRuntimeHost?.notifyAgentRemoval(),
  adoptCloudSessionNames: () => state.adoptCloudSessionNames?.(),
  readAuth,
  refreshNamingFacts: refreshAgentNamingFacts,
})

registerSessionpageAgentIpcHandlers({
  loadEmdashBridge,
  sessionpagePlatformRecovery: () => state.sessionpagePlatformRecovery,
  localDeviceId,
  deviceRuntimeHost: () => state.deviceRuntimeHost,
  readAuth,
  ownedAgentsChanged,
  handleShellChannel,
})
// 主进程 → 界面的事件只经这一个口发,通道名取自 MAIN_UI_EVENTS(preload 按同一份定义转发),❌ 手写通道字符串。
function sendUiEvent<T>(event: EventDefinition<T>, ...payload: T extends void ? [] : [T]): void {
  state.mainWindow?.webContents.send(event.name, ...payload)
}
installSessionTitleNaming(desktopAuthProvider)
installSessionStatusLines(desktopAuthProvider)
const { tellRenamedAgentsSession } = installSessionIdentityEvents({
  emdashBridge: () => state.emdashBridge,
  onSessionpageSessionLive,
})

function loadEmdashBridge(): EmdashBridgeModule | null {
  if (state.emdashBridge) return state.emdashBridge
  return adoptEmdashBridge({
    emdashBridgeModule: () => state.emdashBridgeModule,
    callAccountApp: askAccountProcess,
    setEmdashBridge: (bridge) => {
      state.emdashBridge = bridge
      // Beats before the agents were looked up kept the row's list; write the found one now, not at the next beat.
      void bridge.offeredAgentsInventoried.then(() => state.deviceRuntimeHost?.notifyHostInfoChanged())
    },
    publishSessionHostLocale,
    notificationGate,
    projectionDeviceRuntime,
    crossMachine,
    crossMachineRequester: () => state.crossMachineRequester,
    mainWindow: () => state.mainWindow,
    currentHostLocale,
    readWindowTone,
    hostThemeColors: () => state.hostThemeColors,
    selfGuguNumber,
    hostPresentationListeners,
    fatalSessionpageBoot,
  })
}

function stopDesktopOwnedResources(): Promise<void> {
  // Every stop runs to its end before the quit goes on (the account processes are stopped even when another part
  // fails); then what failed is reported.
  return Promise.allSettled([accountProcessHost?.stopAll(), runDesktopOwnedShutdown({
    projectionDeviceRuntime,
    reportShutdownPhase,
    setLocalSessionActionDispatcher,
    state,
    deviceActionsRuntimeInstance,
    tunnelEndpoint: serverTunnelHost.currentEndpoint,
  })]).then((results) => {
    const failures = results.flatMap((result) => result.status === 'rejected' ? [result.reason] : [])
    if (failures.length > 0) throw failures.length === 1 ? failures[0] : new AggregateError(failures, 'desktop resources did not stop cleanly')
  })
}

const startDesktop = createDesktopReadyStages({
  hasSingleInstanceLock, SERVER_MODE, IS_TEST_MODE, GUGU_LINK_SCHEME, mainEntryPath: __filename,
  sessionsInAccountProcesses: accountProcessHost !== null,
  state,
  mcpHosts: {
    stableMcpPersistence,
    ensureIntegrationMcpHost: () => integrationMcp.ensureHost(),
    getAppGatewayHost,
  },
  recordDeviceSleep, resumeAccountMessaging: resumeFromNativeSleep,
  reconcileSessionpagePlatformOnResume: () => state.reconcileSessionpagePlatformOnResume,
  remoteFileTempRoot, loadEmdashBridge, fatalSessionpageBoot, refreshApplicationMenu, devtoolsLockLogger,
  createWindow, focusMainWindow, applyDevicePreferences, keyboardChanged, loadMainWindowContents,
  startDeviceRuntimeWhenRendererReady, resumeDeclaredUploads, purgeUpdaterCacheOnce, reportInstallerFailuresOnce,
  updateChecks, trayHost,
  reapLog: { log: message => console.log(message), error: message => console.error(message) },
  retiredRunsLog: { log: message => console.log(message), error: (message, error) => console.error(message, error) },
  reportSettingsSweepError: (message, error) => console.error(message, error),
  server: {
    get serverAuth() { return state.serverAuth },
    localDeviceId,
    stopping: signalExit.stopping,
    reap: killEnginesOnCrash,
    bindActivity: ({ stop, start }) => {
      stopServerActivity = stop
      startServerActivity = start
    },
  },
})

const sessionpageReady = createSessionpageReadyStages({
  SERVER_MODE, accountId, readAuth, desktopAuthProvider, getSessionpageAuth, localDeviceId, sshMachineStore,
  rendererAccountKnown: rendererAccountKnown.promise,
  getSessionpageLocalDelivery, onSessionpageSessionLive, crossMachine, localSessionPeers, deviceActionCaller,
  deviceActionsRuntime, setLocalSessionActionDispatcher, ensureSessionpageSessionReady, kickInboxForAgent,
  settleSessionLifeSources, desktopClosureHost, appPresence, notifyPasswordVault, tellRenamedAgentsSession,
  notifyAgentRenamed: value => sendUiEvent(MAIN_UI_EVENTS.ownedAgentRenamed, value),
  revokeAgentCards, getLocalDeviceSelfSnapshot, envelopeSenderIdentities, handleShellChannel,
  integrationMcp, currentAppGatewayHost, appActionsFor, runLocalSessionAction, sessionSocialBridge,
  loadEmdashBridge, autonomyDebugLogger, createDeviceSessionpageBridge, desktopClosureReady, resumeAccountClosureV2,
  watchPlatformCredentialsBoot, refreshPlatformCredentials, watchSessionLifeBoot, liveTmuxSessionIds,
  startSessionpageAgentRehydration, fatalSessionpageBoot,
  reportMissingProject: message => console.error(message),
  bootRosterLog: { log: message => console.log(message), warn: message => console.warn(message) },
  reportBootFailure: error => console.error('[sessionpage] boot failed — session page backend unavailable:', error),
  state,
  continuation: {
    sessionpageAgentRehydration: () => state.sessionpageAgentRehydration,
    remoteShellHandlers, desktopFiles, createPrimaryDeviceRpcHandlers, resumeAccountMessaging, recordDeviceSleep,
    ensureServerTunnelEndpoint, GUGU_LINK_SCHEME, appCallerSessionContext, getAppGatewayHost,
    sessionpageActivityLogger, localDeviceId: () => localDeviceId(), ownedAgentsChanged,
  },
})

app.whenReady().then(() => startDesktop(sessionpageReady)).catch(createStartupFailureHandler({
  contentsRequested,
  logger: () => createLogger('main'),
  reap: killEnginesOnCrash,
  exit: (code) => process.exit(code),
}))

// 窗口全关只发生在退出路径上(关窗被上面的 close 收进托盘),退出由 before-quit 编排;
// 挂着这个空监听是为了压掉 Electron「窗口全关即 app.quit()」的默认行为。
app.on('window-all-closed', () => {})
