import './core/boot-tasks' // load order only: used by ./core/projects/host-project-operations
// @@@sessionpage — the session backend's EMBEDDED-MODULE entry. The session backend is a cohesive
// submodule (owner #43), NOT a set of gugu subsystems: it exposes exactly ONE boot entry here, and gugu
// (the host) invokes it + bridges IPC — the host never reaches into the session backend's DB / pty /
// services individually. `bootEmdashModule` runs the session backend's [SUBSYSTEM] init sequence inside
// the host's already-ready electron-28 main, then registers the complete rpcRouter on the host ipcMain.
//
// Every [APP-BOOTSTRAP] / [SHARED-CONFLICT] step is deliberately NOT imported and NOT called — the host
// owns them:  app-identity/userData repoint · app:// protocol scheme · application menu · main window ·
//   auto-updater · quit handler / single-instance / second-instance / dock · process-error logging ·
//   macOS microphone prompt · PATH hydration (the host's hydrateLoginShellPath() does it once —
//   one implementation, no drift).
//
// This lives on the session backend's side so the MODULE owns its own boot. The thin host-side entry
// apps/desktop/electron/sessionpage/emdash-main-bridge.ts merely re-exports it; the
// gugu-bundle-emdash-taskpage esbuild plugin bundles the pair → dist-electron/taskpage/
// emdash-main-bridge.cjs with electron + native addons (better-sqlite3, node-pty, @parcel/watcher)
// externalized (required at runtime).
import '../../foundation/lib/exit-reason' // load order only: used by ./boot-recovery
import './core/mcp-library/gugu-tools-off' // load order only: used by ./boot-services
import { resumeHostUpdate } from './core/agent-status/resume-host-update'
export { readCurrentActivityInput } from './core/sessions/session-activity-source'
import '@main/core/activity/collector' // load order only: used by ./boot-services
import './core/integrations/integration-connection-service' // load order only: used by ./core/integrations/host-authorization-activity
import './core/extensions/gugu-links' // load order only: used by ./core/extensions/host-window-ports
import './core/sessions/spawn-model-selection' // load order only: used by ./agent-session-start
import './core/automations/actions/deliverToAgent' // load order only: used by ./boot-prepare
import './core/sessions/session-transport-stop' // load order only: used by ./core/sessions/host-session-operations
import './core/extensions/extensions-root' // load order only: used by ./core/extensions/host-extension-apps
import '@shared/extensions/app-identity' // load order only: used by ./core/extensions/host-extension-apps
import './core/extensions/preinstalled-apps' // load order only: used by ./boot-services
import './core/extensions/first-run-apps' // load order only: used by ./boot-prepare
import './core/extensions/first-run-record' // load order only: used by ./boot-prepare
import './core/agents/agent-homes' // load order only: used by ./boot-lifecycle
import './core/extensions/auto-update-apps' // load order only: used by ./boot-services
import './core/extensions/extension-programs' // load order only: used by ./core/extensions/host-extension-apps
import './core/extensions/extension-session-snapshot' // load order only: used by ./core/extensions/host-extension-apps
// 每次检测前重新读用户当前 PATH 的注入口 —— 实现(refreshUserPath)住宿主,理由见
// utils/userEnv.ts 的 setUserPathRefresher 注释:那个模块有模块级状态,跨 bundle
// import 只会拿到复制品。
import '@main/core/secrets/encrypted-app-secrets-store' // load order only: used by ./boot-services
import { interruptTuiTurn } from '@main/core/sessions/interrupt-tui-turn'
import '../../foundation/egress/harness-proxy' // load order only: used by ./boot-lifecycle
export { setUserPathRefresher } from './utils/userEnv'
// #5873 同一个属主的另一半:整份登录 shell 环境的快照。PATH 早就在补,而 key / 代理
// 一直没人送 —— 终端腿靠 `-il` 自己 source 到,TUI 腿(`zsh -c`)与聊天腿(裸 spawn)读不到。
export { setLoginShellEnvProvider } from './utils/userEnv'
// #6264 这条终端会话是不是跑在咕咕平台模型上:平台令牌的持有表住宿主,由宿主注入(同上,❌ 相对 import)。
export { setHostCredentialsProbe } from './core/agent-config/auth-expiry-from-turns'
// 会话页这侧写给人看的字(agent 系统通知、设备答给界面的那一句)的注入口。会话页 ❌ 不 import 宿主的语言 store
// (它有模块级状态,跨界只会拿到复制品) —— 由宿主把当下语言的那一块文案推进来(core/host-copy.ts)。
export { setSessionHostCopy } from './core/host-copy'
export { setSystemNotificationsUsable } from './core/agent-hooks/system-notifications'
export type { SessionHostCopy } from './core/host-copy'
// 宿主的界面语言(App 名字等由会话页这侧拼给人看的字按它挑语言),同上由宿主注入。
export { setSessionHostLocale } from './core/host-locale'
export { startNativeConversationInboxHost } from './core/sessions/native-conversation-inbox'
import 'node:perf_hooks' // load order only: used by ./boot-shutdown
import { app, BrowserWindow, MessageChannelMain, type IpcMain } from 'electron'
import { installDevicePaneRelay } from './host-ws/device-pane-relay'
import { installDeviceSessionHost } from './host-ws/device-session-host'
import {
  composeHostIpc,
  createElectronHostIpc,
} from '@main/lib/host-ipc'
import '@shared/core/sessions/sessions' // load order only: used by ./core/sessions/host-session-operations

import { registerRPCRouter } from '@shared/lib/ipc/rpc'
// The host owns the recovery coordinator, but the session-page RPC router lives in
// this separately bundled module graph. Re-export the setter so the host can
// install the same gate in this bundle instead of mutating a duplicate module.
export { setPlatformRecoveryReadyGate } from './core/sessions/platform-recovery-gate'
export { setSessionAdmissionPreparation } from './core/sessions/session-admission-preparation'
export { connectionLocal } from './core/app/connection-local'
import '@main/app/webview-policy' // load order only: used by ./boot-prepare
import '@main/core/files/preview-protocol' // load order only: used by ./boot-prepare
import '@main/core/extensions/extension-bridge-relay' // load order only: used by ./core/extensions/host-window-ports
import '@main/core/extensions/extension-bridge' // load order only: used by ./core/extensions/host-window-ports
import './core/extensions/extension-program-surface' // load order only: used by ./boot-prepare
import '@main/core/extensions/extension-agent-actions' // load order only: used by ./core/extensions/host-extension-apps
import '@main/core/extensions/extension-agents' // load order only: used by ./core/sessions/host-session-feeds
import '@main/core/extensions/consent-in-session' // load order only: used by ./core/extensions/host-extension-apps
import '@main/core/sessionpage/sessionpage-session-agent' // load order only: used by ./core/extensions/host-extension-apps
import { closeCheckPages } from '@main/core/extensions/extension-check'
import '@main/core/extensions/extension-look-picture' // load order only: used by ./core/extensions/host-extension-apps
import '@main/core/extensions/extension-background' // load order only: used by ./boot-services and ./boot-shutdown
import { rpcRouter } from '@main/rpc' // ← the complete router, every controller
import '@main/db/initialize' // load order only: used by ./boot-database
import { installDatabaseMaintenance } from '@main/core/install-database-maintenance'
import '@main/db/maintenance-activity' // load order only: used by ./boot-services
import '@main/core/search/session-turn-search' // load order only: used by ./boot-shutdown
import '@main/core/session-index/background' // load order only: used by ./boot-optional-work
import '@main/core/session-index/session-index' // load order only: used by ./boot-shutdown
import '@main/core/projects/operations/migrate-project-kind' // load order only: used by ./boot-database
import '@main/core/projects/operations/migrate-canonical-paths' // load order only: used by ./boot-database
import '@main/core/agent-hooks/harness-config-roots' // load order only: used by ./boot-database
import '@main/db/client' // load order only: used by ./core/sessions/host-session-capabilities
import '@main/core/view-state/view-state-service' // load order only: used by ./boot-shutdown
import '@main/db/path' // load order only: used by ./boot-database
import './migrations/task-to-session' // load order only: used by ./boot-database
import './migrations/session-naming' // load order only: used by ./boot-database
import './core/pty/tmux-backend-startup-sweep' // load order only: used by ./boot-database
import '@main/db/schema' // load order only: used by ./core/sessions/host-session-capabilities
import 'drizzle-orm' // load order only: used by ./core/sessions/host-session-capabilities
import '@main/core/agent-status/agent-status-writer' // load order only: used by ./core/sessions/host-session-feeds
import './core/agent-hooks/notification' // load order only: used by ./boot-services
import '@main/core/agent-hooks/presence-interrupt' // load order only: used by ./boot-recovery
import '@main/core/usage/run-interval-recorder' // load order only: used by ./boot-services
import '@main/core/sessions/install-idle-reclaim' // load order only: used by ./boot-services
import '@main/core/data-dir-occupancy' // load order only: used by ./boot-shutdown
import '@main/core/sessions/sendMessage' // load order only: used by ./boot-recovery
import '@main/core/sessions/session-deferred-messages' // load order only: used by ./boot-services
import { hydrateSession } from '@main/core/sessions/hydrateSession'
import '@main/core/sessions/session-journal' // load order only: used by ./boot-recovery
import '@main/core/sessions/live-model-switch' // load order only: used by the host model and reload paths
import '@main/core/session-timeline/live-options' // load order only: used by the host model and reload paths
import '@main/core/search/search-service' // load order only: used by ./boot-services
import '@main/core/search/workspace-file-index-service' // load order only: used by ./boot-services
import '@main/core/browser/browser-partition-cleanup' // load order only: used by ./boot-services
import '@main/core/projects/settings/project-settings-service' // load order only: used by ./boot-services
import '@main/core/projects/operations/getProjects' // load order only: used by ./core/projects/host-project-operations
import '@main/core/projects/project-public-id' // load order only: used by ./core/projects/host-project-operations
import '@main/core/projects/operations/resolve-agent-session-project' // load order only: used by ./agent-session-start
import '@main/core/projects/operations/session-directory-workspace' // load order only: used by ./agent-session-start
import '@main/core/projects/operations/assistant-project-cleanup' // load order only: used by ./boot-database
export { setAssistantProjectCleanupOwner, runPendingAssistantProjectCleanup } from '@main/core/projects/operations/assistant-project-cleanup'
import '@main/core/projects/utils' // load order only: used by ./agent-session-start
import './core/workspaces/workspace-bootstrap-service' // load order only: used by ./boot-prepare
import '@main/core/workspaces/resolve-workspace-kind' // load order only: used by ./agent-session-start
import '@main/core/sessions/archiveSession' // load order only: used by ./core/sessions/host-session-operations
import { getSessions } from '@main/core/sessions/getSessions'
export { acpStartInputFor } from '@main/core/acp/acp-start-input'
export { sessionArchivalState as emdashSessionArchivalState, sessionMessageRefused as emdashSessionMessageRefused } from '@main/core/sessions/session-archival'
import '@main/core/mcp-library/service' // load order only: used by ./core/sessions/host-session-capabilities
import '@main/core/skill-library/service' // load order only: used by ./core/sessions/host-session-capabilities
import '@shared/skill-library' // load order only: used by ./core/sessions/host-session-capabilities
import '@main/core/mcp/services/McpService' // load order only: used by ./core/sessions/host-session-capabilities
import '@main/core/sessions/set-session-mcp-servers' // load order only: used by ./core/sessions/host-session-capabilities
import '@gugu/session-core/agents/plugins' // load order only: used by ./core/sessions/host-session-capabilities
import '@main/core/projects/project-events' // load order only: used by ./core/sessions/host-session-feeds
import '@main/app/session-clear-data-polyfill' // load order only: used by ./boot-prepare
import { sessionService } from '@main/core/sessions/session-service'
import '@main/core/sessions/attach-agent-to-session' // load order only: used by ./agent-session-start
import '@main/core/sessions/agent-session-startup' // load order only: used by ./agent-session-start
import '@main/core/sessions/build-session-row' // load order only: used by ./agent-session-start
import '@gugu/session-core/acp' // load order only: used by ./agent-session-start
import '@shared/core/agents/agent-payload' // load order only: used by ./agent-session-start
import '@main/core/sessions/unattended-session-autonomy' // load order only: used by ./agent-session-start
import '@main/core/agents/plugin-registry' // load order only: used by ./core/agents/host-agent-install
import '@main/core/sessions/child-harness-default' // load order only: used by ./agent-session-start
import '@gugu/session-core/agents/plugins' // load order only: used by ./agent-session-start
import '@gugu/session-plugins/agents' // load order only: used by ./core/sessions/host-session-capabilities
import {
  localSessionIds,
  assertOutboundProjectIds,
  runRemoteSessionAction,
  runSessionAction,
  sessionCallerFacts,
  setRemotePaneOpener,
  setRemoteSessionViewers,
  type SessionAction,
  type SessionCallerContext,
} from '@main/core/sessions/session-orchestration'
import { sharedRemotePaneRoute } from '@main/core/session-timeline/remote-pane'
import '@main/core/session-timeline/controller' // load order only: used by ./boot-prepare
import '@main/core/sessions/first-turn-placement' // load order only: used by ./boot-prepare
import '@main/core/sessions/session-workspace-manager' // load order only: used by ./boot-prepare
import '@main/core/pull-requests/pr-sync-scheduler' // load order only: used by ./boot-shutdown
import '@main/core/pty/local-pty' // load order only: used by ./boot-shutdown
import '@main/core/pty/tmux-session-name' // load order only: used by ./boot-recovery
import '@main/core/execution-context/local-execution-context' // load order only: used by ./boot-recovery
import '@main/core/automations/automations-service' // load order only: used by ./boot-shutdown
import '@main/core/app/service' // load order only: used by ./boot-services
import '@main/core/settings/settings-service' // load order only: used by ./boot-services
import '@main/core/settings/terminal-visibility' // load order only: used by ./boot-services
import '@main/core/sessions/sidebar-pin-upgrade' // load order only: used by ./boot-services
import '@main/core/settings/keyboard-settings' // load order only: used by ./boot-services
import '@main/core/browser/browser-profile-session' // load order only: used by ./boot-services
import '@main/core/prompt-library/service' // load order only: used by ./boot-services
import '@main/core/agent-hooks/agent-hook-service' // load order only: used by ./core/agent-hooks/host-event-forwarders
import {
  getAcpRuntimeClient,
  peekAcpRuntimeClient,
} from '@main/core/acp/controller'
import '@main/core/agent-config/controller' // load order only: used by ./boot-services and ./boot-shutdown
import '@main/core/agent-config/runtime-process/host' // load order only: used by ./boot-prepare
import '@main/core/acp/runtime-process/host' // load order only: used by ./boot-prepare
import '@main/core/acp/agent-status-bridge' // load order only: used by ./boot-shutdown
import '@main/core/session-timeline/service' // load order only: used by ./boot-prepare and ./boot-services
import '@main/core/agents/harness-connections' // load order only: used by ./boot-services
import './core/sessions/subscription-migration' // load order only: used by ./boot-prepare
import '@main/core/session-timeline/write-bridge' // load order only: used by ./boot-services
import { setOtherMachines } from '@main/core/sessions/session-family'
import { loadAcpForkHandshakes } from '@main/core/agents/fork-legs'
import { hasPendingSessionNames, loadSessionNames, setSessionNamer, setSessionNameOwner } from '@main/core/sessions/session-name'
import { adoptLegacySessionNames } from '@main/core/sessions/renameSession'
import { setAgentSessionHost } from '@main/core/sessions/agent-session-controller'
import { answerAppMessage } from '@main/core/extensions/extension-send'
import { answerAppCall } from '@main/core/extensions/app-call-from-machine'
export { spawnAgentForExtension } from '@main/core/extensions/extension-agents'
export { answerAppMessage, answerAppCall, setAgentSessionHost }
import '@main/core/acp/session-summary-reader' // load order only: used by ./core/acp/host-session-reads
import '@main/lib/file-logger' // load order only: used by ./lib/host-log-owner
import '@main/core/sessions/session-message-router' // load order only: used by ./boot-database
import { sessionProcess } from '@main/core/sessions/session-process'
export { sessionProcess }
// #7341 第二步 项目跨设备:`projects.*` 的项目群四件事由宿主接上实现(对照 / 登录态 / 云端都在宿主那边);
// 宿主那份对照的唯一写口每写一次就经这里让渲染层重读。
export {
  notifyProjectGroupBindingChanged,
  setProjectGroupHost,
  type ProjectGroupHost,
  type ProjectGroupSubject,
} from '@main/core/projects/project-group-host'
export {
  localSessionIds,
  setOtherMachines,
  setSessionNamer,
  setSessionNameOwner,
  hasPendingSessionNames,
  adoptLegacySessionNames,
  runRemoteSessionAction,
  runSessionAction,
  assertOutboundProjectIds,
  sessionCallerFacts,
  type SessionAction,
  type SessionCallerContext,
}
import '@main/core/acp/emdash-platform-injector' // load order only: used by ./core/sessions/host-session-feeds
// 模型目录第二遍探测的占位中转凭据 —— 实现住在宿主 bundle(要用 engine-injection-contract 与
// capability-bundle),会话页这边只留注入口。不注册 = 第二遍与第一遍完全一样,目录退回「未登录」。
export {
  setProbePlatformEnvResolver,
  type ProbePlatformEnvResolver,
} from '@main/core/agents/harness-model-catalog'
export { setNativeHistoryProviderResolver } from '@main/core/agents/codex-native-history'
// @@@4972 「咕咕提供的模型」那一组的读取口 —— 会话发现工具(session_list_models)与 composer 下拉
// 必须给出同一份,而算它要账号态与引擎协议映射,两样都住宿主 bundle。不注册 = 那一组缺席,
// session_list_models 只剩 harness 自家模型(与改动前逐字节相同)。
export {
  setPlatformModelCatalogResolver,
  setCustomModelEffortResolver,
  setPlatformModelGate,
  type PlatformCatalogModel,
  type PlatformModelCatalogQuery,
  type PlatformModelCatalogResolver,
  type PlatformModelCatalogSnapshot,
} from '@main/core/agents/platform-model-catalog-hook'
// @@@sessionpage TASKPAGE-FUSION — re-export the MCP-injector setter on the module boundary so the gugu
// host can give session-page codex sessions the gugu MCP send tool + gugu identity at session start.
export { sessionLife }
export { setSessionLifeSourceHost } from '@main/core/sessions/session-life-host'
export { claimedSessionSources } from '@main/core/sessions/session-pending'
export {
  setEmdashMcpInjector,
  setEmdashIdentityProvisioner,
  type EmdashMcpInjector,
  type EmdashSessionStartInfo,
} from '@main/core/acp/emdash-mcp-injector'
// @@@2503 同一个边界上再开一个钩子:让咕咕宿主给走平台额度的 Chat UI 会话按会话签发中转令牌,
// 随 session/new | session/load 的 `_meta` 一起送进适配器。不注册 = ACP 会话行为与从前相同。
export {
  setEmdashPlatformInjector,
  setEmdashPlatformCheckpoint,
  setEmdashPlatformRelease,
  withEmdashPlatformSessionRestart,
  type EmdashPlatformCheckpoint,
  type EmdashPlatformInjection,
  type EmdashPlatformInjector,
  type EmdashPlatformRelease,
} from '@main/core/acp/emdash-platform-injector'
// @@@sessionpage TASKPAGE-FUSION — re-export the PTY-divert hook setters so the gugu host can turn a
// session-page codex PTY conversation into a `codex --remote … resume <tid>` client of a gugu-started
// app-server (native TUI + socket delivery, same session). Default (unset) = PTY spawns unchanged.
export {
  setEmdashPtySessionpageHook,
  setEmdashPtySessionpageTeardown,
  // #4653 —— 对话页首轮的信封解析口(PTY 腿上 emdash-mcp-injector 的孪生)。
  setEmdashPtyChatStartupEnvelope,
  type EmdashPtySessionpageHook,
  type EmdashPtySessionpageTeardown,
  type EmdashPtySessionpageStartInfo,
  type EmdashPtyCommandOverride,
  type EmdashPtyChatStartupEnvelope,
  type EmdashPtyChatStartupRequest,
} from '@main/core/sessions/impl/emdash-pty-sessionpage-hook'
export { getRuntimeUpgradeRequirement } from '@main/core/sessions/spawn-failure'
export {
  setSessionMessageRouter,
  type SessionMessageRouter,
} from '@main/core/sessions/session-message-router'
export {
  listPendingSessionDirectMessages,
  acceptPendingSessionDirectMessage,
  rejectPendingSessionDirectMessage,
  recordFailedSessionDirectMessage,
  // 宿主在「投递属主注册好了」那一刻要用它把排队的首轮送出去 —— 收件箱 pull 看不见 `ordinary` 行。
  drainSessionMessageOutboxById,
} from '@main/core/sessions/sendMessage'
// @@@3816 — the session-page PTY provider lives in this bundle, while the authoritative local-session
// ownership map lives in gugu main. Pass the binding/callback contract across the module boundary; do not
// rely on the two bundles sharing a module-level Map.
export {
  setLocalSessionDeliveryBridge,
  type LocalSessionDeliveryBridge,
} from '@main/core/sessionpage/local-session-delivery'
// @@@sessionpage 导入本机会话 (spec session-page-import) — 本机 transcript 的扫描与解析归 gugu 侧
// （packages/core 那份已经处理过旁支/注入记录等脏数据），宿主 boot 时把它注入进来；
// 没注入时会话页的导入入口不显示，而不是显示了点进去才发现读不到。
export {
  setEmdashLocalSessionSource,
  type LocalSessionSource,
} from '@main/core/session-import/host-source'
// @@@2374 — 扩展的宿主动作(改标题/角标、开浏览器 tab、报错、投进对话)最后一步必须回到宿主
// 那个渲染器。宿主的 renderer 通道住在 main.js 里,会话页这一侧 import 不到它——相对 import
// 只会把那个模块**再打一份**进本 bundle,而那一份的窗口永远是 null。所以走注入。
export { setExtensionHostWindowChannel, type ExtensionHostWindowChannel } from './core/extensions/host-window-ports'
import '@main/core/resource-monitor/resource-sampler' // load order only: used by ./boot-lifecycle
import '@main/core/dependencies/dependency-managers' // load order only: used by ./boot-lifecycle
import '@main/core/dependencies/mise-installer' // load order only: used by ./boot-lifecycle
import '@main/core/agents/ensure-agent-installed' // load order only: used by ./core/agents/host-agent-install
import '@main/core/projects/project-manager' // load order only: used by ./agent-session-start
import '@main/core/runtime/runtime-manager' // load order only: used by ./boot-shutdown
import '@main/app/app-scope' // load order only: used by ./boot-shutdown
import '@main/core/sessions/session-events' // load order only: used by ./core/sessions/host-session-feeds
import '@main/lib/logger' // load order only: used by ./boot-optional-work
import '@main/lib/events' // load order only: used by ./boot-lifecycle
import { sessionLife } from '@main/core/sessions/session-life'
import '@main/core/sessions/session-life-creation' // load order only: used by ./agent-session-start
import '@main/core/sessionpage/sessionpage-session-agent' // load order only: used by ./agent-session-start
import '@main/core/sessions/session-pending' // load order only: used by ./core/sessions/host-session-feeds
import '@main/core/sessions/session-life-host' // load order only: used by ./boot-lifecycle
import '@main/core/sessions/session-pending-history' // load order only: used by ./boot-lifecycle
import '@main/core/acp/session-life-acp' // load order only: used by ./boot-lifecycle
import '@main/core/sessions/session-life-forks' // load order only: used by ./boot-lifecycle
import '@main/core/sessionpage/sessionpage-session-agent' // load order only: used by ./boot-lifecycle
import '@shared/core/sessions/sessionEvents' // load order only: used by ./boot-lifecycle
import './core/pty/gugu-node' // load order only: used by ./boot-prepare
import { createStageLedger } from '@main/lib/stage-ledger'
import { createHostSessionControls } from './core/sessions/host-session-controls'
import '@main/core/projects/operations/openProject' // load order only: used by ./core/projects/host-project-operations
import { withRpcLogging } from '@main/lib/rpc-logging'
import '@gugu/core/agentTypes' // load order only: used by ./core/agents/host-agent-install
import { reloadEmdashSession, type ReloadNativeSession } from './core/sessions/session-reload'
import { recoverInterruptedSessionHostWork } from './boot-recovery'
import { initializeSessionHostDatabase } from './boot-database'
import { prepareSessionHost, type SessionHostBootOptions } from './boot-prepare'
import { connectSessionHostServices, initializeSessionHostSettings, prepareSessionHostApps } from './boot-services'
import { createSessionHostShutdown } from './boot-shutdown'
import { createHostExtensionApps, sweepExtensionSessionLeftovers } from './core/extensions/host-extension-apps'
import {
  installExtensionAgentChangeFeed,
  installPlatformCheckpointFeed,
  installSessionsGoneFeed,
  onAgentStatus,
  onSessionsGone,
  publishSessionLifeView,
} from './core/sessions/host-session-feeds'
export { agentStatusSnapshot, onSessionLifeView, sessionLifeStatusOf } from './core/sessions/host-session-feeds'
export { onAgentStatus, onSessionsGone }
import { initializeSessionHostProxy, installSessionHostLifecycle, startSessionHostReconciliation } from './boot-lifecycle'

// The full router, re-exported so the host's renderer IPC bridge can type the surface.
export const emdashRpcRouter = rpcRouter
export type EmdashRpcRouter = typeof rpcRouter

/**
 * Boots the session backend MODULE inside the host's already-ready main process — its ordered
 * subsystem init — then registers the full RPC router
 * against the host `ipcMain`. The host calls this ONE entry; it must never cherry-pick the steps below.
 */
/** 咕咕 server(server-entry.ts):同一份主进程,没有窗口、没有渲染层。 */
const HEADLESS_SERVER = process.env.GUGU_SERVER_MODE === '1'

export async function bootEmdashModule(ipcMain: IpcMain): Promise<void> {
  // #6264 没有窗口:会话里的 open_in_tab 送到正看着这条会话的桌面,❌ 问一个不存在的渲染层干等超时(remote-pane.ts)。
  if (HEADLESS_SERVER) setRemotePaneOpener(sharedRemotePaneRoute())
  // #1607 桌面:别的电脑正看着这台机器上的任务时,App 的任务页签也推给它们(本机面板照开)。
  else setRemoteSessionViewers(sharedRemotePaneRoute())
  const electronIpc = createElectronHostIpc({ ipcMain, BrowserWindow, MessageChannelMain })
  // @@@task-web-host 方案 A:桌面 app 额外对浏览器开一个 WebSocket 口。owner 09-03 硬约束——这个口等于
  // 「操纵本机 agent 与 shell」,**对安装用户必须不可用**:打包版永远不起;dev 也要显式开关。
  // 网页版(pnpm dev:web)不走这里,它自带无头宿主(session-host-entry.ts),不依赖这个开关。
  const devWs = await maybeStartDevWsHost()
  // #6264 别的桌面经设备连接(SSH / 咕咕云)用这台机器的会话页宿主 —— 与本机窗口同一张路由表(host-ws/device-session-host.ts)。
  const deviceHost = installDeviceSessionHost({ appVersion: () => app.getVersion() })
  // 看着这台机器上会话的那几台电脑(订阅随连接生灭,host-ws/device-pane-relay.ts):每台机器都记 —— 空闲回收据此
  // 不停别的电脑正看着的会话(install-idle-reclaim.ts)。tab 推过去只在 server 上(上面的 opener);桌面开在自己面板。
  installDevicePaneRelay(deviceHost, sharedRemotePaneRoute())
  await bootSessionHostCore({
    hostIpc: composeHostIpc(devWs ? [electronIpc, deviceHost, devWs] : [electronIpc, deviceHost]),
    browserFeatures: true,
  })
}

/** Host service readiness, rather than module initialization, starts the optional index work. */
import { maybeStartDevWsHost } from './boot-optional-work'
export { startSessionpageSearchBackfill } from './boot-optional-work'

export type { SessionHostBootOptions } from './boot-prepare'

/**
 * 宿主无关的 boot 核心:Electron 桌面 app 与无头宿主共用同一序列,只在 browserFeatures 上分叉。
 */
export async function bootSessionHostCore(options: SessionHostBootOptions): Promise<void> {
  const { ipcMain, firstRun, migrateAgentHomes, priorProfile, browserFeatures } = prepareSessionHost(options, HEADLESS_SERVER)

  await initializeSessionHostDatabase()
  installSessionHostLifecycle(publishSessionLifeView, migrateAgentHomes, priorProfile)
  // Task names: a bound task is named by its roster identity (session-name.ts). The roster keys were just
  // renamed above, and every reader of a name below (search backfill first) needs the projection.
  await loadSessionNames()
  await loadAcpForkHandshakes()
  await initializeSessionHostProxy()

  const { updateInterrupted, lastExit, presenceReconciliation } = await recoverInterruptedSessionHostWork()
  prepareSessionHostApps(browserFeatures, firstRun, sweepExtensionSessionLeftovers)
  await initializeSessionHostSettings(setStopActivityCollector)
  connectSessionHostServices({
    browserFeatures, presenceReconciliation, installSessionsGoneFeed, onSessionsGone,
    installPlatformCheckpointFeed, installExtensionAgentChangeFeed, onAgentStatus,
    ensureEmdashSession, cancelEmdashTurn,
  })

  // --- Surface #1: the RPC router registration (index.ts:183). ---
  registerRPCRouter(rpcRouter, app.isPackaged ? ipcMain : withRpcLogging(ipcMain))

  startSessionHostReconciliation()

  await resumeHostUpdate(updateInterrupted, lastExit, app.getVersion())
  // Only arms a timer after boot: no maintenance SQL, connection or worker here.
  setStopDatabaseMaintenance(installDatabaseMaintenance(browserFeatures))
}

const { disposeEmdashModule, setStopActivityCollector, setStopDatabaseMaintenance } = createSessionHostShutdown()
export { disposeEmdashModule }

// @@@sessionpage TASKPAGE-FUSION — module-boundary CONTROL-CHANNEL entries (owner #43: the host reaches
// the session backend ONLY through exported entries, never a deep-import of the ACP runtime internals).
// The gugu host uses these to make one session-page codex session message another: a gugu `agent.deliver`
// for a session-page agent is fulfilled by injecting a new ACP turn into that agent's live session-page
// conversation — NOT by pty writes. FAIL-LOUD: if the conversation is not a live session-page session, `sendPrompt` returns an error and
// we THROW (the failed agent.deliver command records it; its chat or composer says it). A busy-but-live session returning {queued:true}
// is not inbox admission; detached callers surface it as an error instead of marking delivery complete.

/**
 * Inject a user turn into a live session-page ACP conversation over its control channel. Mirrors the
 * `getAcpRuntimeClient().sendPrompt(...)` call sessionCreate.ts uses; throws (fail-loud) when the target is
 * not a live session so the delivery never silently degrades to a pty write or a durable requeue.
 */
const { runEmdashExtensionAction, emdashExtensionCheckAvailable } = createHostExtensionApps(HEADLESS_SERVER)
export { runEmdashExtensionAction, emdashExtensionCheckAvailable }
export { emdashExtensionAgentContributions, emdashExtensionPrograms, emdashAppGiven, emdashLookPicture } from './core/extensions/host-extension-apps'

/**
 * #6387 系统交给咕咕的一条链接(gugu://ext/<扩展>/<tab>/…)。不是扩展链接的原样说「不是」,
 * 宿主据此不理它;失败带原因回去,由宿主按用户语言告诉人 —— 人点了链接正在等。
 */
export { setSessionOpening } from '@main/core/extensions/gugu-links'

export { openEmdashLink } from './core/extensions/host-window-ports'

const { cancelEmdashTurn, ensureEmdashSession, announceEmdashSession } = createHostSessionControls({
  getSessions, getAcpRuntimeClient, peekAcpRuntimeClient, interruptTuiTurn, createStageLedger, sessionService, hydrateSession,
})
export { cancelEmdashTurn, ensureEmdashSession, announceEmdashSession }

// `reloadEmdashSession` and its helpers live in core/sessions/session-reload.ts (imported above).
export { reloadEmdashSession, type ReloadNativeSession }

export { applyEmdashSessionModelSelection } from './core/sessions/host-model-selection'

export {
  startSessionpageAgentSession,
  type SessionpageAgentSessionStartInput,
  type SessionpageAgentSessionProvisioned,
  type SessionpageAgentSessionProvisioner,
} from './agent-session-start'

export { openAllEmdashProjects } from './core/projects/host-project-operations'

export { ensureSessionpageAgentInstalled } from './core/agents/host-agent-install'

export { disposeSessionpageAgentSession } from './core/sessions/host-session-operations'

export { removeSessionSchedules } from './core/automations/host-session-schedules'

export { exportEmdashRawAcpLog } from './core/acp/host-session-reads'

export { emdashProjectName, emdashProjectRoot, emdashProjectOfGroup } from './core/projects/host-project-operations'
export { sessionBirthGroup as emdashBirthGroup } from '@main/core/sessions/session-birth-group';

export {
  emdashSessionProvisionInput,
  emdashLibraryMcpForSession,
  emdashLibrarySkillsForSession,
  emdashRecordLibraryMcp,
  type EmdashSessionProvisionInput,
  type EmdashLibraryMcpForSession,
} from './core/sessions/host-session-capabilities'

export {
  emdashSessionExists, emdashSessionView, emdashStopSession, emdashOpenSessionFile,
} from './core/sessions/host-session-operations'

export { emdashSessionpageInventory, onEmdashSessionpageReapTrigger } from './core/sessions/host-inventory'

// app_check 给这条会话留着接着用的页面(owner 10-13):会话走了(含随项目一起走),页面跟着关。
onSessionsGone((scope) => closeCheckPages(scope))

export { emitSessionpageAgentEventForTest, emitSessionpageAgentEvent } from './core/agent-hooks/host-event-forwarders'

export { emdashSessionSummaries } from './core/acp/host-session-reads'

export { emdashSessionpageSessionFacts, sessionpageSessionDigest } from './core/sessions/session-bridge-facts'

/**
 * 手机看管 agent 的设备 RPC 处理器(`taskpage.*`)。
 *
 * ⚠️ **必须从这里导出、由宿主经桥拿**,❌ 宿主别再直接
 * `import … from './session/main/core/session-timeline/device-rpc'` ——
 * 那条静态 import 会把整条 session-timeline 链一起打进 electron main 的 rollup,
 * 于是同一份模块在**两个 bundle 里各有一份实例**:
 *   · 读侧(时间线)只读磁盘,两份都能跑,看不出问题;
 *   · 写侧要运行时状态(session message router、conversation provider 手里的 pty),
 *     而那些状态只装在桥这一份里 ⇒ 手机发消息恒报
 *     `no session message router is installed`,而桌面自己发一切正常。
 * 这也是本文件顶注说的「宿主只调唯一入口 + 桥接 IPC,从不单独伸手进会话页后端的
 * DB / pty / services」那条规矩 —— 伸手进去的代价就是上面这种「读得到、发不出」。
 */
export { createSessionpageSessionDeviceRpcHandlers } from './core/session-timeline/device-rpc'
export { captureSessionpageProjectionViewer } from './core/extensions/extension-bridge'
/** #6264 经云端中转的附件:这台机器取中转桶的实现(宿主按自己的登录态拼好交回给上面那组处理器)。 */

export { sessionpageBootFailures, sessionpageVersionSwitchActivity } from './core/sessions/host-activity'

export { onSessionpageAuthorizationActivityChange } from './core/integrations/host-authorization-activity'

export { setSessionpageLogFileOwner } from './lib/host-log-owner'

