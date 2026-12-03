import { createSessionReloadHandler } from './sessionpage-reload-host'
import './team-payment-checkout' // load order only: used by ./team-payment-host
import { IdentityMigrationPause } from './account-identity-migration-pause'
import './team-payment-window' // load order only: used by ./team-payment-host
import './sessionpage/host-api/platform-models' // load order only: used by ./sessionpage-platform-recovery-host
import { registerHtmlPreviewAnnotationIpc } from './sessionpage/html-preview-annotation-ipc'
import './attachmentUploadHost' // load order only: used by ./sessionpage/desktop-file-host
import '@gugu/core/shared/egress' // load order only: used by ./sessionpage/desktop-file-host
import './password-vault/beta-runtime-port' // load order only: used by ./password-vault/desktop-host-wiring
import './password-vault/server-delivery' // load order only: used by ./password-vault/desktop-host-wiring
import './password-vault/beta-policy-reader' // load order only: used by ./password-vault/desktop-host-wiring
import { registerDesktopClosureIpc } from './account-closure/ipc'
import './account-closure/v2-auth' // load order only: used by ./account-closure-host
import { registerDesktopClosureAgentResumeIpc, registerDesktopClosureV2Ipc } from './account-closure/v2-ipc'
import { createClosureAuthChange } from './account-closure/auth-change'
import './account-closure/receipts' // load order only: used by ./account-closure-host
import type { createDesktopClosureService } from './account-closure/service'
import './browser-user-agent-bootstrap'
import './page-navigation-bootstrap'
import './tab-history-swipe' // load order only: used by ./main-window
import './server/usage-sync' // load order only: used by ./server/desktop-server-boot
import { createSelfGuguNumber, lookupOwnGuguNumber } from './self-gugu-number'
import { readStateFile, writeStateFile } from './app-state'
import { noteExitReason } from './lib/exit-reason'
import { registerFileViewerMenus } from './file-viewer-context-menu'
import { registerContentContextMenus } from './sessionpage/content-context-menu'
import { registerHostLayer } from './host-layer'
import '@gugu/core/cloud/attachmentsApi' // load order only: used by ./sessionpage/desktop-file-host
import '@gugu/core/local/agent/firstTurnRender' // load order only: used by ./sessionpage-pty-start
import './desktopFileAccess' // load order only: used by ./sessionpage/desktop-file-host
import './sessionpage/host-api/app-host' // load order only: used by ./sessionpage/desktop-file-host
import './sessionpage/host-api/file-streams' // load order only: used by ./sessionpage/desktop-file-host
import './projectFileSsh' // load order only: used by ./sessionpage/desktop-file-host
import '@gugu/core/local/files/nodeImagePreview' // load order only: used by ./sessionpage/desktop-file-host
import './imagePreview' // load order only: used by ./sessionpage/desktop-file-host
import './nativeFileHost' // load order only: used by ./sessionpage/desktop-file-host
import { registerExternalImportIpc } from './external-import/ipc'
import '@gugu/core/local/agent/sessionFileHandoff' // load order only: used by ./session-message-routing
import './projectFilePublication' // load order only: used by ./sessionpage/desktop-file-host
import './resource-monitor-window' // load order only: used by ./main-window
import './sessionpage/host-api/projects' // load order only: used by ./local-session-actions, ./sessionpage-boot-continuation
import {
  killAllMiseProcessesSync,
  writeSharedUserDataPointer,
} from './sessionpage/host-api/resources'
import {
  app,
  session,
  type BrowserWindow,
  ipcMain,
  dialog,
  protocol,
} from 'electron'
import type { RuntimeAuthProvider } from '@gugu/core'
import './device-free-credits' // load order only: used by ./device-free-credits-host
import './device-actions/capability-ask' // load order only: used by ./local-session-actions
import './device-actions/runtime' // load order only: used by ./device-actions-runtime-host
import type { DeviceActionsRuntime } from './device-actions/runtime'
import './device-actions/screen-capture' // load order only: used by ./device-actions-runtime-host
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
import { registerErrorSummaryConsent } from './error-summary-consent-host'
import { classifyFatal, recordFatalSync } from './lib/fatal-triage'
import { existsSync } from 'fs'
import { join } from 'path'
import 'electron-updater' // load order only: used by ./update-host
import './main-window-size' // load order only: used by ./main-window
import './main-window-state' // load order only: used by ./main-window
import './ipc-bridge' // load order only: used by ./sessionpage-ready-stages
import '@shared/extensions/app-places' // load order only: used by ./sessionpage-boot-continuation
import '@shared/extensions/chat-folder-text' // load order only: used by ./sessionpage/desktop-file-host
import './harness-catalog-probe-env' // load order only: used by ./emdash-bridge-loader
import './updaterCache' // load order only: used by ./update-host
import './installer-failure-log' // load order only: used by ./update-host
import './macDmgUpdater' // load order only: used by ./update-host
import './macWebAuthn' // load order only: used by ./mac-webauthn-host
import '../shared/team-account-claims' // load order only: used by ./cloud-computer-client-host
import { installDeepLinkHost } from './deep-link-host'
import { registerAppServicesIpcHandlers, registerAuthLinkIpcHandlers } from './app-services-ipc'
import './remoteFileOpen' // load order only: used by ./desktop-ready-stages
import '../shared/update-state' // load order only: used by ./update-host
import './renderer-protocol' // load order only: used by ./desktop-ready-stages
import './egress/install' // load order only: used by ./desktop-ready-stages
import './shellPath' // load order only: used by ./desktop-ready-stages
import { bindElectronSupabaseAuth, refreshElectronSupabaseAuth, resumeElectronSupabaseRealtime } from './supabase'
import { createAccountResumeHandler, createDesktopSleepRecorder } from './server/account-resume-wiring'
import { applyOwnerTimeZoneContext, ownerTimeZoneFromEnvironment } from './server/owner-timezone'
import './scheduled-tasks-runner' // load order only: used by ./device-runtime-start
import './wechat/handoff' // load order only: used by ./wechat/handoff-host
import './wechat/store' // load order only: used by ./wechat/handoff-host
import './device-command-wake' // load order only: used by ./device-runtime-start
import './owned-agent-changes' // load order only: used by ./sessionpage/desktop-owner-connections
import './sessionpage/cloud-session-names' // load order only: used by ./sessionpage/desktop-identity-boot
import './device-rpc-responder' // load order only: used by ./device-runtime-start
import { registerAgentCreationToolsIpc } from './sessionpage/agent-creation-tools-ipc'
import { createPlatformCredentialRefresh } from './sessionpage/desktop-platform-credentials'
import { installResourceMonitorHost } from './sessionpage/resource-monitor-host'
import '@gugu/session-core/session-record/message-preview' // load order only: used by ./sessionpage/primary-device-rpc-host
import './server/device-link-host' // load order only: used by ./sessionpage-boot-continuation
import './server/server-names' // load order only: used by ./ssh-machines-host
import '@gugu/core/cloud/serverConnectVia' // load order only: used by ./device-heartbeat-host
import '@gugu/core/cloud/remoteTunnel' // load order only: used by ./server/desktop-server-boot
import './server/tunnel-endpoint' // load order only: used by ./server-tunnel-host
import './server/frpc-runner' // load order only: used by ./server-tunnel-host
import { createServerTunnelHost } from './server-tunnel-host'
import './server/tunnel-machines' // load order only: used by ./ssh-machines-host
import type { TunnelMachines } from './server/tunnel-machines'
import '../shared/tunnel-machines' // load order only: used by ./ssh-machines-host
import '@gugu/core/device/machineDisplayName' // load order only: used by ./device-self-host
import {
  stopRuntimeHostWithTimeout,
  runtimeAuthFromSupabaseTokens,
  clearHumanAuthSession,
  writeHumanAuthSession,
  type DeviceRuntimeHost,
  setCoreLoggerFactory
} from '@gugu/core'
import '@gugu/core/cloud/config' // load order only: used by ./server/desktop-server-boot
import { createDeviceSelfHost } from './device-self-host'
import { registerTeamPaymentHost } from './team-payment-host'
import '@gugu/core/cloud/cloudComputer' // load order only: used by ./cloud-computer-client-host, ./wechat/handoff-host
import '@gugu/core/cloud/optionalServices' // load order only: used by ./cloud-computer-client-host, ./device-free-credits-host, ./wechat/handoff-host
import '@gugu/core/cloud/chatChannels' // load order only: used by ./wechat/handoff-host
import '@shared/window-chrome-native' // load order only: used by ./main-window
import { isOwnPage, registerAuxWindowShow } from './aux-window'
import { forwardWindowSeen } from './animation-visibility'
import './phone-device-file' // load order only: used by ./local-session-actions
import '@gugu/session-plugins/agents' // load order only: used by ./session-test-hooks, ./sessionpage-platform-recovery-host
// Session-page delivery is the only local agent runtime bridge. Unmapped agents fail loud.
import './sessionpage/session-injection' // load order only: used by ./sessionpage/desktop-local-delivery-host
import type { SessionpageLocalDeliveryRouter } from './sessionpage/session-injection'
import {
  resolveGuguIds as resolveGuguIdsForInbox,
} from '@gugu/core/local/agent/deviceCommandRuntime'
import { agentsWithInbox } from '@gugu/core/local/agent/agentInboxReader'
import '@shared/core/sessions/session-life' // load order only: used by ./local-session-actions
import '@gugu/core/cloud/threadMessagesRest' // load order only: used by ./sessionpage/inbox-host
// #4280 —— 壳的唯一 producer 住在这里,三条渠道都从它出字节。
import './unified-session-message' // load order only: used by ./session-message-routing
import './sessionpage/agent-card-first-turn' // load order only: used by ./sessionpage-pty-start
import './sessionpage/question-card' // load order only: used by ./sessionpage/question-card-store
import './sessionpage/question-card-sync' // load order only: used by ./sessionpage/question-card-store
import { startDesktopQuestionCardSync } from './question-card-host'
import './sessionpage/emdash-agent-registry' // load order only: used by ./sessionpage/life-source-host
import './sessionpage/session-addressing' // load order only: used by ./sessionpage/desktop-session-identities
import './sessionpage/life-source-host' // load order only: used by ./sessionpage-ready-stages
import { createDesktopSessionLifeHost } from './sessionpage/desktop-session-life-host'
import { createSessionInboxHost } from './sessionpage/inbox-host'
import { droidDaemonSessionDelivery } from './sessionpage/droid-daemon-session-delivery'
import { opencodeServeAttachSessionDelivery } from './sessionpage/opencode-serve-attach-delivery'
import './sessionpage/turn-lifecycle-relay' // load order only: used by ./sessionpage-pty-start
import './sessionpage/sessionpage-session-runtime-registry' // load order only: used by ./sessionpage-pty-start
import { fatalSessionpageBoot as showFatalSessionpageBoot, type FatalBootDeps } from './sessionpage/fatal-boot'
import './sessionpage/agent-status-feed' // load order only: used by ./sessionpage/desktop-delivery-lifecycle
// 该模块的加载副作用把 app-server 认领者注册进投递注册表(spec session-injection「认领者是注册表」)。
import {
  killAllCodexAppServerProcessGroupsSync,
  resumeAllCodexAppServerTurnWaiters,
} from './sessionpage/codex-app-server-delivery'
import './sessionpage/codex-app-server-transport' // load order only: used by ./desktop-startup-maintenance
import './sessionpage/agent-local-footprint' // load order only: used by ./sessionpage/session-agent-roster-host
import './sessionpage/emdash-agent-provisioning' // load order only: used by ./sessionpage-ready-stages
import './sessionpage/agent-rename-notice' // load order only: used by ./sessionpage/session-identity-events
import './sessionpage/sessionpage-delivery-owner-registry' // load order only: used by ./sessionpage/desktop-local-delivery-host
import './sessionpage/codex-pty-provisioning' // load order only: used by ./sessionpage-platform-recovery-host
import './sessionpage/session-tui-host-start' // load order only: used by ./sessionpage-pty-start
import './sessionpage/mcp-ready-gate' // load order only: used by ./sessionpage-ready-stages
import './sessionpage/boot-owner' // load order only: used by ./sessionpage-ready-stages
import './sessionpage/sessionpage-agent-reaper' // load order only: used by ./sessionpage-platform-recovery-host
import './sessionpage/sessionpage-agent-archival' // load order only: used by ./sessionpage-ready-stages
import type { startSessionpageAgentArchivalSync } from './sessionpage/sessionpage-agent-archival'
import './sessionpage/local-session-source' // load order only: used by ./sessionpage-ready-stages
import type { HostLocalSessionSource } from './sessionpage/local-session-source'
import './sessionpage/sessionpage-agent-identity' // load order only: used by ./sessionpage/desktop-session-identities
import '../src/session/shared/lib/ipc/shell-port' // load order only: used by ./sessionpage-ready-stages
import '../src/session/shared/lib/ipc/sessionpage-identity-contract' // load order only: used by ./sessionpage/session-identity-events
import './sessionpage/sessionpage-birth-group-join' // load order only: used by ./sessionpage/session-identity-events
import { installSessionIdentityEvents } from './sessionpage/session-identity-events'
import type { EventDefinition } from '../src/session/shared/lib/ipc/events'
import { MAIN_UI_EVENTS } from '../shared/main-ui-events'
import './sessionpage/sessionpage-identity-host' // load order only: used by ./sessionpage/desktop-identity-boot
import './sessionpage/sessionpage-project-group-binding' // load order only: used by ./sessionpage/desktop-project-host
import './sessionpage/project-agent-notice' // load order only: used by ./local-session-actions
import './sessionpage/sessionpage-project-groups' // load order only: used by ./sessionpage/desktop-project-host
import './sessionpage/sessionpage-agent-mapping' // load order only: used by ./cross-machine-host
import './sessionpage/local-session-delivery' // load order only: used by ./sessionpage/desktop-delivery-lifecycle
import { settleResidualPlatformModelAccess } from './model-access'
import './sessionpage/sessionpage-platform-model' // load order only: used by ./sessionpage-ready-stages
import { liveTmuxSessionIds } from './sessionpage/detached-runtime'
import './sessionpage/tmux-backend' // load order only: used by ./desktop-startup-maintenance
import './sessionpage/sessionpage-platform-hooks' // load order only: used by ./sessionpage-platform-boot
import type { SessionpagePlatformHooks } from './sessionpage/sessionpage-platform-hooks'
import './sessionpage/host-resume-test-signal' // load order only: used by ./desktop-ready-stages
import './sessionpage/sessionpage-platform-recovery' // load order only: used by ./sessionpage-platform-boot
import type { SessionpagePlatformRecoveryCoordinator } from './sessionpage/sessionpage-platform-recovery'
import './sessionpage/sessionpage-platform-catalog' // load order only: used by ./sessionpage-ready-stages
import { SESSIONPAGE_SESSION_RELOAD_CHANNEL } from '../src/session/shared/core/agents/session-reload'
import { installSessionBackendRecovery } from './sessionpage/backend-outage-recovery-host'
import { installSessionTitleNaming } from './sessionpage/session-title-naming'
import { registerClipboardNotificationIpcHandlers, registerDialogIpcHandlers, registerSessionpagePlatformIpcHandlers } from './sessionpage-platform-ipc'
import './sessionpage/sessionpage-platform-search' // load order only: used by ./device-runtime-start
import './sessionpage/claude-session-delivery' // load order only: used by ./desktop-ready-stages
import './sessionpage/desktop-delivery-lifecycle' // load order only: used by ./sessionpage-ready-stages
import './capability-bundle' // load order only: used by ./sessionpage-mcp-injector, ./sessionpage-boot-continuation
import './sessionpage/host-api/app-market' // load order only: used by ./sessionpage-boot-continuation
import './app-gateway' // load order only: used by ./app-gateway-runtime-host
import './app-scope' // load order only: used by ./sessionpage-boot-continuation
import { installSessionIntegrationMcp } from './sessionpage/session-integration-mcp-host'
import './sessionpage/connection-runtime' // load order only: used by ./sessionpage/desktop-owner-connections
import './sessionpage/retired-assistant' // load order only: used by ./sessionpage/desktop-project-host
import { createDeviceSessionpageBridgeFactory } from './device-sessionpage-bridge'
import './stable-mcp-persistence' // load order only: used by ./mcp-startup-host
import {
  type DesktopGuguMcpHost,
} from './acp-engine-utils'
import { createDeviceRuntimeStarter } from './device-runtime-start'
import './sessionpage/sessionpage-session-agent' // load order only: used by ./session-message-routing
// 零依赖常量模块:与会话页模块共用同一个 scheme 字面量,不把它抄成两份(见 @@@2374-ext-scheme)。
import { APP_SCHEME } from '../src/session/shared/extensions/scheme'
// 同上:零依赖常量模块。❌ 别从 files/preview-protocol 里取 —— 那条会把会话页主进程图提上来。
import { previewSchemePrivilege } from '../src/session/shared/preview/preview-url'
import { adoptEmdashBridge } from './emdash-bridge-loader'
import '@gugu/core/shared/ui/guguLink' // load order only: used by ./desktop-startup-environment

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
  // The scheme is CORS-enabled, and each kind of response decides whom it lets read it: a sha address (this machine's
  // bytes) only the renderer's own origin; a previewed page's files, the page itself (preview-protocol.ts).
  previewSchemePrivilege()
])
import './enginePidReap' // load order only: used by ./desktop-startup-maintenance
import { createHumanAuthSessionIpc, createPushedRuntimeAuthProvider, type PushedRuntimeAuth } from './runtime-auth-provider'
import { createAccountAuth } from './foundation/account'
import './server/server-auth' // load order only: used by ./server/desktop-server-boot'
import type { ServerAuthProvider } from './server/server-auth'
import './server/server-locale' // load order only: used by ./desktop-ready-stages
import { SESSION_FILE } from './server/server-layout'
import { EXIT_RESTART, EXIT_SIGNED_OUT, isSingleServerRun } from './server/server-exit'
import { singleServerUpdater } from './server/server-updater'
import { markStopped } from './server/server-keeper'
import './server/ssh-install/ipc' // load order only: used by ./ssh-machines-host
import './server/ssh-uninstall-ipc' // load order only: used by ./ssh-machines-host
import './server/ssh-link-ipc' // load order only: used by ./ssh-machines-host
import type { registerSshLinkIpc } from './server/ssh-link-ipc'
import './device-rpc-requester' // load order only: used by ./cross-machine-host
import { createDeviceRpcRequester } from '@gugu/core/cloud/deviceRpcRequester'
import './cross-machine-sessions' // load order only: used by ./cross-machine-host
import type { CrossMachineSessions } from './cross-machine-sessions'
import { linkReachesDevice, sharedCrossMachineSessions, sharedDeviceActionCaller } from './cross-machine-host'
import './activity-summary-query' // load order only: used by ./local-session-actions
import {
  createSshMachineStore,
  defaultSshMachinesFile,
  findSshMachine,
} from './server/ssh-machines'
import { createDeviceHeartbeatHost } from './device-heartbeat-host'
import '@gugu/core/cloud/deviceProjectsPublisher' // load order only: used by ./sessionpage-boot-continuation
import type { DeviceProjectsPublisher } from '@gugu/core/cloud/deviceProjectsPublisher'
import { createRuntimeBeforeQuitHandler, type ShutdownPhaseEvent } from './runtime-quit'
import { holdSessionStartsForDesktopQuit, runDesktopOwnedShutdown } from './desktop-owned-shutdown'
import './projection-device-runtime' // load order only: used by ./desktop-projection-host
import './projection-device-transport' // load order only: used by ./desktop-projection-host
import './update-quit' // load order only: used by ./update-host
import './update-flow' // load order only: used by ./update-host
import './update-check' // load order only: used by ./update-host
import { createSignalExit } from './signal-exit'
import { createFatalExit, createNativeLegReap, createStartupFailureHandler } from './process-exit'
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
import { createDesktopTrayHost } from './desktop-tray-host'
import '../shared/host-localization' // load order only: used by ./main-window-presentation
import { registerDeviceFreeCreditsHost } from './device-free-credits-host'
import { registerWebImageHost } from './web-image-host'
import { createCloudComputerClientHost } from './cloud-computer-client-host'
import { createWechatHandoffHost } from './wechat/handoff-host'

// ── Dual-instance support ────────────────────────────────────────────────────

import { runLegacyDesktopMigrations } from './desktop-startup-maintenance'
import './working-directory' // load order only: used by ./desktop-startup-environment
import { registerWindowChromeIpcHandlers } from './window-chrome-ipc'
import './sessionpage/session-surface' // load order only: used by ./app-gateway-runtime-host
import { installDesktopFileHost } from './sessionpage/desktop-file-host'
import { createPrimaryDeviceRpcHost } from './sessionpage/primary-device-rpc-host'
import { registerSessionpageAgentIpcHandlers, registerSessionpageShellIpcHandlers } from './sessionpage-shell-ipc'
import { configureAutoUpdater, createUpdateHost } from './update-host'
import { installSshMachines } from './ssh-machines-host'
import { createLocalSessionActionPort } from './local-session-actions'
import './sessionpage-pty-start' // load order only: used by ./sessionpage-ready-stages
import './sessionpage-mcp-injector' // load order only: used by ./sessionpage-ready-stages
import './sessionpage/boot-roster' // load order only: used by ./sessionpage-ready-stages
import './sessionpage-boot-continuation' // load order only: used by ./sessionpage-ready-stages
import './session-test-hooks' // load order only: used by ./sessionpage-ready-stages
import './session-message-routing' // load order only: used by ./sessionpage-ready-stages
import { buildDeviceActionsRuntime } from './device-actions-runtime-host'
import { getDesktopClosureHost, createDesktopClosureV2Host, createAccountClosureV2Recovery, createDesktopClosureAuthMutation } from './account-closure-host'
import { createDesktopNotificationGate, createNativeAppNotifications, showAppNotification as showAppNotificationWith, type AppNotification, type ShowAppNotificationResult } from './app-notification-host'
import './sessionpage-platform-recovery-host' // load order only: used by ./sessionpage-ready-stages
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
import { scheduleDesktopRelaunch } from './desktop-relaunch'
import { createAgentModelSelectionHost } from './sessionpage/agent-model-selection-host'
import { createDesktopReadyStages } from './desktop-ready-stages'
import { createSessionpageReadyStages } from './sessionpage-ready-stages'

const IS_TEST_MODE = process.env.GUGU_TEST_MODE === '1'
// 咕咕 server(product spec):同一份主进程,没有窗口。由 server-entry.ts 置位。
// 没有窗口 ⇒ 不建窗口、不建托盘、不弹界面更新;登录态由主进程自己持有(server/server-auth.ts)。
const SERVER_MODE = process.env.GUGU_SERVER_MODE === '1'

const userDataDir = configureDesktopUserData(SERVER_MODE, writeSharedUserDataPointer)
// @@@logging (#2382) - 日志要尽早起来,但必须在 userData 定好之后(日志文件就落在 userData/logs 里)。
// installConsoleBridge:存量 console.* 立刻进文件(逐个改成结构化调用是增量的事)。
// 未捕获异常/未处理拒绝在这之前是彻底静默的 —— 打包后连崩在哪都不知道。
const logDir = join(app.getPath('userData'), 'logs')
initLogging({
  dir: logDir,
  // 生产/开发由 app.isPackaged 判(打包后 NODE_ENV 是 undefined,靠它会把生产当成 dev)
  level: app.isPackaged ? 'info' : 'debug',
  stdout: !app.isPackaged || process.env.GUGU_LOG_STDOUT === '1',
})
installConsoleBridge()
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
// ❌ 这里**不再**注册 uncaughtException / unhandledRejection:main.ts:1115/1120 早就有一对(@@@2125① 崩溃时
// 收引擎进程组),再注册一次 = 每次崩溃两行、两个 scope、两套措辞 —— 正是本 PR 要消灭的噪音。结构化日志接进
// 那对既有处理器里(见下方 @@@2125①)。
// pid 已在每行的 base 里,❌ 别再显式带一次(实测落盘那行出现两个 "pid" 键 —— 合法但脏,jq 只取后一个)
createLogger('process').info({ logFile: currentLogFile() }, '日志已就绪')
autonomyDebugLogger.info({ enabled: process.env.GUGU_DEBUG_AUTONOMY === '1' }, 'boot')
const processGoneLogger = createLogger('process-gone')
// GPU / 网络 / 工具进程异常退出:Chromium 自己会重启它们,但不记下来就没有证据 ——
// 2026-10-14 小鸟变成「坏画布」白块时,无从判断 GPU 那一侧当时出过什么事。正常收掉的、退出途中被收掉的不记。
app.on('child-process-gone', (_event, details) => {
  if (details.reason === 'clean-exit' || isQuitting) return
  processGoneLogger.warn(
    { type: details.type, reason: details.reason, exitCode: details.exitCode, name: details.name, serviceName: details.serviceName },
    '子进程异常退出',
  )
})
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
}, (host) => isOwnPage(host.getURL(), mainWindow?.webContents.getURL() ?? ''))
// @@@gugu-tier - inlined at build time by vite (define in vite.config.mts), default 'production'.
declare const __GUGU_TIER__: string
declare const __GUGU_BUILD_DISTRIBUTION__: string

configureDesktopRuntimeEnvironment(userDataDir, __GUGU_TIER__, __GUGU_BUILD_DISTRIBUTION__, message => console.log(message))
// ────────────────────────────────────────────────────────────────────────────

const hasSingleInstanceLock = app.requestSingleInstanceLock()
if (!hasSingleInstanceLock) {
  if (SERVER_MODE) {
    process.stderr.write(`[server] 这个数据目录上已经有一个咕咕 server 在跑(${app.getPath('userData')})\n`)
  }
  app.quit()
}
if (hasSingleInstanceLock) {
  runLegacyDesktopMigrations()
}

let mainWindow: BrowserWindow | null = null
const focusMainWindow = createMainWindowFocus({ get window() { return mainWindow } })
const trayHost = createDesktopTrayHost({
  mainWindow: () => mainWindow,
  focusMainWindow,
  setDockBadge: (count) => app.setBadgeCount(count),
  setTaskbarBadge: (window, icon, label) => window.setOverlayIcon(icon, label),
})
let deviceRuntimeHost: DeviceRuntimeHost | null = null
/** The connection runtime's start of hearing this account's connection changes; set once the session host booted. */
let watchOwnerConnections: (() => void) | null = null
// #113 这台机器的项目记到账号上(会话页后端 boot 之后才有)。
let deviceProjectsPublisher: DeviceProjectsPublisher | null = null
// @@@local-device-truth (#777) - retained so localDeviceId can resolve this machine's device id
// instead of returning null → misrouting. Same provider the host ticks with.
let authProvider: RuntimeAuthProvider | null = null
const createDeviceSessionpageBridge = createDeviceSessionpageBridgeFactory(() => ({
  getSessionpageLocalDelivery, stopSessionpageAgent, retireSessionpageAgent, ensureSessionpageSessionReady,
  applyAgentModelSelectionOnDevice, desktopAuthProvider, loadEmdashBridge,
  authProvider: () => authProvider,
  localDeviceId: () => localDeviceId(),
}))
const { kickInboxForAgent, settleSessionLifeSources, onSessionpageSessionLive } = createSessionInboxHost({
  getAuth: () => authProvider?.getAuth(),
  loadEmdashBridge,
  getSessionpageLocalDelivery,
  createDeviceSessionpageBridge,
})
const mainAccount = createAccountAuth({
  provider: () => authProvider,
  adopt: (created) => { authProvider = created },
  createProvider: () => createPushedRuntimeAuthProvider(() => pushedHumanAuth),
  pushedAuth: () => pushedHumanAuth,
  ...(SERVER_MODE ? { serverAccountId: () => serverAuth?.signedInUserId() ?? null } : {}),
})
const {
  accountId, auth: readAuth, provider: desktopAuthProvider, requireAuth, sessionpageAuth: getSessionpageAuth,
} = mainAccount
// server 模式下没有渲染进程可问:登录态由主进程持有,四处 `authProvider ??= …` 因此直接拿到它。
let serverAuth: ServerAuthProvider | null = null
const projectionDeviceRuntime = createDesktopProjectionHost({
  readAuth,
  getDeviceRuntimeHost: () => deviceRuntimeHost,
  loadEmdashBridge,
})
if (SERVER_MODE) {
  serverAuth = createDesktopServerAuth(() => projectionDeviceRuntime.invalidate())
  authProvider = serverAuth
}
// F33 渲染进程推来的会话(见下面 human-auth-session:write / clear)。桌面模式的 getAuth 平时就用它。
let pushedHumanAuth: PushedRuntimeAuth = undefined
const rendererAccountKnown = Promise.withResolvers<void>()
let humanAuthRevision = 0

const cloudComputerClient = createCloudComputerClientHost(readAuth)
const handOffWechatIfAny = createWechatHandoffHost({ serverMode: SERVER_MODE, readAuth })
bindElectronSupabaseAuth(async (forceRefresh) =>
  (await readAuth({ forceRefresh }))?.accessToken ?? null)
const questionCardSync = startDesktopQuestionCardSync(readAuth)
void app.whenReady().then(() => questionCardSync.wake())
app.once('will-quit', questionCardSync.stop)
let primaryGuguMcpHost: DesktopGuguMcpHost | null = null

const stableMcpPersistence = createSessionMcpPersistence({
  sessionpageAgentRehydration: () => sessionpageAgentRehydration,
  isQuitting: () => isQuitting,
  loadEmdashBridge,
})
const integrationMcp = installSessionIntegrationMcp({
  getAuthProvider: () => authProvider,
  persistence: () => stableMcpPersistence('integration-mcp'),
  logger: integrationMcpLogger,
})
const {
  currentHost: currentAppGatewayHost, getAppGatewayHost, appCallerSessionContext, appActionsFor,
} = createAppGatewayRuntimeHost({
  stableMcpPersistence,
  loadEmdashBridge,
  emdashBridge: () => emdashBridge,
})
let sessionpageArchival: ReturnType<typeof startSessionpageAgentArchivalSync> | undefined
const localDeliveryHost = createDesktopLocalDeliveryHost({
  sessionpageAgentRehydration: () => sessionpageAgentRehydration,
  sessionpageArchival: () => sessionpageArchival,
  isQuitting: () => isQuitting,
  loadEmdashBridge,
  kickInboxForAgent,
})
// 开机重注册那一份 promise。一开始就**挂着**,boot 开始那一刻(见 `bootEmdashModule` 之后)接上真正的那一份:
// 开机期间进来的投递、重启前那些卡的认回都等它,❌ 在它真开始之前就当成「已就绪」放过去。
let startSessionpageAgentRehydration!: (rehydration: Promise<void>) => void
let sessionpageAgentRehydration: Promise<void> = new Promise<void>((resolve, reject) => {
  startSessionpageAgentRehydration = (rehydration) => rehydration.then(resolve, reject)
})
void sessionpageAgentRehydration.catch(() => undefined)
let isQuitting = false
function noteQuitIntent(): void {
  isQuitting = true
  holdSessionStartsForDesktopQuit(() => emdashBridge)
}

function getSessionpageLocalDelivery(): SessionpageLocalDeliveryRouter {
  return localDeliveryHost()
}

const { revokeAgentCards, onLocalAgentRosterRemoved, retireSessionpageAgent, stopSessionpageAgent } = createSessionAgentRosterHost({
  loadEmdashBridge,
  mcpHosts: () => [primaryGuguMcpHost, integrationMcp.currentHost(), currentAppGatewayHost()],
  assistantRetireLogger,
})

const applyAgentModelSelectionOnDevice = createAgentModelSelectionHost({
  currentAuthProvider: () => authProvider,
  getSessionpageLocalDelivery,
  loadEmdashBridge,
})

// ⌘W 交给主窗渲染层的前提是它认领了「关闭」(menu-close-routing.ts);认领随那一页的文档与进程走。
const menuCloseRouting = createMenuCloseRouting()
ipcMain.on(menuCloseHandlerChannel.name, (event, handles: unknown) => menuCloseRouting.claim(event.sender.id, handles === true))

const { refresh: refreshApplicationMenu, keyboardChanged } = createDesktopMenuHost({
  get mainWindow() { return mainWindow },
  focusMainWindow,
  menuCloseRouting,
})

const {
  publishSessionHostLocale, applyHostLocale, applyDevicePreferences, currentHostLocale,
  hostPresentationListeners, tellHostPresentationChanged,
} = createDesktopHostPresentation({
  get emdashBridge() { return emdashBridge },
  get mainWindow() { return mainWindow },
  trayHost,
  refreshApplicationMenu,
})

const selfGuguNumber = createSelfGuguNumber({
  userId: accountId,
  lookup: userId => lookupOwnGuguNumber(userId, readAuth, resolveGuguIdsForInbox),
  changed: tellHostPresentationChanged,
  failed: (error) => createLogger('extensions/self').error({ error: String(error) }, 'Looking up the account\'s own 咕咕号 failed'),
})

// @@@close-to-tray-hint - close hides the window to the tray instead of quitting; without a signal users
// think the app vanished. Notify the FIRST time only, persisting the flag in app-state.json under userData.
function appStatePath(): string {
  return join(app.getPath('userData'), 'app-state.json')
}

// 读写都在 `./app-state`:坏文件按「没写过」读、写是临时文件 + 改名 —— 从前这里是裸 JSON.parse + 裸 writeFileSync,
// 一次中断留下的半截文件会让启动链每次都在 `readWindowTone()` 上抛死。
const readAppState = (): Record<string, unknown> => readStateFile(appStatePath())
const writeAppState = (state: Record<string, unknown>): void => writeStateFile(appStatePath(), state)

let hostThemeColors: Record<string, string> | undefined
const {
  readWindowTone, windowBackground, syncWindowTone, loadMainWindowContents, askAfterRepeatedRendererCrashes, contentsRequested,
} = createMainWindowPresentation({
  get mainWindow() { return mainWindow },
  hostThemeColors: () => hostThemeColors,
  IS_TEST_MODE,
  readAppState,
  writeAppState,
  tellHostPresentationChanged,
})

const { maybeShowCloseToTrayHint, showAuthExpiredNotification, notifyPasswordVault } = createNativeAppNotifications({
  notificationGate,
  isTestMode: IS_TEST_MODE,
  notificationLogger,
  get mainWindow() { return mainWindow },
  readAppState,
  writeAppState,
  reportAuthExpired: message => console.warn(message),
})

// 主窗口渲染进程没了:说出来并重新载入,连着崩就停下来当面问(renderer-crash-recovery.ts)。
const handleMainRendererGone = createMainRendererGoneHandler({
  isQuitting: () => isQuitting,
  now: () => Date.now(),
  reload: () => loadMainWindowContents(),
  ask: askAfterRepeatedRendererCrashes,
  quit: () => app.quit(),
  log: processGoneLogger,
})
const mainRendererResponsiveness = createMainRendererResponsivenessLog({
  now: () => Date.now(),
  rendererPid: () => mainWindow?.webContents.getOSProcessId() ?? -1,
  gpuProcess: () => {
    const gpu = app.getAppMetrics().find((metric) => metric.type === 'GPU')
    return gpu ? { pid: gpu.pid, workingSetKb: gpu.memory.workingSetSize, cpuPercent: gpu.cpu.percentCPUUsage } : null
  },
  log: processGoneLogger,
})

const createWindow = createMainWindowHost(() => ({
  mainWindow: () => mainWindow,
  assignMainWindow: (win) => { mainWindow = win },
  windowBackground,
  IS_TEST_MODE,
  isQuitting: () => isQuitting,
  tray: trayHost.currentTray,
  updateQuit: () => updateQuit,
  updaterLogger: () => updaterLogger,
  maybeShowCloseToTrayHint,
  mainRendererDocument: () => mainRendererDocument,
  setMainRendererDocument: (value) => { mainRendererDocument = value },
  menuCloseRouting,
  handleMainRendererGone,
  mainRendererResponsiveness,
  reconcileSessionpagePlatformOnResume: () => reconcileSessionpagePlatformOnResume,
  loadMainWindowContents,
}))

const serverTunnelHost = createServerTunnelHost({
  SERVER_MODE, localDeviceId: () => localDeviceId(), deviceRuntimeHost: () => deviceRuntimeHost,
})
const { ensureServerTunnelEndpoint, tunnelRpcHandlers } = serverTunnelHost

/**
 * #7199 第二步:这台电脑能被调用的动作(授权、Mac 动作、被调用方的收发)。一个进程一份,第一次用到时装。
 * 授权一变就立刻跑一轮心跳,把新的动作清单登记上去(❌ 等下一个 30 秒)。
 */
let deviceActionsRuntimeInstance: DeviceActionsRuntime | null = null
installResourceMonitorHost(() => deviceActionsRuntimeInstance)

function deviceActionsRuntime(): DeviceActionsRuntime {
  if (deviceActionsRuntimeInstance) return deviceActionsRuntimeInstance
  return buildDeviceActionsRuntime({
    localDeviceId: () => localDeviceId(),
    deviceRuntimeHost: () => deviceRuntimeHost,
    SERVER_MODE,
    setDeviceActionsRuntimeInstance: (runtime) => { deviceActionsRuntimeInstance = runtime },
  })
}

const claimFreeCreditsForOwner = registerDeviceFreeCreditsHost(() => authProvider)
registerWebImageHost()

const startDeviceRuntimeWhenRendererReady = createDeviceRuntimeStarter(() => ({
  SERVER_MODE,
  mainWindow: () => mainWindow,
  desktopAuthProvider,
  primaryGuguMcpHost: () => primaryGuguMcpHost,
  setPrimaryGuguMcpHost: (host) => { primaryGuguMcpHost = host },
  stableMcpPersistence,
  integrationMcpServersFor: integrationMcp.serversFor,
  integrationMcpLogger,
  loadEmdashBridge,
  deviceRuntimeHost: () => deviceRuntimeHost,
  setDeviceRuntimeHost: (host) => { deviceRuntimeHost = host },
  ensureServerTunnelEndpoint,
  watchOwnerConnections: () => watchOwnerConnections,
  desktopClosureBootReady: () => desktopClosureBootReady,
  desktopClosureHost,
  adoptCloudSessionNames: () => adoptCloudSessionNames,
  createPrimaryDeviceRpcHandlers,
  drainProjectFiles,
  heartbeatRowSources: () => heartbeatRowSources,
  deviceLabelOption,
  localCapabilitiesOnce,
  createDeviceSessionpageBridge,
  onLocalAgentRosterRemoved,
  claimFreeCreditsForOwner,
  emdashBridge: () => emdashBridge,
  showAuthExpiredNotification,
  serverAuth: () => serverAuth,
  serverDeviceRemovedHandler,
}))

const { localCapabilitiesOnce, getLocalDeviceSelfSnapshot } = createDeviceSelfHost({
  runtimeReady: () => !!deviceRuntimeHost,
  localDeviceId: () => localDeviceId(),
})

const { heartbeatRowSources, deviceLabelOption, localDeviceId } = createDeviceHeartbeatHost({
  serverMode: SERVER_MODE,
  getAuth: async () => (authProvider ? authProvider.getAuth() : null),
  loadEmdashBridge,
  deviceActionsRuntime,
  localCapabilitiesOnce,
  warn: (message) => deviceHeartbeatLogger.warn({}, message),
})

// The window chrome's IPC (badge, title bar, app focus and presence, tone, system languages, first frame): window-chrome-ipc.ts.
const { appPresence } = registerWindowChromeIpcHandlers({
  setUnreadChatMessages: trayHost.setUnreadChatMessages,
  applyUnreadBadge: trayHost.applyUnreadBadge,
  mainWindow: () => mainWindow,
  applyHostLocale,
  windowMenuLogger,
  hostThemeColors: () => hostThemeColors,
  setHostThemeColors: (colors) => { hostThemeColors = colors },
  readWindowTone,
  syncWindowTone,
  tellHostPresentationChanged,
  emdashBridgeModule: () => emdashBridgeModule,
})
// @@@logging (#2382) - renderer 的日志回传到主进程,和主进程日志同流、同脱敏、同落盘:
// 渲染侧崩在用户机器上时,`console` 只活在 devtools 里,拿不回来。
const betaTypingDiagnosticsEnabled = typingDiagnosticsEnabled(BETA_TYPING_DIAGNOSTICS_BUILD, process.env.GUGU_TYPING_DIAGNOSTICS)
const typingDiagnostics = createBetaTypingDiagnosticsHandler({
  enabled: betaTypingDiagnosticsEnabled,
  directory: () => join(app.getPath('userData'), 'diagnostics', 'typing'),
  mainWindowId: () => mainWindow && !mainWindow.isDestroyed() ? mainWindow.webContents.id : undefined,
  version: app.getVersion(),
  captureTarget: () => mainWindow && !mainWindow.isDestroyed() ? mainWindow.webContents : null,
})
const forwardRendererLog = createRendererLogForwarder({ getMetrics: () => app.getAppMetrics(), typing: typingDiagnostics })
registerHtmlPreviewAnnotationIpc()
registerAppServicesIpcHandlers({
  mainWindow: () => mainWindow,
  collectFeedbackAttachments,
  forwardRendererLog,
  // Declared further down this file: read when a channel is invoked, never here.
  updateChecks: () => updateChecks,
  updaterState: () => updaterState,
  downloadUpdate,
  installUpdate,
  updaterLogger: () => updaterLogger,
})
const teamPaymentCheckout = registerTeamPaymentHost({
  auth: readAuth,
  getWindow: () => mainWindow,
  title: () => hostCopy().teamPaymentTitle,
})
registerAuthLinkIpcHandlers({ mainWindow: () => mainWindow, linkScheme: () => GUGU_LINK_SCHEME, openedLinks: () => openedLinks })
const {
  remoteFileTempRoot, remoteFileOpenDirectories, desktopFiles, nativeFiles, drainProjectFiles, resumeDeclaredUploads, sessionSocialBridge,
} = installDesktopFileHost({
  readAuth,
  requireAuth,
  links: () => sshLinks,
  linkReaches,
  loadEmdashBridge,
  hasEmdashBridge: () => !!emdashBridge,
  appActionsFor,
})

const createPrimaryDeviceRpcHandlers = createPrimaryDeviceRpcHost({
  loadEmdashBridge, projectionDeviceRuntime, deviceActionsRuntime, tunnelRpcHandlers, desktopFiles,
})

// @@@payment-window (#1907) - 支付在专用 BrowserWindow 原生 POST 落地,主窗不再被支付页顶掉。
// @@@local-runtime-open - Opening a terminal window is strictly local, so it bypasses cloud device commands.
// The renderer's harness selectors consume this exact main-process reachability decision.
registerAgentCreationToolsIpc()
// #6264 别的电脑经设备连接打开这台机器上的会话时,壳那几条(device-session-host.ts 的 REMOTE_SHELL_CHANNELS)
// 问的是这里注册的同一个 handler。Electron 的 ipcMain 不交出已注册的 handler ⇒ 注册时另记一份。
const remoteShellHandlers = new Map<string, Parameters<typeof ipcMain.handle>[1]>()
function handleShellChannel(channel: string, handler: Parameters<typeof ipcMain.handle>[1]): void {
  ipcMain.handle(channel, handler)
  remoteShellHandlers.set(channel, handler)
}

registerSessionpagePlatformIpcHandlers({ handleShellChannel, desktopAuthProvider, readAuth, desktopFiles })

installSessionBackendRecovery(() => sessionLifeBooted ? bootedSessionLife() : null)

handleShellChannel(SESSIONPAGE_SESSION_RELOAD_CHANNEL, createSessionReloadHandler(loadEmdashBridge))

registerClipboardNotificationIpcHandlers({ showAppNotification })
// #5906 —— 登录态的变化是**事件**,设备 runtime 靠它当场重新确立 owner 边界 / 订上命令 wake / 登出时撤订阅。
// 宿主不再有 2 秒一轮的 tick 去「碰巧发现」登录了;不通知的话,要等一个对账周期(30 s)设备才跟上。
let notifyNativePublicationIdentityChanged: (() => void) | null = null
let adoptCloudSessionNames: (() => Promise<void>) | null = null

const externalImport = SERVER_MODE ? null : registerExternalImportIpc({
  ipc: ipcMain,
  getWindow: () => mainWindow,
  getOwner: accountId,
})

function onHumanAuthSessionChanged(): void {
  notifyNativePublicationIdentityChanged?.()
  if (pushedHumanAuth !== undefined) rendererAccountKnown.resolve()
  resumeAccountClosureV2()
  void questionCardSync.wake()
  externalImport?.ownerChanged()
  resumeDeclaredUploads()
  projectionDeviceRuntime.invalidate()
  void emdashBridgeModule?.setSessionNameOwner(accountId())
    .then(() => adoptCloudSessionNames?.())
    .catch(error => createLogger('sessionpage/names').error({ error: String(error) }, 'Task name owner change failed'))
  void nativeFiles.ownerChanged(accountId()).catch(error => createLogger('files').warn({ error: String(error) }, 'File handle cleanup failed'))
  void refreshElectronSupabaseAuth().catch((error: unknown) => {
    createLogger('device-runtime/auth').warn({ error: String(error) }, 'Realtime account auth update failed')
  })
  deviceRuntimeHost?.notifyAuthChanged()
  tunnelMachines?.accountChanged()
  deviceProjectsPublisher?.notify()
  // 登录一到就认本机(认出即通知窗口重读设备表);登出时答 null,下次登录认出来会再通知一次。
  void localDeviceId()
  void handOffWechatIfAny()
  refreshPlatformCredentials()
}
const { refresh: refreshPlatformCredentials, watchBoot: watchPlatformCredentialsBoot } = createPlatformCredentialRefresh()
// F33 渲染进程的协调器每接受一次会话(登录、每次续期)都写这份镜像,登出 / 会话永久丢失时清掉 ——
// 这就是它把令牌推给主进程的那一条路,主进程记下来,平时的 getAuth 就不再问渲染进程。
// 先记再写盘:落盘失败也不该让主进程继续用续期前的那份。
// session-life runs for exactly one account. Its sign-out tears sessions down with the old credentials, so it is
// awaited before they are replaced or cleared (contract v3.1 #10); a renewal of the same account changes nothing.
let sessionLifeBooted = false
let desktopClosureBootReady = false
const desktopClosureReady = Promise.withResolvers<void>()
void desktopClosureReady.promise.catch(() => undefined)
let desktopClosureService: ReturnType<typeof createDesktopClosureService> | undefined
function desktopClosureHost() {
  return getDesktopClosureHost({
    serverMode: SERVER_MODE,
    desktopClosureBootReady: () => desktopClosureBootReady,
    loadEmdashBridge,
    desktopClosureService: () => desktopClosureService,
    setDesktopClosureService: (service) => (desktopClosureService = service),
    pushedHumanAuth: () => pushedHumanAuth,
    setPushedHumanAuth: (auth) => { pushedHumanAuth = auth },
    humanAuthUserId: accountId,
    sessionLifeBooted: () => sessionLifeBooted,
    deviceRuntimeHost: () => deviceRuntimeHost,
    bootedSessionLife,
    humanAuthRevision: () => humanAuthRevision,
    setHumanAuthRevision: (revision) => { humanAuthRevision = revision },
    errorSummaryConsent: () => errorSummaryConsent,
    projectionDeviceRuntime,
    nativeFiles,
    onHumanAuthSessionChanged,
  })
}
if (!SERVER_MODE) registerDesktopClosureIpc(ipcMain, () => mainWindow, desktopClosureHost)
const desktopClosureV2Host = createDesktopClosureV2Host(() => ({
  desktopClosureReady,
  loadEmdashBridge,
  desktopClosureHost,
  pushedHumanAuth: () => pushedHumanAuth,
  localDeviceId,
  sessionLifeBooted: () => sessionLifeBooted,
  bootedSessionLife,
  humanAuthUserId: accountId,
  humanAuthRevision: () => humanAuthRevision,
  setHumanAuthRevision: (revision) => { humanAuthRevision = revision },
  deviceRuntimeHost: () => deviceRuntimeHost,
}))
if (!SERVER_MODE) registerDesktopClosureV2Ipc(ipcMain, () => mainWindow, desktopClosureV2Host)
if (!SERVER_MODE) registerDesktopClosureAgentResumeIpc(ipcMain, () => mainWindow, desktopClosureV2Host)
const resumeAccountClosureV2 = createAccountClosureV2Recovery({
  serverMode: SERVER_MODE,
  bootReady: () => desktopClosureBootReady,
  authStateKnown: () => pushedHumanAuth !== undefined,
  desktopClosureV2Host,
  mainWindow: () => mainWindow,
})
const {
  bootedSessionLife, sessionLifeLeaveIfChanging, sessionLifeEnter, watchSessionLifeBoot,
} = createDesktopSessionLifeHost({
  serverMode: SERVER_MODE, accountId, readAuth, loadEmdashBridge, desktopClosureHost,
  isBooted: () => sessionLifeBooted,
  markBooted: () => { sessionLifeBooted = true },
})
// 「帮助改进咕咕」开关在所有桌面版上都记;发送由已发布桌面构建、接收地址和同一个本机开关共同控制。
const errorSummaryConsent = registerErrorSummaryConsent({
  eligible: !SERVER_MODE,
  owner: () => pushedHumanAuth === undefined ? undefined : accountId(),
})
registerErrorSummaryReporting({
  serverMode: SERVER_MODE,
  tier: __GUGU_TIER__,
  distribution: __GUGU_BUILD_DISTRIBUTION__,
  owner: () => pushedHumanAuth === undefined ? undefined : accountId(),
})
const humanAuthSessionIpc = createHumanAuthSessionIpc({
  toAuth: runtimeAuthFromSupabaseTokens,
  set: (auth) => { pushedHumanAuth = auth; humanAuthRevision += 1; errorSummaryConsent.identityChanged() },
  revoke: () => {
    projectionDeviceRuntime.invalidate()
    teamPaymentCheckout.identityChanged(pushedHumanAuth && typeof pushedHumanAuth === 'object' ? pushedHumanAuth : null)
  },
  persist: (mirror: Parameters<typeof writeHumanAuthSession>[0]) => writeHumanAuthSession(mirror),
  erase: () => clearHumanAuthSession(),
  leaveIfChanging: sessionLifeLeaveIfChanging,
  enter: sessionLifeEnter,
  changed: onHumanAuthSessionChanged,
  prepareChange: SERVER_MODE ? undefined : createClosureAuthChange({
    ready: () => desktopClosureReady.promise,
    fence: desktopClosureHost,
    source: () => ({ ownerId: accountId(), generation: humanAuthRevision }),
    leave: (source, next, qualify) => sessionLifeBooted
      ? bootedSessionLife().leaveForAuthChange(source, next, qualify) : qualify(),
  }),
  mutate: createDesktopClosureAuthMutation({
    serverMode: SERVER_MODE,
    ready: () => desktopClosureReady.promise,
    desktopClosureHost,
  }),
})
let mainRendererDocument = 0
const identityMigrationPause = new IdentityMigrationPause({
  owner: accountId,
  pause: async owner => { if (sessionLifeBooted) await bootedSessionLife().pauseForIdentityMigration(owner) },
  settle: async () => {
    const settled = await settleResidualPlatformModelAccess(desktopAuthProvider(), liveTmuxSessionIds)
    if (settled.failed.length || settled.adopted.length) throw new Error('Account identity migration still has unsettled model sessions')
  },
  resume: async owner => { if (sessionLifeBooted) await bootedSessionLife().resumeAfterIdentityMigration(owner) },
})
registerAccountSessionIpcHandlers({
  mainWindow: () => mainWindow,
  mainRendererDocument: () => mainRendererDocument,
  identityMigrationPause,
  accountId,
  humanAuthSessionIpc,
  desktopFiles,
  deviceRuntimeHost: () => deviceRuntimeHost,
  getLocalDeviceSelfSnapshot,
})

registerDialogIpcHandlers({ mainWindow: () => mainWindow })

// ── Auto-updater ──────────────────────────────────────────────────────────────
// Switches, feed and start-up housekeeping: ./update-host (configureAutoUpdater).
const updaterSetup = configureAutoUpdater({ tier: __GUGU_TIER__ })
const { updaterLogger, purgeUpdaterCacheOnce, reportInstallerFailuresOnce } = updaterSetup

// #6264「别的机器上的编程只给用 SSH 装上的机器」:这台桌面上用 SSH 装上的机器(本机映射,不上云)。
const sshMachineStore = SERVER_MODE ? null : createSshMachineStore(defaultSshMachinesFile(app.getPath('userData')))
// 这台桌面到远程 SSH 机器的设备连接,一台机器一条:窗口(经 ssh-link-ipc)与主进程(agent 的 session_* 跨机器)共用。
let sshLinks: ReturnType<typeof registerSshLinkIpc> | null = null
// 远程隧道:经中转连到「只经咕咕云连着」的机器(server/tunnel-machines.ts),连通了就与远程 SSH 的机器同一套。
let tunnelMachines: TunnelMachines | null = null
// 收掉这台电脑上每条远程隧道(frpc 访问端 + ssh 共享连接)与问 tunnel.open 的频道;同步,停机两条路都调它。
let closeTunnelMachines: (() => void) | null = null
// The shared SSH connections, device links, remote tunnels and the install / uninstall IPC: ./ssh-machines-host.
// It writes the three lets above where this code used to; the rest of main.ts reads them as before.
installSshMachines({
  serverMode: SERVER_MODE,
  sshMachineStore,
  mainWindow: () => mainWindow,
  rendererAccountKnown: rendererAccountKnown.promise,
  readAuth,
  requireAuth,
  deviceActionsRuntime,
  crossMachine,
  crossMachineRequester: () => crossMachineRequester,
  setSshLinks: (links) => { sshLinks = links },
  tunnelMachines: () => tunnelMachines,
  setTunnelMachines: (machines) => { tunnelMachines = machines },
  setCloseTunnelMachines: (close) => { closeTunnelMachines = close },
})

// The rest of the auto-updater (policy and feed, update state, checks, download, install): ./update-host.
const updateHost = createUpdateHost({
  setup: updaterSetup,
  buildDistribution: __GUGU_BUILD_DISTRIBUTION__,
  isTestMode: IS_TEST_MODE,
  mainWindow: () => mainWindow,
  focusMainWindow,
  noteQuitIntent,
  sendUiEvent,
  loadEmdashBridge,
})
const { updaterState, updateChecks, squirrelHandoff, updateQuit } = updateHost
// Handed by value to registerAppServicesIpcHandlers above, before this line runs: they stay hoisted declarations.
function downloadUpdate(): void {
  updateHost.downloadUpdate()
}

function installUpdate(): Promise<void> {
  return updateHost.installUpdate()
}

function showAppNotification(params: unknown): Promise<ShowAppNotificationResult> {
  return showAppNotificationWith(params, {
    notificationGate,
    isTestMode: IS_TEST_MODE,
    clickNotification,
    notificationLogger,
  })
}

function clickNotification(notification: AppNotification): void {
  mainWindow?.show()
  mainWindow?.focus()
  sendUiEvent(MAIN_UI_EVENTS.notificationClicked, { chatId: notification.chatId })
}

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

// 正常退出:留一句,下次开机收残据此说「重启打断了这一轮」,❌ 说成没正常退出。
app.on('before-quit', () => noteExitReason(app.getPath('userData'), 'restart'))
app.on('before-quit', createRuntimeBeforeQuitHandler({
  getHost: () => deviceRuntimeHost,
  setQuitting: (value) => {
    isQuitting = value
    if (value) noteQuitIntent()
    if (value) projectionDeviceRuntime.invalidate()
    // @@@5793 停机已经开始,看门狗的使命结束 —— 别在停机中途再捅一次 app.quit()。
    if (value) updateQuit.noteShutdownStarted()
  },
  exit: (code) => {
    // The hard exit below skips will-quit, so the owned-process reap runs here too: whatever the bounded stop left
    // running (a worker past its grace, with the agent CLIs under it) goes now instead of outliving the app.
    killEnginesOnCrash('quit')
    const hardExit = (): never =>
      (process as NodeJS.Process & { reallyExit: (exitCode: number) => never }).reallyExit(code)
    squirrelHandoff.exit(updateQuit.forUpdate, hardExit)
  },
  warn: (message) => console.warn(message),
  reportPhase: reportShutdownPhase,
  stopOwnedResources: stopDesktopOwnedResources,
  flushDurableStorage: () => session.defaultSession.flushStorageData(),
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
    ['extension-programs', () => emdashBridge?.emdashAppPrograms().killAllSync()],
    ['mise', killAllMiseProcessesSync],
    ['remote-tunnel', () => {
      closeTunnelMachines?.()
      serverTunnelHost.currentEndpoint()?.stop()
    }],
  ],
})
// #156 server 模式下这两个信号就是「停掉服务」(`gugu-server stop`、systemd、守护进程收账号进程):先停设备循环 ——
// 它最后把设备行标成离线,名下别的设备当场看见,❌ 等两分钟租约过期、看起来和崩溃一样 —— 再同步收组退出。
// 有上限(停不下来照样退);再来一个信号 = 不等了。桌面上信号仍是立即终止(正常退出走 before-quit)。
const SERVER_SIGNAL_STOP_TIMEOUT_MS = 5_000
let stopServerActivity = (): void => {}
let startServerActivity = (): void => {}
const signalExit = createSignalExit({
  serverMode: SERVER_MODE,
  exitRestart: EXIT_RESTART,
  exitSignedOut: EXIT_SIGNED_OUT,
  stopActivity: () => stopServerActivity(),
  singleRun: isSingleServerRun,
  sessionFileExists: () => existsSync(join(app.getPath('userData'), SESSION_FILE)),
  supervisedBy: () => process.env.GUGU_SERVER_SUPERVISED,
  markStopped: () => markStopped(process.env.GUGU_SERVER_HOME!),
  noteExitReason: () => noteExitReason(app.getPath('userData'), 'restart'),
  flushStorage: () => emdashBridgeModule?.flushViewState(),
  killEngines: (label) => killEnginesOnCrash(label),
  exit: (code) => process.exit(code),
  host: () => deviceRuntimeHost,
  stopHost: (host) => stopRuntimeHostWithTimeout(host, SERVER_SIGNAL_STOP_TIMEOUT_MS),
  warn: (detail, message) => shutdownLogger.warn(detail, message),
})
const exitOnSignal = signalExit.exitOnSignal
signalExit.listen((signal, handler) => { process.on(signal, handler) })
const serverVersionSwitchActivity = () => loadEmdashBridge()?.sessionpageVersionSwitchActivity?.()
if (isSingleServerRun()) singleServerUpdater()?.bindRuntime({
  // A5 includes work pending hydration and authorization; do not sample activity.json.
  isBusy: () => serverVersionSwitchActivity()?.busy ?? true,
  versionSwitchActivity: serverVersionSwitchActivity,
  beforeSwitch: () => { stopServerActivity(); return () => startServerActivity() },
  announce: () => deviceRuntimeHost?.notifyHostInfoChanged() ?? Promise.resolve(),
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
// @@@logging(#2382)- 就地升级成结构化,❌ 不另起一对处理器(那会让每次崩溃出现两行两套措辞)。
process.on('uncaughtException', createFatalExit({
  classify: classifyFatal,
  record: (entry) => recordFatalSync({ dir: logDir, ...entry }),
  logger: createLogger('process'),
  reap: killEnginesOnCrash,
  flushStorage: () => emdashBridgeModule?.flushViewState(),
  exit: (code) => process.exit(code),
}))
process.on('unhandledRejection', (reason) => {
  // 不退出(未必致命),仅让原本静默的 rejection 可见(fail loud);引擎清扫留给真正的致命/信号路径。
  // 落盘同样走 crash 文件:进程重启后主日志会被下次启动轮转掉,而这些拒绝是排障的第一现场。
  recordFatalSync({ dir: logDir, verdict: classifyFatal(reason), source: 'unhandledRejection', err: reason })
  createLogger('process').error({ reason }, '未处理的 Promise 拒绝')
})
// will-quit:before-quit 之后、真退出前的最后兜底(优雅路径已 stopAll → sessions 空 → no-op)。
app.on('will-quit', () => {
  killEnginesOnCrash('will-quit')
})

// #6387 Registers second-instance and open-url, so it stays before app ready (macOS hands a cold-start link to open-url).
const { GUGU_LINK_SCHEME, openedLinks, flushPendingGuguLinks } = installDeepLinkHost({
  mainWindow: () => mainWindow,
  emdashBridge: () => emdashBridge,
  focusMainWindow,
})

// The bundled session-page bridge owns its database, workers, and task runtime lifecycle. Its type is the module itself
// (B2, 10-17): a hand-written shape beside it drifted, and the compiler checks the real exports at every call.
type EmdashBridgeModule = typeof import('./sessionpage/emdash-main-bridge')
// Shapes this file hands the bridge, read off the bridge's own parameters (same reason: no second copy to drift).
let sessionpageLocalSessionSource: HostLocalSessionSource | null = null

let emdashBridge: EmdashBridgeModule | null = null
let reconcileSessionpagePlatformOnResume: (() => Promise<void>) | null = null
let sessionpagePlatformRecovery: SessionpagePlatformRecoveryCoordinator | null = null
let sessionpagePlatformRecoveryHooks: SessionpagePlatformHooks | null = null
// @@@4865 会话页主进程图是本次 rollup 的一个入口 chunk(dist-electron/emdash-main-bridge.js),不再是
// closeBundle 里另起 esbuild 的外部产物。它在 app.whenReady 里被动态 import 一次、存到这里;
// 之后 loadEmdashBridge 同步取用。类型就是模块本身(typeof import),「桥过期」由编译器在每个调用点判。
let emdashBridgeModule: EmdashBridgeModule | null = null
const { run: runLocalSessionAction, set: setLocalSessionActionDispatcher } = createLocalSessionActionPort()
let crossMachineRequester: ReturnType<typeof createDeviceRpcRequester> | null = null

// Agent native actions, built on first use and kept: ./cross-machine-host.
function deviceActionCaller(): DeviceActionCaller {
  return sharedDeviceActionCaller({
    crossMachine, desktopAuthProvider, localDeviceId, deviceActionsRuntime,
    crossMachineRequester: () => crossMachineRequester,
  })
}


function linkReaches(deviceId: string): Promise<boolean> {
  return linkReachesDevice(deviceId, {
    requireAuth, findSshMachine, sshMachineStore: () => sshMachineStore, tunnelMachines: () => tunnelMachines,
  })
}

// The cross-machine requester and sessions, built on first use and kept: ./cross-machine-host.
function crossMachine(): CrossMachineSessions {
  return sharedCrossMachineSessions({
    requireAuth, linkReaches, localDeviceId, loadEmdashBridge, cloudComputerClient,
    sshLinks: () => sshLinks,
    emdashBridge: () => emdashBridge,
    setCrossMachineRequester: (requester) => { crossMachineRequester = requester },
  })
}

const inheritedOwnerTimeZone = ownerTimeZoneFromEnvironment()
if (inheritedOwnerTimeZone) applyOwnerTimeZoneContext(inheritedOwnerTimeZone)

const resumeAccountMessaging = createAccountResumeHandler({
  kickInbox: kickInboxForAgent,
  readRosterAuth: () => authProvider?.getAuth(),
  agentsWithInbox,
  reconnect: resumeElectronSupabaseRealtime,
  reconcile: async () => { await reconcileSessionpagePlatformOnResume?.() },
  notifyCommands: () => deviceRuntimeHost?.notifyCommandsChanged(),
})

const recordDeviceSleep = createDesktopSleepRecorder(loadEmdashBridge)

// @@@fail-loud(owner 拍板 2026-07-24):会话页起不来(桥缺件/资产损坏/boot 失败)= 应用级
// 顶级错误,App 直接拒绝启动并显式报错——❌ 半残运行(聊天活着、会话页永远转)。
// 诊断日志必须先打(冒烟/CI 靠 FAILED 行断言)再退。错误框挂在主窗口上、不堵主线程,被导航打断的不算
// (sessionpage/fatal-boot.ts)。
const fatalBootDeps: FatalBootDeps = { copy: () => hostCopy().fatalBoot, userData: () => app.getPath('userData'), window: () => mainWindow, dialog, exit: (code) => app.exit(code), log: createLogger('sessionpage') }
function fatalSessionpageBoot(err: unknown): void {
  showFatalSessionpageBoot(err, fatalBootDeps)
}
ipcMain.handle('app:relaunch', () => scheduleDesktopRelaunch(relaunchLogger))

registerSessionpageShellIpcHandlers({
  handleShellChannel,
  fatalBootDeps,
  authProvider: () => authProvider,
  loadEmdashBridge,
  localSessionPeers,
  sendUiEvent,
})

async function ensureSessionpageSessionReady(
  sessionId: string,
  trigger: string,
): Promise<{ status: 'ready' } | { status: 'failed'; error: string }> {
  return sessionpagePlatformRecovery?.ensureReady(sessionId, trigger)
    ?? { status: 'ready' }
}

registerSessionpageAgentIpcHandlers({
  loadEmdashBridge,
  ensureSessionpageSessionReady,
  sessionpagePlatformRecovery: () => sessionpagePlatformRecovery,
  kickInboxForAgent,
  localDeviceId,
  deviceRuntimeHost: () => deviceRuntimeHost,
  readAuth,
})
// 主进程 → 界面的事件只经这一个口发,通道名取自 MAIN_UI_EVENTS(preload 按同一份定义转发),❌ 手写通道字符串。
function sendUiEvent<T>(event: EventDefinition<T>, ...payload: T extends void ? [] : [T]): void {
  mainWindow?.webContents.send(event.name, ...payload)
}
installSessionTitleNaming(desktopAuthProvider)
const { tellRenamedAgentsSession } = installSessionIdentityEvents({
  sendToWindow: (channel, payload) => mainWindow?.webContents.send(channel, payload),
  emdashBridge: () => emdashBridge,
  onSessionpageSessionLive,
})

function loadEmdashBridge(): EmdashBridgeModule | null {
  if (emdashBridge) return emdashBridge
  return adoptEmdashBridge({
    emdashBridgeModule: () => emdashBridgeModule,
    setEmdashBridge: (bridge) => { emdashBridge = bridge },
    publishSessionHostLocale,
    notificationGate,
    projectionDeviceRuntime,
    crossMachine,
    crossMachineRequester: () => crossMachineRequester,
    mainWindow: () => mainWindow,
    currentHostLocale,
    readWindowTone,
    hostThemeColors: () => hostThemeColors,
    selfGuguNumber,
    hostPresentationListeners,
    fatalSessionpageBoot,
  })
}

function stopDesktopOwnedResources(): Promise<void> {
  return runDesktopOwnedShutdown({
    projectionDeviceRuntime,
    reportShutdownPhase,
    remoteFileOpenDirectories,
    setLocalSessionActionDispatcher,
    primaryGuguMcpHost: () => primaryGuguMcpHost,
    setPrimaryGuguMcpHost: (value) => { primaryGuguMcpHost = value },
    deviceActionsRuntimeInstance: () => deviceActionsRuntimeInstance,
    closeTunnelMachines: () => closeTunnelMachines,
    tunnelEndpoint: serverTunnelHost.currentEndpoint,
    sessionpageLocalSessionSource: () => sessionpageLocalSessionSource,
    setSessionpageLocalSessionSource: (value) => { sessionpageLocalSessionSource = value },
    emdashBridge: () => emdashBridge,
  })
}

const desktopReady = createDesktopReadyStages({
  hasSingleInstanceLock, SERVER_MODE, IS_TEST_MODE, GUGU_LINK_SCHEME, mainEntryPath: __filename,
  mcpHosts: {
    get primaryGuguMcpHost() { return primaryGuguMcpHost },
    setPrimaryGuguMcpHost: host => { primaryGuguMcpHost = host },
    stableMcpPersistence,
    ensureIntegrationMcpHost: () => integrationMcp.ensureHost(),
    getAppGatewayHost,
  },
  recordDeviceSleep, resumeAccountMessaging,
  reconcileSessionpagePlatformOnResume: () => reconcileSessionpagePlatformOnResume,
  remoteFileTempRoot, loadEmdashBridge, fatalSessionpageBoot, refreshApplicationMenu, devtoolsLockLogger,
  createWindow, focusMainWindow, applyDevicePreferences, keyboardChanged, loadMainWindowContents,
  startDeviceRuntimeWhenRendererReady, resumeDeclaredUploads, purgeUpdaterCacheOnce, reportInstallerFailuresOnce,
  updateChecks, trayHost,
  reapLog: { log: message => console.log(message), error: message => console.error(message) },
  retiredRunsLog: { log: message => console.log(message), error: (message, error) => console.error(message, error) },
  reportSettingsSweepError: (message, error) => console.error(message, error),
  server: {
    get serverAuth() { return serverAuth },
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
  SERVER_MODE, accountId, readAuth, desktopAuthProvider, getSessionpageAuth, localDeviceId,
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
  state: {
    get authProvider() { return authProvider },
    get serverAuth() { return serverAuth },
    get mainWindow() { return mainWindow },
    get deviceRuntimeHost() { return deviceRuntimeHost },
    get primaryGuguMcpHost() { return primaryGuguMcpHost },
    get crossMachineRequester() { return crossMachineRequester },
    get emdashBridge() { return emdashBridge },
    get isQuitting() { return isQuitting },
    get desktopClosureBootReady() { return desktopClosureBootReady },
    set desktopClosureBootReady(ready) { desktopClosureBootReady = ready },
    get sessionpagePlatformRecovery() { return sessionpagePlatformRecovery },
    set sessionpagePlatformRecovery(recovery) { sessionpagePlatformRecovery = recovery },
    get sessionpagePlatformRecoveryHooks() { return sessionpagePlatformRecoveryHooks },
    set sessionpagePlatformRecoveryHooks(hooks) { sessionpagePlatformRecoveryHooks = hooks },
    set watchOwnerConnections(watch: typeof watchOwnerConnections) { watchOwnerConnections = watch },
    set notifyNativePublicationIdentityChanged(notify: typeof notifyNativePublicationIdentityChanged) { notifyNativePublicationIdentityChanged = notify },
    set adoptCloudSessionNames(adopt: typeof adoptCloudSessionNames) { adoptCloudSessionNames = adopt },
    set reconcileSessionpagePlatformOnResume(reconcile: typeof reconcileSessionpagePlatformOnResume) { reconcileSessionpagePlatformOnResume = reconcile },
    set sessionpageArchival(archival: typeof sessionpageArchival) { sessionpageArchival = archival },
    set sessionpageLocalSessionSource(source: typeof sessionpageLocalSessionSource) { sessionpageLocalSessionSource = source },
    set sessionpageAgentRehydration(rehydration: typeof sessionpageAgentRehydration) { sessionpageAgentRehydration = rehydration },
  },
  continuation: {
    sessionpageAgentRehydration: () => sessionpageAgentRehydration,
    remoteShellHandlers, desktopFiles, createPrimaryDeviceRpcHandlers, resumeAccountMessaging, recordDeviceSleep,
    ensureServerTunnelEndpoint, sshMachineStore, tunnelMachines: () => tunnelMachines, flushPendingGuguLinks,
    GUGU_LINK_SCHEME, appCallerSessionContext, getAppGatewayHost,
    deviceProjectsPublisher: () => deviceProjectsPublisher,
    setDeviceProjectsPublisher: publisher => { deviceProjectsPublisher = publisher },
    sessionpageActivityLogger,
  },
})

app.whenReady().then(async () => {
  if (!desktopReady.installHostServices()) return
  await desktopReady.reapStartupEngines()
  desktopReady.installLocaleAndPasskeys()
  await desktopReady.removeRetiredRuns()
  desktopReady.prepareRenderer()
  try {
    emdashBridgeModule = await desktopReady.loadSessionModule()
  } catch (error) {
    desktopReady.reportSessionModuleFailure(error)
    return
  }
  const emdash = desktopReady.configureSessionEnvironment(emdashBridgeModule)
  let sessionHostBoot: Promise<void> | undefined
  if (emdash) {
    const identity = sessionpageReady.installDeliveryAndIdentity(emdash)
    await sessionpageReady.publishSessionOwner(emdash)
    const actions = sessionpageReady.installSessionActions(emdash, identity)
    const boot = sessionpageReady.bootSessionHost(emdash, actions)
    sessionHostBoot = boot.boot
    await boot.ready
  }
  desktopReady.startHostRuntime(sessionHostBoot)
  if (SERVER_MODE) await desktopReady.launchServer(sessionHostBoot)
  else desktopReady.launchDesktop()
}).catch(createStartupFailureHandler({
  contentsRequested,
  logger: () => createLogger('main'),
  reap: killEnginesOnCrash,
  exit: (code) => process.exit(code),
}))

// 窗口全关只发生在退出路径上(关窗被上面的 close 收进托盘),退出由 before-quit 编排;
// 挂着这个空监听是为了压掉 Electron「窗口全关即 app.quit()」的默认行为。
app.on('window-all-closed', () => {})
