#!/usr/bin/env node
/// <reference types="node" />
import { codexStartupKind, tagCodexStartupFailure } from '../../../../packages/core/src/local/codex-startup-failure.mjs'
import { initializeNativeCodexSession, nativeCodexSessionArgs } from '../../../../packages/core/src/local/codex-native-auth.mjs'
import { isUserFacingModelId } from '../../../../packages/session-core/src/acp/models/model-visibility.ts'
import { CONTEXT_THRESHOLD_ENV, contextWindowOverride } from '../../../../packages/session-core/src/models/context-threshold.ts'
import { codexTerminalUpdate } from './codex-terminals.mjs'
import { codexFastConfigOptions, codexFastTier, codexTierForTurn } from './codex-fast-mode.mjs'

// The ACP host and the native `codex app-server` each connect to this bridge over stdio.
import { randomUUID } from 'node:crypto'
import { plainCodexPath } from '../../../../packages/core/src/local/codex-rollout-path.ts'
import { codexSpawnDiagnostic, codexVersionFromUserAgent } from '../../../../packages/core/src/local/codex-spawn-diagnostic.mjs'
import { appendFileSync } from 'node:fs'
import { homedir } from 'node:os'
import { join } from 'node:path'
import { createJsonlReader, jsonlParseError } from './jsonl-reader.mjs'
import { CODEX_PREPARATION_PREFIX, retryCodexPreparation, codexBackfillWaiting } from '../../../../packages/core/src/local/codex-initialize.mjs'
import { routingFailureKind } from '../../../../packages/core/src/local/codex-reachability.mjs'
import { GUGU_MCP_CONFIG_KEY } from '../mcp/gugu-mcp-name.mjs'
import { mcpConfigKey } from '../../../../packages/session-plugins/src/agents/impl/codex/mcp-config-key.ts'
import { codexSessionContextHooks, sessionContextEnv } from '../../../../packages/session-core/src/agents/plugins/helpers/session-context-hook.ts'
import { joinPromptText, promptInputItems } from './codex-app-server-prompt.mjs'
import { historyUnknownError, replayHistoryWithinBudget, resumeReplayRequest } from './codex-app-server-history.mjs'
import { codexForkHandoffItems } from './codex-fork-handoff.mjs'
import { ROUTE_SWITCH_SUMMARY_NOTICE, routeSwitchHistory } from './codex-route-history.mjs'
import { memoizeSuccess, readCodexBundledCatalog, writeCodexModelCatalog } from './codex-model-catalog.mjs'
// esbuild 把它打进 dist-electron/runtime;单测里 node 直接跑这份源码,所以写 `.ts` 全路径。
import { spawnOwnedChild } from '../../../../packages/session-core/src/exec/owned-child.ts'
import { execInProcessGroup } from '../../../../packages/session-core/src/exec/process-group.ts'
import { codexReasoningText, codexReplyText } from '../../../../packages/core/src/shared/reasoningText.mjs'
import { codexFilePatches } from '../../../../packages/session-core/src/acp/transport/codex-file-patches.ts'
import { codexQuestionItem } from '../../../../packages/session-core/src/acp/transport/codex-question-item.ts'
import { CODEX_IMAGE_TOOL, codexGeneratedImage } from '../../../../packages/session-core/src/acp/transport/codex-generated-image.ts'
import { codexViewedImage } from '../../../../packages/session-core/src/acp/transport/codex-viewed-image.ts'
import { codexMcpCall } from '../../../../packages/session-core/src/acp/transport/codex-mcp-call.ts'
import { isCodexKeyRefusal, withCodexHttpStatus } from '../../../../packages/session-core/src/acp/transport/codex-http-status.ts'
import { createCodexSubagents } from './codex-subagents.mjs'
import { GOAL_TOKENS_FLAG, parseGoalCommand } from '../../../../packages/session-core/src/acp/commands.ts'
import { UNRECORDED_PROMPT } from '../../../../packages/session-core/src/acp/native-prompt-key.ts'
import { CODEX_AI_REVIEW_PROFILE, CODEX_AUTONOMY_BY_MODE, CODEX_PERMISSION_MODES } from '../../../../packages/session-plugins/src/agents/impl/codex/permission-modes.ts'
import { redactAll } from '../../../../packages/session-shared/src/logger/redact.ts'

/** @import {CloseSessionRequest, NewSessionRequest, PromptRequest, SetSessionConfigOptionRequest} from '@agentclientprotocol/sdk/experimental/v2' */
const codexBin = process.env.GUGU_CODEX_BIN?.trim()
if (!codexBin) {
  process.stderr.write('[codex-app-server-acp] GUGU_CODEX_BIN is required\n')
  process.exit(2)
}
/**
 * Both peers carry payloads whose schemas depend on the RPC method.
 * @typedef {string | number | null} RpcId
 * @typedef {{code?: number, message?: string, data?: unknown}} RpcError
 * @typedef {{id?: RpcId, method?: string, params?: unknown, result?: unknown, error?: RpcError | null, jsonrpc?: '2.0'}} RpcFrame
 * @typedef {import('@agentclientprotocol/sdk').RequestPermissionResponse} PermissionReply
 * @typedef {{resolve: (reply: PermissionReply | undefined) => void, reject: (error: Error) => void}} PendingPermission
 * @typedef {{name?: string, url?: string, headers?: readonly {name?: string, value?: string}[]}[] | null | undefined} McpServers
 * @typedef {Record<string, unknown>} NativeThreadConfig
 * @typedef {import('node:stream').Readable} Readable
 * @typedef {import('node:child_process').ChildProcess & {stdout: Readable, stderr: Readable}} NativeChild
 * @typedef {{turnId: string, completion: Promise<void>, resolveCompletion: () => void, compacted: boolean, interruptError?: NativeTurnError, retryTimer?: NodeJS.Timeout, retrying?: {since: number, message: string} | null}} NativeCycle
 */
// On Windows the owned process tree may start at the cmd.exe wrapper.
/** @type {import('../../../../packages/session-core/src/exec/owned-child.ts').OwnedChild<NativeChild> | null} */
let appServer = null
/** @type {NativeChild | null} */ let app = null
/** @type {ReturnType<typeof createJsonlReader> | null} */
let appReader = null
let appNextId = 1
let appReady = false
/** @type {((params: {previousAccountId?: string | null}) => Promise<unknown>) | null} */
let nativeAuthRefresh = null
/** @type {Awaited<ReturnType<typeof initializeNativeCodexSession>>} */
let nativeAuthSession = null
/** @type {NativeThreadRow['id'] | null} */ let sessionId = null
/** @type {NativeThreadConfig | null} */
let appServerThreadConfig = null
/** @type {NativeCycle | null} */ let activeCycle = null
/** The ACP insertion waiting for its native compaction turn. @type {ReturnType<typeof expectPromptInsertion> | null} */
let compactInsertion = null
let established = false
let revertingHistory = false
let historyCanRevert = false
// Profile shown in the UI. Codex owns the effective setting.
/** @type {string | null} */
let selectedPermissionProfile = null
let autoReviewSupported = false
// The model and effort come from the top level of the thread-open reply.
/** @type {string | null} */
let selectedModel = null
/** @type {string | null | undefined} */
let selectedEffort = null
// Accepted preference is sampled only when a new turn starts.
let selectedFastMode = false
/** The tier Codex opened the thread with, from its own config. @type {string | null | undefined} */
let openedServiceTier = null
/** @typedef {NonNullable<ReturnType<typeof visibleCatalogModel>>} CatalogModel */
/** @type {CatalogModel[] | null} */
// Model choices stay fixed for one app-server process. Reuse a successful catalog for later menu reads.
let modelCatalog = null
/** A `-32601` reply permanently disables model/list for this process. */
let modelCatalogUnsupported = false
// Concurrent readers share one model/list request.
/** @type {Promise<CatalogModel[]> | null} */
let modelCatalogInFlight = null

/** Keep ACP and Codex on the same declared context window. Codex 0.153 reported 258400 for an unknown gateway alias. */
function configuredContextWindow(argv = process.argv) {
  for (let index = 0; index < argv.length - 1; index += 1) {
    if (argv[index] !== '-c') continue
    const value = String(argv[index + 1] ?? '').match(/^model_context_window=(\d+)$/)?.[1]
    const parsed = Number(value)
    if (Number.isSafeInteger(parsed) && parsed > 0) return parsed
  }
  return null
}

// The native model catalog is the source for platform aliases and effort levels, so ACP does not maintain another list.
const launchContextWindow = configuredContextWindow()
const contextOverride = contextWindowOverride(process.env, launchContextWindow)
const declaredContextWindow = contextOverride ?? launchContextWindow

// Notify on resume if the route switch dropped a sealed summary.
/** @type {string | null} */
let routeSwitchNoticeFor = null

async function modelCatalogOnce() {
  if (modelCatalog) return modelCatalog
  // The live app-server's catalog already includes the platform models.
  if (modelCatalogUnsupported) return []
  if (!modelCatalogInFlight) {
    modelCatalogInFlight = loadModelCatalog()
      .then((models) => {
        modelCatalog = models
        return modelCatalog
      })
      .catch((error) => {
        // Discovery failure leaves the session usable.
        // Log the provider error on stderr. Otherwise a protocol rename only becomes visible as a missing catalog in screenshots.
        process.stderr.write(`gugu codex-acp: model/list failed: ${error?.message ?? error}\n`)
        // Only a missing method is permanent. Retry after transient failures.
        // A single 45 s transient timeout cached as [] would hide the catalog for the rest of the session. Only -32601 proves the method is absent.
        if (error?.code === -32601) modelCatalogUnsupported = true
        return []
      })
      .finally(() => {
        modelCatalogInFlight = null
      })
  }
  return modelCatalogInFlight
}
let shuttingDown = false
// 每次 session/load 自增。宿主 load 超时后会重发(acpSessionLifecycle 的 LOAD_RETRY_DELAYS_MS),
// 而适配器对 ACP 请求不串行化 ⇒ 老那次的重放必须认出自己已经过期并闭嘴,否则两份历史交错写同一条会话。
let loadGeneration = 0
/** @type {Map<RpcId, {resolve: (value: {turn?: {id?: RpcId}} | null | undefined) => void, reject: (error: Error) => void}>} */
const appPending = new Map()
// #6830 Keep the most recent streamed part per item. Completion supplies the whole reasoning for models that emit no deltas.
/** @type {Map<string, number>} */
const streamedItems = new Map()
/** @type {Map<string | null, Map<string, {depth: number, tail: string}>>} */
const replyTails = new Map()
// A null turnId marks a background task owned by the host.
/** @type {Map<string, {turnId: string | null, processId: string, name: string}>} */
const runningCommands = new Map()

const acpTestAuditPath = process.env.GUGU_SESSION_TEST_HOOKS === '1'
  ? process.env.GUGU_CODEX_ACP_TEST_AUDIT_PATH?.trim()
  : undefined

/** @param {string} method @param {{sessionId?: unknown} | null | undefined} params */
function auditAcpRequest(method, params) {
  if (!acpTestAuditPath) return
  appendFileSync(
    acpTestAuditPath,
    `${JSON.stringify({
      at: Date.now(),
      method,
      sessionId: typeof params?.sessionId === 'string' ? params.sessionId : null,
    })}\n`,
    { mode: 0o600 },
  )
}

/** @param {RpcFrame} message */
function write(message) {
  if (!process.stdout.write(`${JSON.stringify(message)}\n`)) appReader?.pause()
}

process.stdout.on('drain', () => appReader?.resume())

/** @param {RpcId} id @param {unknown} result @param {RpcError | null} [error] */
function respond(id, result, error) {
  write(error ? { jsonrpc: '2.0', id, error } : { jsonrpc: '2.0', id, result })
}

/** @param {string} method @param {unknown} params */
function notify(method, params) {
  write({ jsonrpc: '2.0', method, params })
}

// #3813 The bridge must initiate a host request when Codex asks the person a question. Correlate its reply until the native request can finish.
let acpNextId = 1
/** @type {Map<RpcId, PendingPermission>} */
const acpPending = new Map()

// Permission requests wait until the person responds, the session cancels, or the process exits.
/** @param {'session/request_permission'} method @param {unknown} params @returns {Promise<PermissionReply | undefined>} */
// ❌ No wall-clock answer: approval may legitimately take minutes. Only the person, cancellation or process exit settles the request.
function acpRequest(method, params) {
  const id = acpNextId++
  return new Promise((resolve, reject) => {
    acpPending.set(id, { resolve, reject })
    write({ jsonrpc: '2.0', id, method, params })
  })
}

/** @param {{id: RpcId, result?: PermissionReply, error?: RpcError | null}} message */
function settleAcpResponse(message) {
  const pending = acpPending.get(message.id)
  if (!pending) return false
  acpPending.delete(message.id)
  if (message.error !== undefined) {
    pending.reject(new Error(String(message.error?.message ?? 'ACP request failed')))
  } else pending.resolve(message.result)
  return true
}

/** @param {string} reason */
function cancelAcpPending(reason) {
  for (const pending of acpPending.values()) pending.reject(new Error(reason))
  acpPending.clear()
}

/** @param {RpcFrame} message */
function appWrite(message) {
  if (!app?.stdin.writable) throw new Error('local Codex app-server stdin is not writable')
  app.stdin.write(`${JSON.stringify(message)}\n`)
}

/**
 * The bridge's native RPC projections. Catalog payloads keep format variants for the existing parsers.
 * @typedef {{cursor?: string | null, limit?: number}} NativePage
 * @typedef {{nextCursor?: string | null, next_cursor?: string | null}} NativeCursor
 * @typedef {NativeCursor & Record<string, unknown>} NativeCatalog
 * @typedef {{threadId: string}} NativeThreadKey
 * @typedef {{id: string, cwd?: string, name?: string | null, preview?: string, updatedAt?: number}} NativeThreadRow
 * @typedef {{id: string, status?: string, items?: HistoryItem[]}} NativeTurnRow
 * @typedef {NativeThreadRow & {historyMode?: string, ephemeral?: boolean, path?: string | null, turns?: NativeTurnRow[], activePermissionProfile?: PermissionProfile}} NativeThread
 * Thread-open replies expose model and reasoningEffort at the top level. Settings writes use effort.
 * @typedef {{thread?: NativeThread, activePermissionProfile?: PermissionProfile, model?: string, reasoningEffort?: string | null, serviceTier?: string | null, configOptions?: ConfigOptions}} ThreadOpened
 * @typedef {{cwd?: string | null, config?: NativeThreadConfig, developerInstructions?: string}} ThreadOptions
 * @typedef {NativeThreadKey & ThreadOptions & {excludeTurns?: boolean}} ThreadResume
 * @typedef {{name?: string, enabled?: boolean, shortDescription?: string | null, description?: string}} NativeSkill
 * @typedef {{goal: CodexGoal | null}} GoalReply
 * @typedef {{origin?: 'user', objective?: string, status?: 'active' | 'paused', tokenBudget?: number}} GoalChange
 * @typedef {ReturnType<typeof promptInputItems>} NativeInput
 * @typedef {{
 *   initialize: [{clientInfo: {name: string, title: string, version: string}, capabilities: {experimentalApi: boolean}}, {userAgent?: string}],
 *   'account/read': [{refreshToken?: boolean}, {requiresOpenaiAuth?: boolean, account?: object | null}],
 *   'account/login/start': [{type: 'chatgptAuthTokens', accessToken: string, chatgptAccountId: string, chatgptPlanType?: string}, unknown],
 *   'model/list': [NativePage, NativeCatalog],
 *   'permissionProfile/list': [NativePage & {cwd?: string | null}, NativeCatalog],
 *   'skills/list': [{cwds: string[]}, {data?: {skills?: NativeSkill[]}[]}],
 *   'skills/extraRoots/set': [{extraRoots: readonly string[]}, unknown],
 *   'thread/list': [NativePage, NativeCursor & {data?: NativeThreadRow[]}],
 *   'thread/start': [ThreadOptions & {historyMode?: 'paginated', approvalPolicy?: string, sandbox?: string, approvalsReviewer?: string}, ThreadOpened],
 *   'thread/resume': [ThreadResume, ThreadOpened],
 *   'thread/fork': [ThreadResume & {ephemeral: boolean}, ThreadOpened],
 *   'thread/read': [NativeThreadKey & {includeTurns?: boolean}, ThreadOpened],
 *   'thread/revert': [NativeThreadKey & {beforeTurnId: string}, ThreadOpened],
 *   'thread/inject_items': [NativeThreadKey & {items: readonly object[]}, unknown],
 *   'thread/turns/list': [NativeThreadKey & NativePage & {itemsView: 'full'}, NativeCursor & {data?: NativeTurnRow[]}],
 *   'thread/compact/start': [NativeThreadKey, unknown],
 *   'thread/settings/update': [NativeThreadKey & {model?: string, effort?: string, permissions?: string, approvalPolicy?: string, approvalsReviewer?: string}, unknown],
 *   'thread/backgroundTerminals/terminate': [NativeThreadKey & {processId: string}, {terminated?: boolean}],
 *   'thread/goal/get': [NativeThreadKey, GoalReply],
 *   'thread/goal/set': [NativeThreadKey & GoalChange, GoalReply],
 *   'thread/goal/clear': [NativeThreadKey & Pick<GoalChange, 'origin'>, {cleared: boolean}],
 *   'turn/start': [NativeThreadKey & {input: NativeInput, clientUserMessageId: string, serviceTierForTurn: string}, {turn?: NativeTurnRow}],
 *   'turn/steer': [NativeThreadKey & {input: NativeInput, clientUserMessageId: string, expectedTurnId: string}, unknown],
 *   'mcpServerStatus/list': [NativeThreadKey & {detail: 'toolsAndAuthOnly', limit: number}, {data?: Array<{name?: unknown, runtimeStatus?: unknown, authStatus?: unknown}>, nextCursor?: unknown}],
 *   'turn/interrupt': [NativeThreadKey & {turnId: string}, unknown],
 * }} NativeRpc
 */
/** @template {keyof NativeRpc} Method @overload
 * @param {Method} method @param {NativeRpc[Method][0]} params @param {number | null} [timeoutMs]
 * @returns {Promise<NativeRpc[Method][1]>} */
/** @template {string} Method @overload @param {Method} method @param {string extends Method ? unknown : never} params @param {number | null} [timeoutMs] @returns {Promise<unknown>} */
/** @param {string} method @param {{clientUserMessageId?: string}} params @param {number | null} [timeoutMs] @returns {Promise<unknown>} */
function appRequest(method, params, timeoutMs = 45_000) {
  const id = appNextId++
  return new Promise((resolve, reject) => {
    const timer = timeoutMs === null ? null : setTimeout(() => {
      appPending.delete(id)
      const error = tagCodexStartupFailure(new Error(`local Codex app-server ${method} timed out after ${timeoutMs}ms`), 'timeout')
      reject(error)
    }, timeoutMs)
    timer?.unref?.()
    appPending.set(id, {
      resolve: (value) => {
        clearTimeout(timer)
        // Bind the insertion before another line in this stdout chunk can end its native turn.
        if (method === 'turn/start') {
          const insertion = promptInsertions.get(params.clientUserMessageId)
          if (insertion) insertion.turnId = String(value?.turn?.id ?? '')
        }
        resolve(value)
      },
      reject: (error) => {
        clearTimeout(timer)
        reject(error)
      },
    })
    appWrite({ id, method, params })
  })
}
/** @param {string} method @param {unknown} params */
function appNotify(method, params) {
  appWrite({ method, params })
}

/** @param {Error} error */
function rejectAppPending(error) {
  for (const pending of appPending.values()) pending.reject(error)
  appPending.clear()
}

/** Allows a human to complete an MCP approval without the transport timing out first. */
// Codex's 300 s default is not extended by progress. App permissions can legitimately wait longer.
const GUGU_MCP_TOOL_TIMEOUT_SEC = 900

// Translate ACP HTTP servers into native config, with bearer values kept in the child environment.
/** @param {McpServers} servers */
function mcpServerOptions(servers) {
  /** @type {NativeThreadConfig} */
  const config = {}
  /** @type {Record<string, string>} */
  const env = {}
  const keys = new Set()
  for (const server of servers ?? []) {
    const key = mcpConfigKey(String(server.name ?? ''))
    if (!key || keys.has(key)) throw new Error(`duplicate or empty Codex MCP server key: ${key || '<empty>'}`)
    keys.add(key)
    const url = String(server.url ?? '')
    if (!url) throw new Error(`Codex MCP server ${key} has no url (stdio MCP servers are no longer supported)`)
    config[`mcp_servers.${key}.url`] = url
    // The host approves tool access for these servers.
    config[`mcp_servers.${key}.default_tools_approval_mode`] = 'approve'
    // Progress does not extend the native timeout for a call waiting on permission.
    config[`mcp_servers.${key}.tool_timeout_sec`] = GUGU_MCP_TOOL_TIMEOUT_SEC
    for (const header of server.headers ?? []) {
      const name = String(header.name ?? '')
      if (name.toLowerCase() !== 'authorization') continue
      const envName = `GUGU_MCP_BEARER_${key.toUpperCase()}`
      const value = String(header.value ?? '').replace(/^Bearer\s+/i, '')
      if (env[envName] !== undefined && env[envName] !== value) {
        throw new Error(`conflicting MCP bearer value for ${envName}`)
      }
      env[envName] = value
      config[`mcp_servers.${key}.bearer_token_env_var`] = envName
      // Gugu's own grant also answers the SessionStart hook (`sessionContextHooks`).
      if (key === GUGU_MCP_CONFIG_KEY) Object.assign(env, sessionContextEnv(url, value))
    }
  }
  if (env.GUGU_SESSION_CONTEXT_URL) config.hooks = codexSessionContextHooks()
  return { config, env }
}


/** @param {NativeThreadConfig} config */
function applyMcpConfigFragment(config) {
  // Flatten disabled servers and bearer env names into the same native override map.
  const rawFragment = process.env.GUGU_CODEX_MCP_CONFIG?.trim()
  if (rawFragment) {
    let fragment
    try {
      fragment = JSON.parse(rawFragment)
    } catch (error) {
      throw new Error(`GUGU_CODEX_MCP_CONFIG is not valid JSON: ${error?.message ?? error}`)
    }
    if (!fragment || typeof fragment !== 'object' || Array.isArray(fragment)) {
      throw new Error('GUGU_CODEX_MCP_CONFIG must be an object')
    }
    for (const [key, values] of Object.entries(fragment)) {
      if (!values || typeof values !== 'object' || Array.isArray(values)) {
        throw new Error(`GUGU_CODEX_MCP_CONFIG server '${key}' must be an object`)
      }
      for (const [field, value] of Object.entries(values)) {
        config[`mcp_servers.${key}.${field}`] = value
      }
    }
  }
}

/** @param {NativeThreadConfig} config */
function applyNotifyConfig(config) {
  // @@@5380 The native hook drives stop notifications. Forward it only when the host supplies it.
  // #5301 Originally the notify hook rode argv. #5363 moved configuration to the native map; splitting these inputs again can drop the stop hook and leave a turn active.
  const rawNotify = process.env.GUGU_CODEX_NOTIFY_CONFIG?.trim()
  if (rawNotify) {
    let notify
    try {
      notify = JSON.parse(rawNotify)
    } catch (error) {
      throw new Error(`GUGU_CODEX_NOTIFY_CONFIG is not valid JSON: ${error?.message ?? error}`)
    }
    if (!Array.isArray(notify) || notify.some((item) => typeof item !== 'string')) {
      throw new Error('GUGU_CODEX_NOTIFY_CONFIG must be an array of strings')
    }
    config.notify = notify
  }
}

/** @param {McpServers} servers */
function mcpConfig(servers) {
  const options = mcpServerOptions(servers)
  applyMcpConfigFragment(options.config)
  applyNotifyConfig(options.config)
  return options
}

/** @param {McpServers} servers */
function hasGuguServer(servers) {
  return (servers ?? []).some((server) => mcpConfigKey(String(server?.name ?? '')) === GUGU_MCP_CONFIG_KEY)
}

/** @param {{_meta?: {systemPrompt?: {append?: unknown}}} | null | undefined} params */
function developerInstructionsFrom(params) {
  const append = params?._meta?.systemPrompt?.append
  return typeof append === 'string' && append.trim() ? { developerInstructions: append } : {}
}

/**
 * @@@outer-sandbox - Gugu already runs this whole process in its sandbox, and Codex's own cannot start inside another one
 * (macOS refuses it). Codex's is turned off then, and a mode that asks before leaving it asks before every command that
 * is not known to be safe. The picker keeps showing the mode the person chose.
 */
const OUTER_SANDBOX = process.env.GUGU_CODEX_OUTER_SANDBOX === '1'
const NO_CODEX_SANDBOX = ':danger-full-access'
/** @param {string} policy */
const approvalPolicyHere = (policy) => OUTER_SANDBOX && policy === 'on-request' ? 'untrusted' : policy

/**
 * The host's Codex materializer puts native thread permission fields in this namespaced ACP
 * metadata. Args policy masks those settings in Codex 0.147.
 * @param {{_meta?: {guguCodex?: {permissionProfile?: PermissionProfile, threadStart?: Record<string, unknown>}}} | null | undefined} params
 */
function codexThreadPermissionFrom(params) {
  const raw = params?._meta?.guguCodex
  if (raw === undefined) return null
  if (!raw || typeof raw !== 'object') throw new Error('invalid guguCodex session metadata')
  const profile = permissionProfileId(raw.permissionProfile)
  const threadStart = raw.threadStart
  if (!profile || !threadStart || typeof threadStart !== 'object') {
    throw new Error('guguCodex session metadata is missing permissionProfile or threadStart')
  }
  const approvalPolicy = String(threadStart.approvalPolicy ?? '').trim()
  const sandbox = String(threadStart.sandbox ?? '').trim()
  if (!approvalPolicy || !sandbox) {
    throw new Error('guguCodex session metadata has incomplete thread permission')
  }
  const approvalsReviewer = threadStart.approvalsReviewer === 'auto_review' ? 'auto_review' : 'user'
  if (approvalsReviewer === 'auto_review' && !autoReviewSupported) throw new Error('This Codex app-server does not expose verified Auto-review support')
  const mode = approvalsReviewer === 'auto_review' ? 'auto-review' : profile
  return { profile: OUTER_SANDBOX ? NO_CODEX_SANDBOX : profile, mode,
    threadStart: { approvalPolicy: approvalPolicyHere(approvalPolicy), sandbox: OUTER_SANDBOX ? 'danger-full-access' : sandbox, approvalsReviewer } }
}

/** @typedef {string | Record<string, unknown> | null | undefined} PermissionProfile */
/** @typedef {{id: string, name: string, description?: string}} PermissionMode */
/** @param {PermissionProfile} profile */
function permissionProfileId(profile) {
  if (typeof profile === 'string') return profile
  if (!profile || typeof profile !== 'object') return null
  return String(profile.id ?? profile.profileId ?? profile.permissionProfileId ?? profile.name ?? '').trim() || null
}

/** @param {PermissionProfile} profile @param {string} id */
function permissionProfileName(profile, id) {
  if (profile && typeof profile === 'object') {
    const name = String(profile.displayName ?? profile.title ?? profile.name ?? '').trim()
    if (name) return name
  }
  return id
    .replace(/^:+/, '')
    .replace(/[-_]+/g, ' ')
    .replace(/\b\w/g, (char) => char.toUpperCase())
    .trim()
}

/** @param {PermissionProfile} profile */
function permissionProfileDescription(profile) {
  if (!profile || typeof profile !== 'object') return undefined
  const description = String(profile.description ?? profile.displayDescription ?? '').trim()
  return description || undefined
}

/** @param {string | null} selected @param {readonly PermissionMode[]} availableModes */
function permissionModeConfigOptions(selected, availableModes) {
  if (!selected) return []
  return [{
    configId: 'mode',
    name: 'Mode',
    category: 'mode',
    type: 'select',
    currentValue: selected,
    options: availableModes.map((mode) => ({
      value: mode.id,
      name: mode.name,
      ...(mode.description ? { description: mode.description } : {}),
    })),
  }]
}

// Try known catalog keys in order and log any unrecognized response.
// Do not turn an unknown response key into an empty list. The picker would make a broken catalog look like the provider only has one model.
const MODEL_LIST_KEYS = ['data', 'models', 'items']

/** @param {Record<string, unknown> | null | undefined} response @returns {Record<string, unknown>[]} */
function modelsFromResponse(response) {
  if (!response || typeof response !== 'object') return []
  for (const key of MODEL_LIST_KEYS) {
    const raw = response[key]
    if (raw === undefined || raw === null) continue
    if (Array.isArray(raw)) return raw
    warnModelCatalogShape(`local Codex model/list carried a non-array "${key}"`, response)
    return []
  }
  warnModelCatalogShape('local Codex model/list carried no known model array', response)
  return []
}

/** @param {string} what @param {object} response */
function warnModelCatalogShape(what, response) {
  const keys = Object.keys(response).join(', ')
  process.stderr.write(`gugu codex-acp: ${what}; keys=[${keys}]\n`)
}

/** @param {Record<string, unknown> | null | undefined} raw */
function visibleCatalogModel(raw) {
  if (!raw || typeof raw !== 'object') return null
  const id = String(raw.id ?? raw.model ?? '').trim()
  if (!isUserFacingModelId(id)) return null
  if (!id) return null
  // `hidden` 的条目 codex 自己不给用户挑,我们也不放进下拉。
  if (raw.hidden === true) return null
  const efforts = Array.isArray(raw.supportedReasoningEfforts)
    ? raw.supportedReasoningEfforts
        .map((e) => String(e?.reasoningEffort ?? e ?? '').trim())
        .filter(Boolean)
    : []
  return {
    id,
    name: String(raw.displayName ?? id).trim() || id,
    ...(raw.description ? { description: String(raw.description) } : {}),
    efforts,
    defaultEffort: String(raw.defaultReasoningEffort ?? '').trim() || null,
    serviceTiers: Array.isArray(raw.serviceTiers) ? raw.serviceTiers : [],
  }
}

/** Discover models from the same app-server that runs the thread. */
// #5050 A catalog probed from a separate adapter once listed ~40 models even though the running bridge exposed no model option. Keep discovery with the bridge that runs the session.
async function loadModelCatalog(timeoutMs = 45_000) {
  const models = []
  /** @type {string | null} */
  let cursor = null
  let safety = 0
  do {
    /** @type {NativeRpc['model/list'][1]} */
    const response = await appRequest(
      'model/list',
      { ...(cursor ? { cursor } : {}), limit: 100 },
      timeoutMs
    )
    for (const raw of modelsFromResponse(response)) {
      const model = visibleCatalogModel(raw)
      if (model) models.push(model)
    }
    cursor = String(response?.nextCursor ?? response?.next_cursor ?? '').trim() || null
    safety += 1
    if (safety > 20) throw new Error('local Codex model/list pagination did not terminate')
  } while (cursor)
  return models
}

/**
 * 跨模型的推理档其实只有一条有序阶梯,各家支持的是它的子集
 * (models.dev 实测:2819/2821 个 effort 型模型都是它的子集)。codex 在 `max` 之上还有 `ultra`。
 */
const EFFORT_LADDER = ['none', 'minimal', 'low', 'medium', 'high', 'xhigh', 'max', 'ultra']

/**
 * 换模型后当前档带不动时,落到**最近**的一档 —— ❌ 不是列表里的第一个。
 *
 * ⚠️ 这条是真机打回来的:`gpt-5.6-sol` 选 `max`,切到只到 `xhigh` 的 `gpt-5.5`,
 * 取 `efforts[0]` 会落到 **`low`** —— 用户要的是最高推理强度,拿到的是最低,而且悄无声息。
 * 正确的落点是 `xhigh`。
 * 同距时取**低**的那一档:替用户把推理强度往上抬 = 替他多花钱,那不是回落该做的事。
 * @param {string} wanted @param {readonly string[]} supported
 */
function nearestSupportedEffort(wanted, supported) {
  if (supported.includes(wanted)) return wanted
  // A word outside the ladder (`persistent` is a way of working, not a depth; codex may add others) counts as High:
  // its first listed level can be `none`, which would switch thinking off for the person.
  const wantedRank = EFFORT_LADDER.indexOf(EFFORT_LADDER.includes(wanted) ? wanted : 'high')
  let best = null
  let bestDistance = Infinity
  for (const effort of supported) {
    const rank = EFFORT_LADDER.indexOf(effort)
    if (rank < 0) continue
    const distance = Math.abs(rank - wantedRank)
    if (distance < bestDistance || (distance === bestDistance && rank < EFFORT_LADDER.indexOf(best))) {
      best = effort
      bestDistance = distance
    }
  }
  return best ?? supported[0] ?? null
}
/**
 * A model that lists no levels runs with none named. Codex keeps the thread's last one across a model change and a
 * resume, and `effort: null` leaves it there (0.180.0): a collaboration mode without one is what clears it.
 * @param {string} threadId @param {string} model
 */
async function dropEffort(threadId, model) {
  await appRequest('thread/settings/update', { threadId,
    collaborationMode: { mode: 'default', settings: { model, reasoning_effort: null, developer_instructions: null } } })
  selectedEffort = null
}
/** @param {string | null} selected @param {readonly CatalogModel[]} models */
function modelConfigOptions(selected, models) {
  if (models.length === 0 || !selected) return []
  return [{
    configId: 'model',
    name: 'Model',
    category: 'model',
    type: 'select',
    currentValue: selected,
    options: models.map((model) => ({
      value: model.id,
      name: model.name,
      ...(model.description ? { description: model.description } : {}),
    })),
  }]
}

// Offer the reasoning effort levels supported by the selected model.
/** @param {string | null} selectedModelId @param {string | null | undefined} selectedEffortId @param {readonly CatalogModel[]} models */
// Reasoning choices follow the selected model. Measured sol/terra offered ultra, luna omitted it, and gpt-5.5/5.2 ended at xhigh. A generic list offers unavailable choices.
function effortConfigOptions(selectedModelId, selectedEffortId, models) {
  const current = models.find((model) => model.id === selectedModelId)
  const efforts = current?.efforts ?? []
  const currentEffort = selectedEffortId ?? current?.defaultEffort
  if (efforts.length === 0 || !currentEffort) return []
  return [{
    configId: 'effort',
    name: 'Reasoning effort',
    category: 'thought_level',
    type: 'select',
    currentValue: currentEffort,
    options: efforts.map((effort) => ({ value: effort, name: effort })),
  }]
}

/** @typedef {{configId?: string, category?: string}[] | null | undefined} ConfigOptions */
// Keep an existing model or reasoning effort group.
/** @param {ConfigOptions} existing @param {string | null} modelSelected @param {string | null | undefined} effortSelected @param {readonly CatalogModel[]} models */
function withModelConfigOptions(existing, modelSelected, effortSelected, models) {
  const list = Array.isArray(existing) ? existing.filter((option) => option?.configId !== 'fast') : []
  list.push(...codexFastConfigOptions(models.find((model) => model.id === modelSelected), selectedFastMode))
  /** @param {string} category */
  const has = (category) =>
    list.some((option) => option && typeof option === 'object' && option.category === category)
  if (!has('model')) list.push(...modelConfigOptions(modelSelected, models))
  if (!has('thought_level')) {
    list.push(...effortConfigOptions(modelSelected, effortSelected, models))
  }
  const fastModelIds = new Set(models.filter(codexFastTier).map(({ id }) => id))
  return list.map((option) => {
    if (option?.category !== 'model' || !('options' in option) || !Array.isArray(option.options)) return option
    const entries = option.options.map((entry) => Array.isArray(entry.options)
      ? { ...entry, options: entry.options.map(withFastAvailability) } : withFastAvailability(entry))
    return { ...option, options: entries }
  })

  /** @param {{value?: string, _meta?: Record<string, unknown>}} entry */
  function withFastAvailability(entry) {
    return { ...entry, _meta: { ...entry._meta, 'gugu:fast-supported': fastModelIds.has(entry.value ?? '') } }
  }
}

// Serialize settings changes even when a preceding change fails.
// Model and effort share state across awaits. Concurrent updates can validate on the old model and return stale options.
let configOptionQueue = Promise.resolve()

/** @param {() => Promise<void>} run */
function serializeConfigOption(run) {
  configOptionQueue = configOptionQueue.then(run, run)
  return configOptionQueue
}

/** @param {ConfigOptions} existing @param {string | null} selected @param {readonly PermissionMode[]} availableModes */
function ensurePermissionModeConfigOptions(existing, selected, availableModes) {
  const modeOption = permissionModeConfigOptions(selected, availableModes)
  if (!Array.isArray(existing) || existing.length === 0) return modeOption
  if (existing.some((option) => option && typeof option === 'object' && option.category === 'mode')) {
    return existing
  }
  return [...existing, ...modeOption]
}

// Prefer Codex's observed `data` key. Log unknown shapes before the selector falls back to the current profile.
// Codex 0.146.0 returned the profiles under data in a direct app-server check. An unknown response must stay distinguishable from an empty list.
const PERMISSION_PROFILE_LIST_KEYS = [
  'data',
  'permissionProfiles',
  'permission_profiles',
  'profiles',
  'items',
]

/** @param {Record<string, unknown> | null | undefined} response @returns {PermissionProfile[]} */
function permissionProfilesFromResponse(response) {
  if (!response || typeof response !== 'object') return []
  for (const key of PERMISSION_PROFILE_LIST_KEYS) {
    const raw = response[key]
    if (raw === undefined || raw === null) continue
    if (Array.isArray(raw)) return raw
    warnPermissionProfileShape(`local Codex permissionProfile/list carried a non-array "${key}"`, response)
    return []
  }
  warnPermissionProfileShape('local Codex permissionProfile/list carried no known profile array', response)
  return []
}

// Keep diagnostics off ACP stdout. Discovery failure leaves the user's profile in effect.
/** @param {string} what @param {object} response */
function warnPermissionProfileShape(what, response) {
  const keys = Object.keys(response).join(', ')
  process.stderr.write(`gugu codex-acp: ${what}; keys=[${keys}]\n`)
}

/** @param {PermissionMode[]} target @param {Parameters<typeof permissionProfilesFromResponse>[0]} response */
function appendPermissionProfiles(target, response) {
  for (const profile of permissionProfilesFromResponse(response)) {
    const id = permissionProfileId(profile)
    if (!id) continue
    const allowed = typeof profile === 'object' && profile !== null && 'allowed' in profile
      ? Boolean(profile.allowed)
      : true
    if (!allowed) continue
    target.push({
      id,
      name: permissionProfileName(profile, id),
      ...(permissionProfileDescription(profile) ? { description: permissionProfileDescription(profile) } : {}),
    })
  }
}

/** @param {string | null | undefined} cwd @param {PermissionProfile} currentProfile */
async function loadPermissionModes(cwd, currentProfile, timeoutMs = 45_000) {
  const selected = permissionProfileId(currentProfile)
  if (!selected) {
    process.stderr.write(
      '[codex-app-server-acp] local Codex thread/start or thread/resume did not expose an active permission profile; continuing with the provider default\n',
    )
  }
  /** @type {PermissionMode[]} */
  const availableModes = []
  /** @type {string | null} */
  let cursor = null
  let safety = 0
  do {
    /** @type {NativeRpc['permissionProfile/list'][1]} */
    const response = await appRequest(
      'permissionProfile/list',
      {
        cwd,
        ...(cursor ? { cursor } : {}),
        limit: 100,
      },
      timeoutMs
    )
    appendPermissionProfiles(availableModes, response)
    cursor = String(response?.nextCursor ?? response?.next_cursor ?? '').trim() || null
    safety += 1
    if (safety > 20) throw new Error('local Codex permissionProfile/list pagination did not terminate')
  } while (cursor)
  if (autoReviewSupported && availableModes.some(mode => mode.id === ':workspace')) {
    availableModes.push({ id: 'auto-review', name: 'Auto mode' })
  }
  if (selected && !availableModes.some((mode) => mode.id === selected)) {
    availableModes.push({
      id: selected,
      name: permissionProfileName(currentProfile, selected),
      ...(permissionProfileDescription(currentProfile) ? { description: permissionProfileDescription(currentProfile) } : {}),
    })
  }
  return {
    configId: 'mode',
    selected,
    available: availableModes,
  }
}

/** @param {string | null | undefined} cwd @param {PermissionProfile} currentProfile */
// Permission discovery only enriches the selector. A provider introspection failure must leave lifecycle and model settings usable.
async function probePermissionModes(cwd, currentProfile, timeoutMs = 45_000) {
  try {
    return await loadPermissionModes(cwd, currentProfile, timeoutMs)
  } catch (error) {
    process.stderr.write(
      `[codex-app-server-acp] permission profile discovery unavailable; continuing with the provider default: ${error?.message ?? error}\n`,
    )
    return null
  }
}

/** @param {ConfigOptions} existing @param {Awaited<ReturnType<typeof probePermissionModes>>} modes */
function withPermissionModeConfigOptions(existing, modes) {
  return modes
    ? ensurePermissionModeConfigOptions(existing, modes.selected, modes.available)
    : existing
}

/** @param {ConfigOptions} existing @param {Awaited<ReturnType<typeof probePermissionModes>>} modes
 * @param {string | null} model @param {string | null | undefined} effort @param {readonly CatalogModel[]} models */
function threadConfigOptions(existing, modes, model, effort, models) {
  return withModelConfigOptions(withPermissionModeConfigOptions(existing, modes), model, effort, models)
}

/** @param {Awaited<ReturnType<typeof probePermissionModes>>} modes @param {string | null | undefined} requestedProfile */
function permissionModesWithRequestedProfile(modes, requestedProfile) {
  return modes && requestedProfile
    ? { ...modes, selected: requestedProfile }
    : modes
}

// A host retry can arrive during startup. Share one spawn and one RPC table.
/** @type {Promise<void> | null} */
let appStarting = null
// The catalog file belongs to this bridge and is removed on exit.
/** @type {Awaited<ReturnType<typeof writeCodexModelCatalog>> | null} */
let appModelCatalog = null
process.on('exit', () => appModelCatalog?.dispose())
const preparationAbort = new AbortController()
const bundledCatalog = memoizeSuccess(() =>
  readCodexBundledCatalog(execInProcessGroup, codexBin, process.env, preparationAbort.signal))
// @@@catalog-prefetch Overlap the catalog read with the handshake, log failures, and retry on session start.
if (process.env.GUGU_PLATFORM_MODELS?.trim()) {
  bundledCatalog().catch((error) => {
    if (preparationAbort.signal.aborted && error === preparationAbort.signal.reason) return
    process.stderr.write(
      `gugu codex-acp: bundled model catalog prefetch failed (session start will report it): ${error?.message ?? error}\n`,
    )
  })
}

/** @type {Promise<unknown> | null} */
let sessionListRead = null

// Discovery has no session MCP credentials. Release that unbound native process before
// session setup, so listing first cannot freeze the later session's tool configuration.
/** @param {NativePage} params */
async function readSessionList(params) {
  while (sessionListRead) await sessionListRead.catch(() => undefined)
  if (appStarting) await appStarting
  if (appReady) return appRequest('thread/list', params)
  const read = (async () => {
    try {
      await startAppOnce([])
      return await appRequest('thread/list', params)
    } finally {
      await appServer?.stop()
      appReader?.close()
      appServer = null
      app = null
      appReader = null
      appReady = false
      appModelCatalog?.dispose()
      appModelCatalog = null
    }
  })()
  sessionListRead = read
  try { return await read } finally { if (sessionListRead === read) sessionListRead = null }
}

/** @param {McpServers} servers */
async function startApp(servers) {
  // A discovery failure belongs to its caller; setup waits only for process release.
  while (sessionListRead) await sessionListRead.catch(() => undefined)
  if (appReady) return
  if (appStarting) return appStarting
  appStarting = startAppOnce(servers).finally(() => {
    // 失败要清掉:起不来是可以重试的,把一次失败钉死成「这辈子起不来」是另一个 bug。
    appStarting = null
  })
  return appStarting
}

/**
 * @@@codex-account-gate — signed out, Codex still opens threads and lists its models; the first turn 401s.
 * So a session needing an OpenAI login (`requiresOpenaiAuth`) with no account is refused with ACP
 * `authRequired` (-32000). Custom providers (gugu's route, API-key connections) report `false` and pass;
 * `session/list` is not gated. Shapes measured on codex 0.163 / 0.169 are in codexAccountGate.test.ts.
 */
async function requireCodexAccount() {
  // Login acknowledges installing credentials, not routing readiness. Retry this read before any thread RPC.
  const read = await retryCodexPreparation(() => appRequest('account/read', {}), {
    signal: preparationAbort.signal,
    onProgress: reportCodexPreparation,
    retryAccountRouting: true,
  }).catch(async (error) => {
    const kind = await routingFailureKind(error)
    if (kind) error.data = { ...error.data, codexStartupKind: kind }
    throw error
  })
  if (read?.requiresOpenaiAuth === true && !read.account) {
    throw Object.assign(new Error('Authentication required: sign in to Codex (codex login) first.'), { code: -32000 })
  }
}

/** @param {import('../../../../packages/core/src/local/codex-initialize.mjs').CodexPreparation | null} value */
function reportCodexPreparation(value) {
  if (shuttingDown) return
  process.stderr.write(CODEX_PREPARATION_PREFIX + JSON.stringify(value) + '\n')
}
/** @param {McpServers} servers */
async function startAppOnce(servers) {
  return retryCodexPreparation(() => startAppAttempt(servers), {
    signal: preparationAbort.signal,
    onProgress: reportCodexPreparation,
    stop: async () => { await appServer?.stop(); appReader?.close(); appServer = null; app = null },
  })
}

/** @param {NativeThreadConfig} config @param {McpServers} servers */
function configureCodexThread(config, servers) {
  config['tools.update_plan.enabled'] = true
  if (contextOverride !== undefined) config.model_context_window = contextOverride
  const threshold = Number(process.env[CONTEXT_THRESHOLD_ENV])
  if (Number.isSafeInteger(threshold) && threshold > 0) {
    config.model_auto_compact_token_limit = threshold
  }
  const reasoningSummary = process.env.GUGU_CODEX_REASONING_SUMMARY?.trim()
  if (reasoningSummary) {
    // Forward only supported values to the native thread config.
    if (!['auto', 'concise', 'detailed', 'none'].includes(reasoningSummary)) {
      throw new Error(`invalid GUGU_CODEX_REASONING_SUMMARY: ${reasoningSummary}`)
    }
    config.model_reasoning_summary = reasoningSummary
  }
  if (process.env.GUGU_CODEX_REASONING_SUMMARIES_SUPPORTED === 'true') {
    // Override catalogs that omit reasoning metadata support.
    config.model_supports_reasoning_summaries = true
  }
  if (hasGuguServer(servers)) {
    // Wait for Gugu's MCP tools before the first turn and fail startup if they are unavailable.
    // Optional MCP servers have a 1 s startup grace. Mark Gugu required so a slow tools/list cannot silently omit the tools from the first turn.
    config[`mcp_servers.${GUGU_MCP_CONFIG_KEY}.required`] = true
    config[`mcp_servers.${GUGU_MCP_CONFIG_KEY}.omit_tools_from`] = ['deferred']
  }
  // Library services and full-disclosure Apps keep the materializer's direct-only namespaces.
  // Gugu's own catalog follows Codex's native execution surface without deferred loading.
  const directNamespaces = process.env.GUGU_CODEX_DIRECT_TOOL_NAMESPACES?.trim()
  if (directNamespaces) {
    const parsed = JSON.parse(directNamespaces)
    if (!Array.isArray(parsed) || parsed.some((item) => typeof item !== 'string')) {
      throw new Error('GUGU_CODEX_DIRECT_TOOL_NAMESPACES must be an array of strings')
    }
    config['features.code_mode.direct_only_tool_namespaces'] = parsed
  }
}

function watchNativeAppStartup() {
  let startupStderr = ''
  app.stderr.on('data', (chunk) => { startupStderr = (startupStderr + chunk.toString()).slice(-8192); process.stderr.write(chunk) })
  app.on('exit', (code, signal) => {
    const error = tagCodexStartupFailure(new Error(`local Codex app-server exited (code=${code} signal=${signal})`), 'exited')
    rejectAppPending(error)
    appReady = false
    // A request the broken pipe already failed never sees this error; the host's exit record keeps Codex's own code.
    if (established && !shuttingDown) {
      process.stderr.write(`[codex-app-server-acp] ${error.message}\n`, () => process.exit(code && code !== 0 ? code : 1))
    }
  })
  appReader = createJsonlReader({ input: app.stdout, onLine: onAppLine, onError: failProtocol })
  return () => startupStderr
}

/** @param {unknown} userAgent */
function supportsCodexAutoReview(userAgent) {
  const version = String(userAgent ?? '').match(/^[^/]+\/(\d+)\.(\d+)\.(\d+)(?:[\s(/]|$)/)
  return !!version && (Number(version[1]) > 0 || Number(version[2]) > 156 || (Number(version[2]) === 156 && Number(version[3]) >= 1))
}

/** @param {McpServers} servers */
async function startAppAttempt(servers) {
  const mcp = mcpConfig(servers)
  appServerThreadConfig = mcp.config
  configureCodexThread(appServerThreadConfig, servers)
  const inheritedArgs = process.argv.slice(2)
  const childEnv = { ...process.env, ...mcp.env }
  delete childEnv.GUGU_CODEX_BIN
  // 平台模型的 codex 元数据(#5635):宿主给的网关目录事实 → 这座桥自有的 catalog 文件,
  // 活到本进程退出。没有事实(用户自己的 Codex 账号)⇒ 不写、不加参数。
  appModelCatalog?.dispose()
  appModelCatalog = await writeCodexModelCatalog(process.env, bundledCatalog)
  if (appModelCatalog.windowUnknown.length > 0) {
    process.stderr.write(
      `gugu codex-acp: gateway directory states no context window for ${appModelCatalog.windowUnknown.join(', ')}; `
      + 'codex sizes them with its unknown-model window\n',
    )
  }
  process.stderr.write('[gugu-codex-runtime] ' + JSON.stringify(codexSpawnDiagnostic({
    executable: codexBin, appVersion: process.env.GUGU_APP_VERSION, mode: 'acp-stdio', phase: 'spawn',
  })) + '\n')
  appServer = spawnOwnedChild(codexBin, [
    'app-server',
    '--stdio',
    ...inheritedArgs,
    ...appModelCatalog.args,
    ...nativeCodexSessionArgs(childEnv, inheritedArgs),
  ], {
    stdio: ['pipe', 'pipe', 'pipe'],
    env: childEnv,
    onError: (error) => rejectAppPending(error),
  })
  app = appServer.child
  const startupStderr = watchNativeAppStartup()
  try {
    const initialized = await appRequest('initialize', {
      clientInfo: { name: 'gugu', title: 'Gugu', version: '0' },
      capabilities: { experimentalApi: true },
    }, null)
    process.stderr.write('[gugu-codex-runtime] ' + JSON.stringify(codexSpawnDiagnostic({
      executable: codexBin, nativeVersion: codexVersionFromUserAgent(initialized?.userAgent),
      appVersion: process.env.GUGU_APP_VERSION, mode: 'acp-stdio', phase: 'initialized', versionSource: 'initialize',
    })) + '\n')
    autoReviewSupported = supportsCodexAutoReview(initialized?.userAgent)
  } catch (error) {
    if (app && (app.exitCode !== null || app.signalCode !== null) && !(app.stdout.readableEnded && app.stderr.readableEnded)) await new Promise(resolve => app.once('close', resolve))
    error.stderrTail = startupStderr()
    if (codexBackfillWaiting(error)) throw error
    throw tagCodexStartupFailure(error, error.code === -32601 ? 'protocol' : undefined)
  }
  appNotify('initialized', {})
  nativeAuthSession = await initializeNativeCodexSession(process.env, appRequest, {
    platform: Boolean(process.env.OPENAI_API_KEY || process.env.CODEX_API_KEY),
    setRefresh: handler => { nativeAuthRefresh = handler },
  })
  // #6387 Installed Apps' skills: the materializer's skill root, registered before any thread so codex lists them as its
  // own. A codex that cannot is below the supported floor (0.136.0) — said loudly, not worked around.
  const skillRoots = process.env.GUGU_CODEX_SKILL_ROOTS?.trim()
  if (skillRoots) await appRequest('skills/extraRoots/set', { extraRoots: JSON.parse(skillRoots) })
  appReady = true
}

const promptInsertions = new Map()
/** @typedef {{messageId?: string, error?: string, code?: number}} PromptReceipt */
/** @param {RpcId} acpId @param {unknown} content */
function expectPromptInsertion(acpId, content) {
  const clientId = randomUUID()
  let resolve
  /** @type {Promise<PromptReceipt>} */
  const promise = new Promise(done => { resolve = done })
  const entry = { acpId, clientId, content, promise, resolve, messageId: null, cancelled: false, turnId: null }
  promptInsertions.set(clientId, entry)
  return entry
}
/** @param {RpcId} acpId */
function forgetPromptInsertion(acpId) {
  for (const [clientId, entry] of promptInsertions) if (entry.acpId === acpId) promptInsertions.delete(clientId)
}
/** @param {{id: string, clientId?: string, content?: unknown}} item */
function insertedUserMessage(item) {
  if (item.clientId?.startsWith('gugu-steer:')) return // The cell records admitted steering itself.
  // app-server echoes the explicit clientUserMessageId as userMessage.clientId.
  // Unsolicited messages never claim an outstanding RPC, even in the same native turn.
  const entry = promptInsertions.get(item.clientId)
  sessionUpdate({ sessionUpdate: 'user_message', messageId: item.id,
    content: entry ? entry.content : [{ type: 'text', text: joinPromptText(item.content) }] })
  if (entry && !entry.cancelled) {
    entry.messageId = item.id
    entry.resolve({ messageId: item.id })
  }
}
// The prompt receipt anchors the revert point as soon as the native turn begins.
/** @param {RpcId} id @param {{clientId: string, promise: Promise<PromptReceipt>}} entry @param {string} [turnId] @param {Record<string, unknown> | null} [meta] */
async function receipt(id, entry, turnId = '', meta = null) {
  const result = await entry.promise
  promptInsertions.delete(entry.clientId)
  if (result.error) throw Object.assign(new Error(result.error), { code: result.code })
  const revert = historyCanRevert && turnId ? { guguRevert: { before: turnId } } : null
  respond(id, revert || meta ? { ...result, _meta: { ...revert, ...meta } } : result)
}
/** @param {{cancelled: boolean}} entry */
function throwIfInsertionCancelled(entry) {
  if (entry.cancelled) throw Object.assign(new Error('Request cancelled before insertion'), { code: -32800 })
}


/**
 * All Codex assistant text crosses this bridge, including child threads and replay.
 * Other notification types and other providers are unchanged.
 * @param {{sessionUpdate?: string, [key: string]: unknown}} update
 */
function sessionUpdate(update, targetSessionId = sessionId, more = false) {
  if (update.sessionUpdate === 'agent_message_chunk') {
    const id = String(update.messageId ?? '')
    const tails = replyTails.get(targetSessionId) ?? new Map()
    const tail = tails.get(id) ?? { depth: 0, tail: '' }
    const content = /** @type {{text: string}} */ (update.content)
    const text = codexReplyText(content.text, tail, more)
    if (more && (tail.depth || tail.tail)) tails.set(id, tail)
    else tails.delete(id)
    if (tails.size) replyTails.set(targetSessionId, tails)
    else replyTails.delete(targetSessionId)
    if (!text) return
    update = { ...update, content: { type: 'text', text } }
  }
  notify('session/update', { sessionId: targetSessionId, update })
}

const subagents = createCodexSubagents({ rootId: () => sessionId, emit: sessionUpdate, request: appRequest, itemTool, reasoningText: codexReasoningText })

// Codex owns goal execution and token budgeting. The bridge forwards commands and reports status.
/** @typedef {{status: string, objective: string, tokensUsed?: number, tokenBudget?: number | null}} CodexGoal */
/** @type {string | null | undefined} */
let lastGoalLine = null
// A single input batch can contain a reply and a newer event before the await resumes.
// A notification received during a request supersedes its reply.
let goalNotices = 0
/** @type {CodexGoal | null} */
let latestGoal = null
/** @type {Record<string, string | undefined>} */
const GOAL_STATUS_TEXT = {
  active: 'Goal active', paused: 'Goal paused', blocked: 'Goal blocked',
  usageLimited: 'Goal stopped, usage limit reached', budgetLimited: 'Goal stopped, token budget reached',
  complete: 'Goal complete',
}
/** @param {CodexGoal} goal */
function goalLine(goal) {
  const used = Number(goal.tokensUsed ?? 0).toLocaleString('en-US')
  const tokens = goal.tokenBudget == null ? `${used} tokens used`
    : `${used} / ${Number(goal.tokenBudget).toLocaleString('en-US')} tokens`
  return `${GOAL_STATUS_TEXT[goal.status] ?? `Goal ${goal.status}`}: ${tokens}`
}
// @@@goal-continues - codex opens the next turn of an active goal itself, moments after the last one ends. That end is
// still said as idle, so queued input gets in; `guguContinues` tells the count of running work that more follows. When
// no turn comes, the plain idle is said after GOAL_CONTINUE_MS.
const GOAL_CONTINUE_MS = 2_000
/** @type {ReturnType<typeof setTimeout> | null} */
let goalContinueTimer = null
function forgetGoalContinuation() {
  if (!goalContinueTimer) return false
  clearTimeout(goalContinueTimer)
  goalContinueTimer = null
  return true
}
function endGoalContinuation() {
  if (forgetGoalContinuation()) sessionUpdate({ sessionUpdate: 'state_update', state: 'idle', stopReason: 'end_turn' })
}
/** @param {TurnOutcome} outcome */
function reportTurnIdle(outcome) {
  const continues = outcome.stopReason === 'end_turn' && latestGoal?.status === 'active'
  sessionUpdate({ sessionUpdate: 'state_update', state: 'idle', ...outcome,
    ...(continues ? { _meta: { ...outcome._meta, guguContinues: true } } : {}) })
  forgetGoalContinuation()
  if (continues) goalContinueTimer = setTimeout(endGoalContinuation, GOAL_CONTINUE_MS)
}
// Deduplicate the reply and its notification even if token usage has advanced.
/** @param {CodexGoal | null | undefined} goal */
function noticeGoalStatus(goal, force = false) {
  const key = goal && JSON.stringify([goal.status, goal.objective, goal.tokenBudget ?? null])
  if (!goal || (!force && key === lastGoalLine)) return
  lastGoalLine = key
  sessionUpdate({ sessionUpdate: 'notice', severity: goal.status === 'active' || goal.status === 'complete' ? 'info' : 'warning',
    title: goalLine(goal), description: goal.objective })
}
/** @overload @param {'thread/goal/get'} method @param {Record<string, never>} params @returns {Promise<GoalReply>} */
/** @overload @param {'thread/goal/set'} method @param {GoalChange} params @returns {Promise<GoalReply>} */
/** @overload @param {'thread/goal/clear'} method @param {Pick<GoalChange, 'origin'>} params @returns {Promise<{cleared: boolean}>} */
/** @param {string} method @param {GoalChange} params @returns {Promise<unknown>} */
async function goalRequest(method, params) {
  try {
    return await appRequest(method, { threadId: sessionId, ...params })
  } catch (error) {
    if (error?.code === -32601) throw new Error('This Codex version has no /goal; update Codex to use it')
    throw error
  }
}
/** @param {NonNullable<ReturnType<typeof parseGoalCommand>>} command @param {{clientId: string}} insertion */
async function runGoalCommand(command, insertion) {
  if (command.kind === 'invalid') throw new Error(command.reason)
  // The line is the person's own input: record it, as Codex records the goal change in its thread.
  insertedUserMessage({ id: `goal:${insertion.clientId}`, clientId: insertion.clientId })
  if (command.kind === 'show') {
    const seen = goalNotices
    const { goal: answered } = await goalRequest('thread/goal/get', {})
    const goal = goalNotices === seen ? answered : latestGoal
    if (goal) noticeGoalStatus(goal, true)
    else sessionUpdate({ sessionUpdate: 'notice', severity: 'info', title: 'No goal set' })
    return null
  }
  if (command.kind === 'clear') {
    const { cleared } = await goalRequest('thread/goal/clear', { origin: 'user' })
    lastGoalLine = null
    sessionUpdate({ sessionUpdate: 'notice', severity: 'info', title: cleared ? 'Goal cleared' : 'No goal set' })
    return null
  }
  /** @type {GoalChange} */
  const params = command.kind === 'set'
    ? { origin: 'user', objective: command.objective, status: 'active', ...(command.tokenBudget === null ? {} : { tokenBudget: command.tokenBudget }) }
    : { origin: 'user', status: command.kind === 'pause' ? 'paused' : 'active' }
  const seen = goalNotices
  const { goal } = await goalRequest('thread/goal/set', params)
  if (goalNotices === seen) noticeGoalStatus(goal)
  return goal
}

// Codex expands user skills from literal `$name` input even when sent as ordinary turn text (tested on 0.144.3).
// commandToken preserves that sigil. Disabled skills are omitted.
// Only implemented commands are advertised: /compact calls thread/compact/start and /goal calls thread/goal/*.
// session/new includes both for the harness probe. ACP v2 needs input.type to keep the /goal --tokens hint.
const CODEX_OWN_COMMANDS = [
  { name: 'compact', description: 'Compact the conversation context' },
  { name: 'goal', description: 'Set a goal Codex keeps working toward until it is done',
    input: { type: 'text', hint: `[${GOAL_TOKENS_FLAG} N] <goal> | clear | pause | resume` } },
]

/** Catch command-build failures from this void call. @param {string} cwd @param {string[] | null} [extraRoots] */
async function publishAvailableCommands(cwd, extraRoots) {
  // ⚠️ The caller discards this promise. Any uncaught error, including spreading null extraRoots, can kill the adapter; command discovery must not kill the session.
  try {
    await publishAvailableCommandsInner(cwd, Array.isArray(extraRoots) ? extraRoots : [])
  } catch (error) {
    process.stderr.write(
      `gugu codex-acp: publishing available commands failed: ${String(error?.message ?? error)}\n`
    )
  }
}

/** @param {string} cwd @param {readonly string[]} extraRoots */
async function publishAvailableCommandsInner(cwd, extraRoots) {
  const cwds = [cwd, ...extraRoots].filter((v) => typeof v === 'string' && v.length > 0)
  if (cwds.length === 0) return
  let response
  try {
    response = await appRequest('skills/list', { cwds })
  } catch (error) {
    // Old Codex can omit skills/list (-32601). Log transport, timeout and other unexpected failures.
    if (error?.code !== -32601) {
      process.stderr.write(
        `gugu codex-acp: skills/list failed: ${String(error?.message ?? error)}\n`
      )
    }
    return
  }
  sessionUpdate({ sessionUpdate: 'available_commands_update', availableCommands: commandsFromSkills(response) })
}

/** @param {NativeRpc['skills/list'][1]} response */
function commandsFromSkills(response) {
  const seen = new Set()
  const availableCommands = [...CODEX_OWN_COMMANDS]
  for (const entry of Array.isArray(response?.data) ? response.data : []) {
    for (const skill of Array.isArray(entry?.skills) ? entry.skills : []) {
      const raw = typeof skill?.name === 'string' ? skill.name.trim() : ''
      if (!raw || skill?.enabled === false) continue
      const name = `$${raw}`
      if (seen.has(name)) continue
      seen.add(name)
      availableCommands.push({
        name,
        description: String(skill?.shortDescription ?? skill?.description ?? raw),
      })
    }
  }
  return availableCommands
}

/** Native `view_image` emits a separate read row. @param {{path?: unknown}} item */
function imageViewTool(item) {
  const { path, image } = codexViewedImage(String(item.path ?? ''))
  return {
    title: 'View image', kind: 'read', rawInput: { path }, locations: [{ path }],
    ...(image ? { content: [{ type: 'content', content: image }] } : {}),
  }
}
/** @typedef {HistoryItem & Parameters<typeof codexMcpCall>[0] & Parameters<typeof codexFilePatches>[0] & {
 * command?: string, cwd?: string, clientId?: string, processId?: RpcId, aggregatedOutput?: string, exitCode?: number | null,
 * savedPath?: unknown, revisedPrompt?: unknown,
 * durationMs?: number | null, result?: {content?: unknown, isError?: boolean} | null}} NativeItem */
/** @param {NativeItem} item @param {RpcId | undefined} terminalId */
function commandExecutionTool(item, terminalId) {
  const { type: _type, id: _id, status: _status, aggregatedOutput: _output, exitCode: _exit, durationMs, ...input } = item
  return {
    title: item.command || 'Command', kind: 'execute', rawInput: input,
    content: [{ type: 'terminal', terminalId: String(terminalId) }],
    ...(durationMs != null ? { _meta: { durationMs } } : {}),
  }
}
/** Share the rollout's MCP projection for live updates and replay. @param {Parameters<typeof codexMcpCall>[0]} item */
function mcpToolRow(item) {
  const { name, rawInput, rawOutput, blocks } = codexMcpCall(item)
  return {
    name,
    title: name,
    kind: 'other',
    rawInput,
    rawOutput,
    ...(blocks.length ? { content: blocks.map((block) => ({ type: 'content', content: block })) } : {}),
  }
}

/** @param {NativeItem} item */
function imageGenerationTool(item) {
  const image = item.status === 'completed' && codexGeneratedImage(item.result, item.savedPath,
    [process.env.CODEX_HOME || join(homedir(), '.codex')], sessionId ?? '', String(item.id ?? ''))
  return {
    name: CODEX_IMAGE_TOOL, title: CODEX_IMAGE_TOOL, kind: 'other',
    ...(item.revisedPrompt ? { rawInput: { prompt: item.revisedPrompt } } : {}),
    ...(image ? { content: [{ type: 'content', content: image }] } : {}),
  }
}

function itemTool(item, terminalId = item?.id) {
  const type = String(item?.type ?? '')
  if (type === 'imageView') return imageViewTool(item)
  if (type === 'imageGeneration') return imageGenerationTool(item)
  if (type === 'commandExecution') return commandExecutionTool(item, terminalId)
  if (type === 'fileChange') {
    const content = codexFilePatches(item)
    return { title: 'Edit files', kind: 'edit', ...(content.length ? { content } : {}) }
  }
  if (type === 'mcpToolCall') return mcpToolRow(item)
  if (type === 'dynamicToolCall') {
    return {
      title: item.tool || 'Tool',
      kind: 'other',
      rawInput: item.arguments,
      rawOutput: item.contentItems ?? undefined,
    }
  }
  if (type === 'webSearch') {
    return { title: 'Web search', kind: 'search', rawInput: { query: item.query, action: item.action } }
  }
  if (type === 'subAgentActivity' && item.kind === 'interacted') {
    // Codex's follow-up to one of its sub-agents; the message itself reaches the app-server only encrypted.
    return { title: `Message ${item.agentPath}`, kind: 'other', rawInput: item.agentPath }
  }
  if (type === 'collabAgentToolCall') {
    // The row's one-line summary is its input: the call's name (`wait`), not thread ids nobody can read.
    return {
      title: item.tool || 'Agent collaboration',
      kind: 'other',
      rawInput: item.tool || undefined,
      rawOutput: item.agentsStates && Object.fromEntries(Object.entries(item.agentsStates).map(([id, state]) =>
        [id, typeof state?.message === 'string' ? { ...state, message: codexReplyText(state.message) } : state])),
    }
  }
  return null
}

// Use the shared reasoning projection and retain the native message id.
/** @param {{summary?: unknown, content?: unknown} | null | undefined} item @param {string} messageId */
function sendWholeReasoning(item, messageId) {
  /** @param {unknown} parts */
  const texts = (parts) => (Array.isArray(parts) ? parts.map(String) : [])
  const text = codexReasoningText(texts(item?.summary), texts(item?.content))
  if (text) sessionUpdate({ sessionUpdate: 'agent_thought_chunk', messageId, content: { type: 'text', text } })
}

/** @param {unknown} status @param {string} fallback */
function acpToolStatus(status, fallback) {
  if (status === 'inProgress') return 'in_progress'
  if (status === 'completed') return 'completed'
  if (status === 'failed' || status === 'declined') return 'failed'
  return fallback
}

// Replay must include an item ID. Without IDs the reducer concatenated separate answers as one message.
// Give every historical item a stable id so the host keeps separate transcript rows.
/** @typedef {{id?: RpcId, type?: string, text?: unknown, content?: unknown, status?: string, summary?: unknown}} HistoryItem */
/** @param {HistoryItem} item @param {string} fallbackId @param {string | undefined} revertAnchor @param {boolean} steering */
function replayItem(item, fallbackId, revertAnchor, steering) {
  if (subagents.replayItem(item)) return
  const type = String(item?.type ?? '')
  const messageId = String(item?.id ?? '') || fallbackId
  if (type === 'userMessage') {
    // Rebuild user messages using the same text projection as live input.
    // Replay must reconstruct user text because a reopening client has no local transcript. Use the same multipart text joining as the original send.
    const text = joinPromptText(item?.content)
    const meta = steering ? { guguSteering: true } : revertAnchor ? { guguRevert: { before: revertAnchor } } : null
    if (text) sessionUpdate({ sessionUpdate: 'user_message', messageId, content: [{ type: 'text', text }], ...(meta ? { _meta: meta } : {}) })
    return
  }
  if (type === 'agentMessage') {
    if (item.text) {
      sessionUpdate({
        sessionUpdate: 'agent_message_chunk',
        messageId,
        content: { type: 'text', text: String(item.text) },
      })
    }
    return
  }
  if (type === 'reasoning') {
    sendWholeReasoning(item, messageId)
    return
  }
  const terminal = codexTerminalUpdate(item, messageId, true)
  if (terminal) sessionUpdate(terminal)
  const tool = itemTool(item, messageId)
  if (!tool) return
  // 历史只有终态,没有 `item/started` 那一拍。因此发 `tool_call`(建条目)而不是 `tool_call_update`
  // (改条目)—— 后者会是一条没有母体的更新。
  sessionUpdate({
    sessionUpdate: 'tool_call_update',
    toolCallId: messageId,
    status: acpToolStatus(item.status, 'completed'),
    ...tool,
  })
}

/**
 * 新线程一律按 `paginated` 建。
 *
 * codex 的线程有两种历史模式,`thread/start` 的 `historyMode` 取 `legacy | paginated`,不传就是
 * `legacy`。这个默认值决定了**以后还能不能把这段对话读回来**:
 *  - `legacy`:`thread/turns/list` 走有损投影,只剩消息和 fileChange —— 执行过的命令读不出来
 *    (实测:某条线程 rollout 里存着 10 次 exec,该接口一次都不给);`thread/items/list` 直接
 *    报 `not supported yet`(源码里那句来自 `ThreadStoreError::Unsupported`,是**存储后端**说的,
 *    不是方法没实现)。
 *  - `paginated`:两个接口都给全量条目,含 `commandExecution` 和命令原文。
 *
 * 也就是说「重开会话看不到当初跑过的命令」不是 codex 的限制,是这里没选对模式。已实测 `thread/fork`
 * (会话页在用)在 paginated 线程上正常。
 */
const THREAD_HISTORY_MODE = 'paginated'

/** 一页最多取多少轮;`thread/turns/list` 实测按此分页。 */
const REPLAY_PAGE_LIMIT = 100
/** 翻页硬上限 —— 只防跑飞(比如上游一直给 cursor 却不给数据),真正的成本闸是下面的条目数。 */
const REPLAY_MAX_PAGES = 20
// The host checks the entire transcript per replayed item (quadratic work), so cap items even within the page limit.
const REPLAY_MAX_ITEMS = 2_000
// Limit history independently, even when thread/resume is quick.
const REPLAY_BUDGET_MS = 15_000
// The host retries at 40s then starts a new session, losing context. Budget from session/load start to include
// thread/resume and reserve time for permission discovery.
// Host attempts have a 40 s hard budget. Timing out can fall from session/load back to session/new and lose conversation context; finish with bounded history instead.
const SESSION_LOAD_SOFT_BUDGET_MS = 30_000

// Falling back to truncated history is preferable to being unable to open the thread.
/**
 * Let Codex decide whether paginated history is supported.
 * @param {NativeRpc['thread/start'][0]} base
 */
async function startThread(base) {
  try {
    return await appRequest('thread/start', { ...base, historyMode: THREAD_HISTORY_MODE })
  } catch (error) {
    process.stderr.write(
      `[codex-app-server-acp] ${THREAD_HISTORY_MODE} history unavailable, new thread falls back to legacy `
      + `(执行过的命令将无法重放): ${error.message || String(error)}\n`,
    )
    return appRequest('thread/start', base)
  }
}

// Codex 0.146.0 was measured returning newest first; its cursor fetches older pages. Read only after resume.
// The default summary view drops commentary, so request full items. Keep recent pages if a later page fails.
/** @param {string} threadId @param {number} deadline */
async function loadThreadTurns(threadId, deadline) {
  /** @type {NativeTurnRow[]} */
  const turns = []
  let items = 0
  /** @type {string | null} */
  let cursor = null
  for (let page = 0; page < REPLAY_MAX_PAGES; page += 1) {
    const remainingMs = deadline - Date.now()
    if (remainingMs <= 0) return { turns, truncated: 'budget' }
    /** @type {NativeRpc['thread/turns/list'][1]} */
    let result
    try {
      result = await appRequest('thread/turns/list', {
        threadId,
        limit: REPLAY_PAGE_LIMIT,
        itemsView: 'full',
        ...(cursor ? { cursor } : {}),
      }, remainingMs)
    } catch (error) {
      if (turns.length === 0) throw error
      process.stderr.write(
        `[codex-app-server-acp] history page ${page + 1} failed, replaying the ${turns.length} turns already fetched: ${error.message || String(error)}\n`,
      )
      return { turns, truncated: 'error' }
    }
    for (const turn of Array.isArray(result?.data) ? result.data : []) {
      turns.push(turn)
      items += Array.isArray(turn?.items) ? turn.items.length : 0
    }
    // 与 loadPermissionModes 同一套归一化:上游哪天回 snake_case,分页不该只在这里悄悄停在第一页。
    cursor = String(result?.nextCursor ?? result?.next_cursor ?? '').trim() || null
    if (!cursor) return { turns, truncated: null }
    // 空页 + 还有 cursor ≠ 读完了。当年那版把它当读完,会把更旧的历史无声丢掉。
    if (items >= REPLAY_MAX_ITEMS) return { turns, truncated: 'items' }
  }
  return { turns, truncated: 'pages' }
}

// Only the current load can replay. An unreadable history leaves the resumed thread intact.
/** @param {string} threadId @param {number} generation @param {number} deadline */
// ACP clients reconstruct existing conversations only from the session/update replay; omitting history would reopen a blank conversation.
async function replayHistory(threadId, generation, deadline) {
  let loaded
  try {
    loaded = await loadThreadTurns(threadId, deadline)
  } catch (error) {
    process.stderr.write(
      `[codex-app-server-acp] history read failed: ${error.message || String(error)}\n`,
    )
    return error.message || String(error)
  }
  if (loaded.truncated) {
    // 出声,别静默裁剪:少了的那截历史看上去和「本来就没有」一模一样。
    process.stderr.write(
      `[codex-app-server-acp] history replay stopped by ${loaded.truncated} cap at ${loaded.turns.length} turns; older turns are NOT replayed\n`,
    )
  }
  if (generation !== loadGeneration) return 'history replay superseded by another load'
  // codex 给的是新→旧,对话顺序要旧→新。照数组原样重放会把整段对话倒过来。
  for (let i = loaded.turns.length - 1; i >= 0; i -= 1) {
    const turn = loaded.turns[i]
    const items = Array.isArray(turn?.items) ? turn.items : []
    let userSeen = false
    for (let j = 0; j < items.length; j += 1) {
      // 每轮之间再查一次:重放一条长会话要写几千行,期间宿主完全可能已经重来一次 load。
      if (generation !== loadGeneration) return 'history replay superseded by another load'
      // A native turn may also contain steered inputs; only its leading prompt is a turn boundary.
      // The later ones carry the same steering mark the live insert had, so reopen keeps them in this turn.
      replayItem(items[j], `${String(turn?.id ?? `turn-${i}`)}:${j}`, historyCanRevert && !userSeen ? turn.id : undefined, userSeen)
      if (items[j]?.type === 'userMessage') userSeen = true
    }
  }
  await subagents.replayChildren(deadline)
  return loaded.truncated ? `history replay incomplete: ${loaded.truncated}` : null
}

/** @typedef {{tokenUsage?: {last?: {totalTokens?: number}, modelContextWindow?: number} | null}} UsageNotice */
let warnedUnusableTokenUsage = false

// The ring was absent before the bridge handled thread/tokenUsage/updated. Use last.totalTokens:
// cumulative total counts every round and can overflow the ring. An unknown window must stay hidden,
// since a zero-size update looks like an actual measurement of 0%.
/** @param {UsageNotice | null | undefined} params */
function emitUsageUpdate(params) {
  const usage = params?.tokenUsage
  if (!usage || typeof usage !== 'object') return warnUnusableTokenUsage('no tokenUsage object', params)
  // The declared window belongs to this session and outranks Codex's fallback model metadata.
  // Keep the provider value for BYOK/unknown declarations, where it is the only measured source.
  const size = declaredContextWindow ?? Number(usage.modelContextWindow)
  const used = Number(usage.last?.totalTokens)
  if (!Number.isFinite(size) || size <= 0 || !Number.isFinite(used) || used < 0) {
    return warnUnusableTokenUsage('unusable modelContextWindow or last.totalTokens', params)
  }
  const autoCompact = appModelCatalog?.autoCompactLimits?.(selectedModel, declaredContextWindow)
  sessionUpdate({ sessionUpdate: 'usage_update', used, size, ...(autoCompact && { _meta: { 'gugu/autoCompact': autoCompact } }) })
}

// Log the unexpected provider shape once so a missing context indicator is diagnosable.
/** @param {string} why @param {UsageNotice | null | undefined} params */
// Provider shapes have changed between camelCase and snake_case before. A silent parse miss would remove the context ring with no clue in logs.
function warnUnusableTokenUsage(why, params) {
  if (warnedUnusableTokenUsage) return
  warnedUnusableTokenUsage = true
  const keys = Object.keys(params?.tokenUsage ?? params ?? {}).join(', ')
  process.stderr.write(
    `gugu codex-acp: thread/tokenUsage/updated ${why}; keys=[${keys}] —— 上下文占用圆环将不显示\n`
  )
}
/** @typedef {{itemId?: RpcId, delta?: string, summaryIndex?: number, contentIndex?: number, plan?: {step: string, status: string}[]}} NativeStreamNotice
 * @typedef {{action?: {command?: string, toolName?: string, host?: string, reason?: string, type?: string},
 * review?: {status?: string, rationale?: string}}} NativeReviewNotice
 * @typedef {{turn?: NativeTurnRow & {error?: NativeTurnError | null}}} NativeTurnNotice
 * @typedef {NativeStreamNotice & NativeReviewNotice & NativeTurnNotice & UsageNotice & NativeSettings & {
 * threadId?: string, turnId?: RpcId, item?: NativeItem, error?: NativeTurnError, willRetry?: boolean,
 * goal?: CodexGoal | null, threadSettings?: NativeSettings
 * }} NativeNotice
 * @param {{method: string, params?: NativeNotice}} message */
function onAppNotification(message) {
  const method = String(message.method ?? '')
  const params = message.params ?? {}
  if (method === 'turn/started') replyTails.delete(params.threadId ?? sessionId)
  if (subagents.onNotification(message)) return
  // Keep child deltas and state out of the parent's ACP session.
  // Child deltas must stay out of the root thread or they can split messages and overwrite its state.
  if (params.threadId && params.threadId !== sessionId) return
  if (dispatchNativeContext(method, params)) return
  clearNativeRetryOnOutput(method, params)
  if (dispatchNativeStream(method, params)) return
  if (method === 'item/started') return startNativeItem(params)
  if (method === 'item/completed') return completeNativeItem(params)
  if (method === 'turn/started') return startNativeTurn(params)
  if (method === 'turn/completed') completeNativeTurn(params)
}
/** @param {string} method @param {NativeNotice} params */
function dispatchNativeContext(method, params) {
  if (method === 'error' && params.willRetry === true) {
    warnNativeRetry(params)
    return true
  }
  if (method === 'item/autoApprovalReview/completed' && params.review?.status === 'denied') {
    emitDeniedNativeReview(params)
    return true
  }
  if (method === 'thread/goal/updated') {
    goalNotices += 1
    latestGoal = params.goal ?? null
    noticeGoalStatus(params.goal)
    if (latestGoal?.status !== 'active') endGoalContinuation()
    return true
  }
  if (method === 'thread/goal/cleared') {
    goalNotices += 1
    latestGoal = null
    lastGoalLine = null
    endGoalContinuation()
    return true
  }
  if (method === 'thread/tokenUsage/updated') {
    emitUsageUpdate(params)
    return true
  }
  if (method === 'thread/settings/updated') {
    publishNativeSettings(params)
    return true
  }
  return false
}

// Bound a continuous, explicitly reported retry. A quiet model or a long tool has no such deadline.
const RETRY_WINDOW_MS = 5 * 60_000
/** @param {NativeCycle} cycle @param {NativeTurnError} error */
function stopFailedTurn(cycle, error) {
  if (cycle.interruptError) return
  clearTimeout(cycle.retryTimer)
  cycle.interruptError = error
  // A refusal already has a definitive cause. Keep its original nonfatal interrupt path.
  if (isCodexKeyRefusal(error)) {
    void cancelTurn(cycle.turnId).catch(cause => {
      process.stderr.write(`gugu codex-acp: could not stop turn ${cycle.turnId} after its key was refused: ${redactAll(String(cause?.message ?? cause))}\n`)
    })
    return
  }
  // An interrupt acknowledgement alone does not settle a turn. A missing completion
  // means the native bridge has lost its peer, so use its protocol-failure path.
  cycle.retryTimer = setTimeout(() => {
    if (activeCycle === cycle) failProtocol(new Error('Codex did not finish the interrupted turn'))
  }, 45_000)
  void cancelTurn(cycle.turnId).catch(cause => {
    if (activeCycle !== cycle) return
    const detail = redactAll(String(cause?.message ?? cause))
    failProtocol(new Error(`Codex could not interrupt the stalled turn: ${detail}`))
  })
}

/** @param {NativeCycle} cycle */
function startRetryWindow(cycle) {
  cycle.retryTimer = setTimeout(() => {
    if (activeCycle !== cycle || !cycle.retrying) return
    if (acpPending.size) {
      startRetryWindow(cycle)
      return
    }
    stopFailedTurn(cycle, { message: 'Codex could not reconnect after 5 minutes. ' + cycle.retrying.message })
  }, RETRY_WINDOW_MS)
}
/** @typedef {{message?: unknown, additionalDetails?: unknown, codexErrorInfo?: unknown}} NativeTurnError */
/** @param {{error?: NativeTurnError, turnId?: RpcId}} params */
function warnNativeRetry(params) {
  // Report the native retry cause. The completed turn supplies its final outcome.
  const title = [params.error?.message, params.error?.additionalDetails]
    .filter((value) => typeof value === 'string' && value.trim())
    .join(': ')
  const cycle = activeCycle
  if (params.turnId != null && String(params.turnId) !== cycle?.turnId) return
  if (cycle && params.error && isCodexKeyRefusal(params.error)) {
    stopFailedTurn(cycle, params.error)
    return
  }
  if (!title) return
  // The attempt counter changes on every reconnect even when the cause stays the same.
  // Keep the cause and let the live retry clock show progress.
  const message = redactAll(title.replace(/^Reconnecting\.\.\. \d+\/\d+(?=: |$)/, 'Reconnecting'))
  if (cycle) {
    if (cycle.interruptError || cycle.retrying?.message === message) return
    if (!cycle.retrying) startRetryWindow(cycle)
    cycle.retrying = { since: cycle.retrying?.since ?? Date.now(), message }
    sessionUpdate({ sessionUpdate: 'state_update', state: 'running', _meta: { guguRetrying: cycle.retrying } })
  }
  sessionUpdate({ sessionUpdate: 'notice', severity: 'warning', title: message })
}
/** @param {NativeReviewNotice} params */
function emitDeniedNativeReview(params) {
  const action = params.action ?? {}
  const subject = action.command ?? action.toolName ?? action.host ?? action.reason ?? action.type ?? 'Action'
  sessionUpdate({ sessionUpdate: 'notice', severity: 'warning', title: redactAll(`${subject}: ${params.review.rationale ?? 'Permission denied by the AI reviewer'}`) })
}
/** @typedef {{model?: string, effort?: string | null, permissions?: PermissionProfile, permissionProfile?: PermissionProfile, activePermissionProfile?: PermissionProfile, approvalsReviewer?: string}} NativeSettings */
/** @param {NativeSettings & {threadSettings?: NativeSettings}} params */
function publishNativeSettings(params) {
  const settings = params.threadSettings ?? params
  const model = typeof settings.model === 'string' ? settings.model.trim() : ''
  if (model) selectedModel = model
  if (Object.hasOwn(settings, 'effort')) selectedEffort = settings.effort
  const profile = permissionProfileId(
    settings.permissions ?? settings.permissionProfile ?? settings.activePermissionProfile,
  )
  if (!profile && !model) {
    process.stderr.write(
      `[codex-app-server-acp] thread/settings/updated carried no permission profile; keys=[${Object.keys(params).join(', ')}]\n`,
    )
    return
  }
  if (profile && !OUTER_SANDBOX) selectedPermissionProfile = settings.approvalsReviewer === 'auto_review' && profile === ':workspace' ? 'auto-review' : profile
  void (async () => {
    const modes = await probePermissionModes(null, selectedPermissionProfile)
    sessionUpdate({
      sessionUpdate: 'config_option_update',
      configOptions: withModelConfigOptions(
        withPermissionModeConfigOptions(null, modes),
        selectedModel,
        selectedEffort,
        await modelCatalogOnce(),
      ),
    })
  })().catch((error) => {
    process.stderr.write(
      `[codex-app-server-acp] failed to publish thread/settings/updated: ${error?.message ?? error}\n`,
    )
  })
}
/** @param {string} method @param {Pick<NativeNotice, 'turnId' | 'delta' | 'item'>} params */
function clearNativeRetryOnOutput(method, params) {
  // Only this foreground cycle's output clears its provider-reported retry. Input echoes,
  // settings, usage and a background/other turn are not evidence that its stream resumed.
  if (activeCycle?.retrying && !activeCycle.interruptError && String(params.turnId ?? '') === activeCycle.turnId
    && ((typeof params.delta === 'string' && params.delta.length > 0
      && ['item/agentMessage/delta', 'item/reasoning/textDelta', 'item/reasoning/summaryTextDelta', 'item/commandExecution/outputDelta'].includes(method))
      || (['item/started', 'item/completed'].includes(method)
        && ['agentMessage', 'reasoning', 'mcpToolCall', 'commandExecution', 'fileChange'].includes(params.item?.type)))) {
    clearTimeout(activeCycle.retryTimer)
    activeCycle.retrying = null
    sessionUpdate({ sessionUpdate: 'state_update', state: 'running', _meta: { guguRetrying: null } })
  }
}
/** @param {string} method @param {NativeStreamNotice} params */
function dispatchNativeStream(method, params) {
  if (method === 'item/agentMessage/delta') {
    streamedItems.set(String(params.itemId ?? ''), 0)
    sessionUpdate({
      sessionUpdate: 'agent_message_chunk',
      messageId: String(params.itemId),
      content: { type: 'text', text: String(params.delta ?? '') },
    }, sessionId, true)
    return true
  }
  if (method === 'item/reasoning/textDelta' || method === 'item/reasoning/summaryTextDelta') {
    emitNativeReasoningDelta(params)
    return true
  }
  if (method === 'item/commandExecution/outputDelta') {
    sessionUpdate({ sessionUpdate: 'terminal_output_chunk', terminalId: String(params.itemId), data: Buffer.from(String(params.delta ?? ''), 'utf8').toString('base64') })
    return true
  }
  if (method === 'turn/plan/updated') {
    sessionUpdate({
      sessionUpdate: 'plan',
      entries: params.plan.map(({ step, status }) => ({
        content: step,
        status: status === 'inProgress' ? 'in_progress' : status,
        priority: 'medium',
      })),
    })
    return true
  }
  if (method === 'item/plan/delta') {
    sessionUpdate({
      sessionUpdate: 'agent_thought_chunk',
      messageId: String(params.itemId),
      content: { type: 'text', text: String(params.delta ?? '') },
    })
    return true
  }
  return false
}
/** @param {{itemId?: RpcId, summaryIndex?: number, contentIndex?: number, delta?: string}} params */
function emitNativeReasoningDelta(params) {
  // Separate indexed reasoning sections just as the full reasoning projection does.
  const itemId = String(params.itemId ?? '')
  const part = params.summaryIndex ?? params.contentIndex ?? 0
  const previous = streamedItems.get(itemId)
  streamedItems.set(itemId, part)
  sessionUpdate({
    sessionUpdate: 'agent_thought_chunk',
    messageId: String(params.itemId),
    content: { type: 'text', text: `${previous !== undefined && previous !== part ? '\n\n' : ''}${String(params.delta ?? '')}` },
  })
}
/** @param {Pick<NativeNotice, 'item' | 'turnId'>} params */
function startNativeItem(params) {
  if (params.item?.type === 'userMessage') { insertedUserMessage(params.item); return }
  trackRunningCommand(params, 'started')
  if (params.item?.type === 'contextCompaction') {
    if (activeCycle?.turnId === String(params.turnId)) activeCycle.compacted = true
    return compactionUpdate(params.item, 'in_progress')
  }
  const terminal = codexTerminalUpdate(params.item ?? {})
  if (terminal) sessionUpdate(terminal)
  const tool = itemTool(params.item)
  if (tool) {
    sessionUpdate({
      sessionUpdate: 'tool_call_update',
      toolCallId: String(params.item?.id ?? ''),
      status: acpToolStatus(params.item?.status, 'in_progress'),
      ...tool,
    })
  }
}
/** @param {Pick<NativeNotice, 'item' | 'turnId'>} params */
function completeNativeItem(params) {
  trackRunningCommand(params, 'completed')
  const item = params.item ?? {}
  if (item.type === 'contextCompaction') return compactionUpdate(item, 'completed')
  const streamed = streamedItems.has(String(item.id ?? ''))
  if (item.type === 'agentMessage') {
    sessionUpdate({
      sessionUpdate: 'agent_message_chunk',
      messageId: String(item.id),
      content: { type: 'text', text: streamed ? '' : String(item.text ?? '') },
    })
  }
  // Questions asked without waiting. Only live items: a replayed history asks nobody.
  const ask = codexQuestionItem(item)
  if (ask) raiseQuestion(ask)
  if (item.type === 'reasoning' && !streamed) sendWholeReasoning(item, String(item.id ?? ''))
  const terminal = codexTerminalUpdate(item, item.id, true)
  if (terminal) sessionUpdate(terminal)
  const tool = itemTool(item)
  if (tool) {
    sessionUpdate({
      sessionUpdate: 'tool_call_update',
      toolCallId: String(item.id ?? ''),
      status: guguToolFailed(item) ? 'failed' : acpToolStatus(item.status, 'completed'),
      ...tool,
    })
  }
}
/** The host raises the card; its answer comes back as the person's next input, so nothing here waits for it.
 * @param {import('../../../../packages/session-core/src/acp/harness-ask.ts').HarnessAsk} ask */
function raiseQuestion(ask) {
  sessionUpdate({ sessionUpdate: '_gugu_ask', ask })
}
/** @param {NativeTurnNotice} params */
function startNativeTurn(params) {
  forgetGoalContinuation()
  beginCycle(String(params.turn.id))
  sessionUpdate({ sessionUpdate: 'state_update', state: 'running' })
  if (compactInsertion !== null) {
    const entry = compactInsertion
    compactInsertion = null
    if (!entry.cancelled) insertedUserMessage({ id: `compact:${params.turn.id}`, clientId: entry.clientId })
  }
}
/** @param {NativeTurnNotice} params */
function completeNativeTurn(params) {
  publishBackgroundCommands(params)
  settleCompactedInsertions(params)
  if (!activeCycle || activeCycle.turnId === String(params.turn?.id)) {
    reportTurnIdle(turnOutcome(params.turn))
  }
  settleCycle(params.turn)
}
/** @param {NativeTurnNotice} params */
function publishBackgroundCommands(params) {
  for (const [toolCallId, command] of runningCommands) {
    if (command.turnId !== params.turn?.id) continue
    command.turnId = null
    sessionUpdate({
      sessionUpdate: '_async_task_spawned', asyncTaskId: command.processId, toolCallId,
      name: command.name, description: command.name, taskType: 'Bash', showInTranscript: true, canStop: true,
    })
  }
}
/** @param {NativeTurnNotice} params */
function settleCompactedInsertions(params) {
  if (activeCycle?.turnId === String(params.turn?.id) && activeCycle.compacted) {
    const outcome = turnOutcome(params.turn)
    for (const [clientId, insertion] of promptInsertions) {
      if (insertion.turnId !== activeCycle.turnId || insertion.messageId !== null) continue
      promptInsertions.delete(clientId)
      insertion.resolve({ error: outcome.error?.message ?? `Native turn ended before input insertion (${outcome.stopReason})`,
        code: outcome.error?.code ?? (outcome.stopReason === 'cancelled' ? -32800 : -32603) })
    }
  }
}
/** @param {Pick<NativeNotice, 'item' | 'turnId'>} params @param {'started' | 'completed'} edge */
function trackRunningCommand(params, edge) {
  const item = params.item ?? {}
  const turnId = String(params.turnId ?? '')
  if (item.type !== 'commandExecution' || !turnId || !item.id) return
  const toolCallId = String(item.id)
  if (edge === 'started' && item.processId) {
    runningCommands.set(toolCallId, { turnId, processId: String(item.processId), name: item.command || 'Command' })
  } else if (edge === 'completed') {
    const command = runningCommands.get(toolCallId)
    runningCommands.delete(toolCallId)
    if (command?.turnId === null) sessionUpdate({
      sessionUpdate: '_async_task_state_update', asyncTaskId: command.processId, toolCallId,
      state: acpToolStatus(item.status, 'completed'),
    })
  }
}
/** @param {string} processId */
async function terminateCommand(processId) {
  const result = await appRequest('thread/backgroundTerminals/terminate', { threadId: sessionId, processId })
  return { stopped: result?.terminated === true }
}

// Snapshot this turn before interrupt publishes its end; older background tasks stay owned by the host.
/** @param {string} turnId */
async function cancelTurn(turnId) {
  const commands = [...runningCommands.values()].filter((command) => command.turnId === turnId)
  await appRequest('turn/interrupt', { threadId: sessionId, turnId })
  await Promise.all(commands.map((command) => terminateCommand(command.processId)))
}

// Both manual and automatic compaction use the same transcript event.
/** @param {{id?: RpcId}} item @param {'in_progress' | 'completed'} status */
function compactionUpdate(item, status) {
  if (!item.id) return
  sessionUpdate({ sessionUpdate: 'compaction_update', compactionId: String(item.id), status })
}

// The native turn owns foreground completion. Prompt receipts are independent.
/** @param {string} turnId */
function beginCycle(turnId) {
  if (activeCycle?.turnId === turnId) return
  clearTimeout(activeCycle?.retryTimer)
  let resolveCompletion
  /** @type {Promise<void>} */ const completion = new Promise(resolve => { resolveCompletion = resolve })
  activeCycle = { turnId, completion, resolveCompletion, compacted: false }
}
/** @param {{id?: RpcId} | null | undefined} turn */
function settleCycle(turn) {
  const turnId = String(turn?.id ?? '')
  if (activeCycle?.turnId !== turnId) return
  const cycle = activeCycle
  clearTimeout(cycle.retryTimer)
  activeCycle = null
  cycle.resolveCompletion()
}
/** @typedef {{guguRevert: {before: string}}} TurnRevertMeta */
/** @typedef {{stopReason: 'cancelled' | 'end_turn' | 'error', _meta?: TurnRevertMeta, error?: RpcError}} TurnOutcome */
/** @param {NativeTurnError | null | undefined} interruptError @param {TurnRevertMeta | undefined} _meta @returns {TurnOutcome} */
function interruptedTurnOutcome(interruptError, _meta) {
  if (!interruptError) return { stopReason: 'cancelled', ...(_meta ? { _meta } : {}) }
  // A retry notice's `message` is Codex's own "Reconnecting... 1/5"; the refusal itself is in `additionalDetails`.
  const said = typeof interruptError.additionalDetails === 'string' && interruptError.additionalDetails.trim()
    ? interruptError.additionalDetails : String(interruptError.message ?? 'local Codex turn failed')
  return { stopReason: 'error', ...(_meta ? { _meta } : {}), error: { code: -32603, message: said,
    data: withCodexHttpStatus({ message: said, codexErrorInfo: interruptError.codexErrorInfo }) } }
}
/** @param {{id: RpcId, status?: string, error?: NativeTurnError | null}} turn @returns {TurnOutcome} */
function turnOutcome(turn) {
  const status = String(turn?.status ?? 'completed')
  const _meta = historyCanRevert ? { guguRevert: { before: String(turn.id) } } : undefined
  // A key refusal (#3939) and exhausted retries are failures even when we asked Codex to interrupt.
  const interruptError = activeCycle?.turnId === String(turn?.id ?? '') ? activeCycle.interruptError : undefined
  // A failed turn can leave a refusal in context for later turns. Its revert point still matters.
  if (status === 'interrupted') return interruptedTurnOutcome(interruptError, _meta)
  // A reply delivery failure belongs to its tool row (turn-identity contract C6).
  if (status === 'completed') return { stopReason: 'end_turn', ...(_meta ? { _meta } : {}) }
  // A failed turn stays in history and carries its revert point.
  return { stopReason: 'error', ...(_meta ? { _meta } : {}), error: { code: -32603,
    message: status === 'failed' ? String(turn?.error?.message ?? 'local Codex turn failed')
      : `unexpected local Codex turn status: ${status}`,
    data: turn?.error ? withCodexHttpStatus(turn.error) : null } }
}
/** @param {{type?: string, server?: string, status?: string, error?: unknown, result?: {isError?: boolean} | null} | null | undefined} item */
function guguToolFailed(item) {
  return item?.type === 'mcpToolCall' && item.server === GUGU_MCP_CONFIG_KEY
    && (item.status !== 'completed' || Boolean(item.error) || item.result?.isError === true)
}
/** @param {(ThreadOpened & Pick<NativeThread, 'turns'>) | null | undefined} value */
function activeTurnIdFromThread(value) {
  const record = value?.thread && typeof value.thread === 'object' ? value.thread : value
  const turns = record?.turns
  if (!Array.isArray(turns)) return null
  for (let i = turns.length - 1; i >= 0; i -= 1) {
    const turn = turns[i]
    if (turn?.status === 'inProgress' && turn.id) return String(turn.id)
  }
  return null
}

// Codex sets isBlocking for Plan-mode questions and MCP approvals subject to the user's policy.
// A blocking request can present only non-secret choices. Leave unsupported questions unanswered.
// Codex accepts empty answers (openai/codex@a25e986323931ec54909b0cd936b612f30c8ce46,
// tui/src/app/app_server_requests.rs). Secret input also requires removing the host's raw-log capture.
/** @typedef {{label?: string, description?: string} | null} UserInputOption */
/** @typedef {{id?: string, header?: string, question?: string, isSecret?: boolean, options?: UserInputOption[]}} UserInputQuestion */
/** @param {UserInputQuestion | null | undefined} question */
// ❌ These are questions for the person. Choosing the first option, or guessing from words such as “approve”, would act without their answer.
function questionIsRenderable(question) {
  if (question?.isSecret === true) return false
  return Array.isArray(question?.options) && question.options.length > 0
}

/** The card for a request that says it is not blocking. A card takes written answers, so it needs no options.
 * @param {string} itemId @param {(UserInputQuestion | null)[]} questions */
function raiseNonBlockingQuestions(itemId, questions) {
  const rows = questions.flatMap((question) => {
    const body = String(question?.question ?? '').trim()
    if (!body || question?.isSecret === true) return []
    const header = String(question?.header ?? '').trim()
    const options = new Map()
    for (const option of question?.options ?? []) {
      const label = String(option?.label ?? '').trim()
      if (label && !options.has(label)) {
        const description = String(option?.description ?? '').trim()
        options.set(label, description ? { label, description } : { label })
      }
    }
    return [{ question: body, ...(header && header !== body ? { header } : {}), options: [...options.values()] }]
  })
  if (rows.length) raiseQuestion({ key: itemId, questions: rows })
}

/** @param {UserInputQuestion | null | undefined} question */
function questionTitle(question) {
  const header = String(question?.header ?? '').trim()
  const body = String(question?.question ?? '').trim()
  if (header && body && header !== body) return `${header} — ${body}`
  return body || header || '智能体有一个问题'
}

/** @param {string} itemId @param {UserInputQuestion & {options: UserInputOption[]}} question */
async function askHuman(itemId, question) {
  const options = question.options
  // Codex user-input options have no stable ids; use their position for this one request and
  // return the selected label exactly. Approval requests below use provider decisions instead.
  const picked = await askHumanChoice(itemId, questionTitle(question), options.map((option, index) => ({
    optionId: String(index),
    name: String(option?.label ?? '').trim() || `选项 ${index + 1}`,
    kind: 'other',
    value: option,
  })), question.id)
  if (!picked) return []
  const label = String(picked.value?.label ?? '').trim()
  return label ? [label] : []
}
/** Match the host's selection to the original option without changing the provider's value.
 * @template {{optionId: string, name: string, kind: string, value: unknown}} T
 * @param {string} itemId @param {string} title @param {T[]} options
 * @param {string} [requestKey] @param {{requireSelection?: boolean, rawInput?: unknown, subjectToolCall?: object}} [settings] */
async function askHumanChoice(
  itemId,
  title,
  options,
  requestKey = options[0]?.optionId ?? 'choice',
  { requireSelection = false, rawInput, subjectToolCall } = {},
) {
  if (options.length === 0) return null
  const outcome = await acpRequest('session/request_permission', {
    sessionId,
    title,
    subject: { type: 'tool_call', toolCall: subjectToolCall ?? { toolCallId: `${itemId}:ask:${requestKey}`, title, ...(rawInput !== undefined ? { rawInput } : {}) } },
    options: options.map(({ optionId, name, kind }) => ({ optionId, name, kind })),
  })
  if (outcome?.outcome?.outcome !== 'selected') {
    if (requireSelection) {
      throw new Error(`ACP host did not return a selected permission option (${outcome?.outcome?.outcome ?? 'unknown outcome'})`)
    }
    return null
  }
  const optionId = String(outcome.outcome.optionId ?? '')
  const selected = options.find((option) => option.optionId === optionId)
  if (!selected) throw new Error(`ACP host selected unknown permission option '${optionId}'`)
  return selected
}
/** @typedef {{action?: string} & Record<string, unknown>} NetworkAmendment */
/** @typedef {(string | {acceptWithExecpolicyAmendment?: {execpolicy_amendment: unknown}}) & {applyNetworkPolicyAmendment?: {network_policy_amendment?: NetworkAmendment}}} NativeApprovalDecision */
/** @param {unknown} decision */
function approvalDecisionKey(decision) {
  if (typeof decision === 'string') return decision
  if (!decision || typeof decision !== 'object' || Array.isArray(decision)) return ''
  return Object.keys(decision)[0] ?? ''
}

/** @param {unknown} decision */
function approvalDecisionKind(decision) {
  const key = approvalDecisionKey(decision)
  if (key === 'accept') return 'allow_once'
  if (
    key === 'acceptForSession' ||
    key === 'acceptWithExecpolicyAmendment' ||
    key === 'applyNetworkPolicyAmendment'
  ) return 'allow_always'
  if (key === 'decline' || key === 'cancel') return 'reject_once'
  return 'other'
}
/** @param {NativeApprovalDecision} decision */
function approvalDecisionName(decision) {
  const key = approvalDecisionKey(decision)
  switch (key) {
    case 'accept':
      return 'Allow once'
    case 'acceptForSession':
      return 'Allow for this session'
    case 'acceptWithExecpolicyAmendment':
      return 'Allow and do not ask again for matching commands'
    case 'applyNetworkPolicyAmendment':
      return decision?.applyNetworkPolicyAmendment?.network_policy_amendment?.action === 'deny'
        ? 'Block this host in the future'
        : 'Allow this host in the future'
    case 'decline':
      return 'Reject'
    case 'cancel':
      return 'Cancel'
    default:
      return key || 'Provider decision'
  }
}
/** @typedef {{network?: {enabled?: boolean} | null, fileSystem?: Record<string, readonly string[]> | null}} RequestedPermissions */
/** @typedef {{itemId?: RpcId, command?: unknown, reason?: unknown, grantRoot?: unknown, permissions?: RequestedPermissions | null,
 * networkApprovalContext?: {host?: string, protocol?: string} | null, additionalPermissions?: unknown,
 * proposedNetworkPolicyAmendments?: readonly (NetworkAmendment | null)[] | null, proposedExecpolicyAmendment?: unknown,
 * availableDecisions?: NativeApprovalDecision[] | null}} NativeApprovalParams */
/** @param {NativeApprovalParams | null | undefined} params */
function legacyCommandApprovalDecisions(params) {
  // Codex added availableDecisions after the original request shape. Keep this fallback aligned
  // with its source-level default set while using decline for the user-facing rejection path.
  if (params?.networkApprovalContext) {
    /** @type {NativeApprovalDecision[]} */ const decisions = ['accept', 'acceptForSession']
    const amendment = params.proposedNetworkPolicyAmendments?.find(
      (item) => item?.action === 'allow',
    )
    if (amendment) decisions.push({ applyNetworkPolicyAmendment: { network_policy_amendment: amendment } })
    decisions.push('decline')
    return decisions
  }
  if (params?.additionalPermissions) return ['accept', 'decline']
  /** @type {NativeApprovalDecision[]} */ const decisions = ['accept']
  if (params?.proposedExecpolicyAmendment) {
    decisions.push({ acceptWithExecpolicyAmendment: { execpolicy_amendment: params.proposedExecpolicyAmendment } })
  }
  decisions.push('decline')
  return decisions
}
/** @param {string} method @param {NativeApprovalParams | null | undefined} params */
function approvalChoices(method, params) {
  let decisions
  if (Array.isArray(params?.availableDecisions)) {
    decisions = params.availableDecisions
  } else if (method === 'item/fileChange/requestApproval') {
    decisions = ['accept', 'acceptForSession', 'decline']
  } else {
    decisions = legacyCommandApprovalDecisions(params)
  }
  return decisions.map((decision, index) => ({
    optionId: `codex-decision-${index}`,
    name: approvalDecisionName(decision),
    kind: approvalDecisionKind(decision),
    value: decision,
  }))
}
/** @param {NativeApprovalParams | null | undefined} params */
function commandApprovalTitle(params) {
  const command = String(params?.command ?? '').trim()
  if (command) return command
  const context = params?.networkApprovalContext
  if (context?.host) return `${String(context.protocol ?? 'network').toUpperCase()} ${context.host}`
  return String(params?.reason ?? '').trim() || 'Command execution'
}
/** @param {NativeApprovalParams | null | undefined} params */
function fileApprovalTitle(params) {
  const root = String(params?.grantRoot ?? '').trim()
  if (root) return `Write files under ${root}`
  return String(params?.reason ?? '').trim() || 'Apply file changes'
}
/** @param {RequestedPermissions | null | undefined} permissions */
function permissionSummary(permissions) {
  const parts = []
  if (permissions?.network?.enabled === true) parts.push('network access')
  const fileSystem = permissions?.fileSystem
  for (const mode of ['read', 'write']) {
    const paths = Array.isArray(fileSystem?.[mode]) ? fileSystem[mode] : []
    if (paths.length > 0) parts.push(`${mode} ${paths.join(', ')}`)
  }
  return parts.join('; ') || 'the requested permissions'
}
/** @param {NativeApprovalParams | null | undefined} params */
function permissionApprovalTitle(params) {
  const reason = String(params?.reason ?? '').trim()
  const summary = permissionSummary(params?.permissions)
  return reason ? `${reason} (${summary})` : `Grant ${summary}`
}

function permissionChoices() {
  return [
    { optionId: 'codex-permission-turn', name: 'Allow for this turn', kind: 'allow_once', value: 'turn' },
    { optionId: 'codex-permission-session', name: 'Allow for this session', kind: 'allow_always', value: 'session' },
    { optionId: 'codex-permission-deny', name: 'Reject', kind: 'reject_once', value: 'deny' },
  ]
}

function deniedPermissionResult() {
  return { permissions: {}, scope: 'turn', strictAutoReview: false }
}
/** @param {string} method @param {string} itemId @param {unknown} params @param {unknown} error */
function approvalRequestDiagnostic(method, itemId, params, error) {
  let paramsSummary
  try {
    paramsSummary = JSON.stringify(params)
  } catch {
    paramsSummary = '<params could not be serialized>'
  }
  if (paramsSummary.length > 2_000) paramsSummary = `${paramsSummary.slice(0, 2_000)}...`
  const reason = String(error?.message ?? error ?? 'unknown approval failure')
  return `[Gugu] ${method} approval could not be delivered (item ${itemId}); params=${paramsSummary}; error=${reason}`
}
/** @param {Pick<RpcFrame, 'id'>} message @param {string} method @param {string} itemId @param {unknown} params @param {unknown} error */
function failApprovalLoud(message, method, itemId, params, error) {
  const diagnostic = approvalRequestDiagnostic(method, itemId, params, error)
  let paramsSummary
  try {
    paramsSummary = JSON.stringify(params)
  } catch {
    paramsSummary = '<params could not be serialized>'
  }
  if (paramsSummary.length > 2_000) paramsSummary = `${paramsSummary.slice(0, 2_000)}...`
  process.stderr.write(`[codex-app-server-acp] ${diagnostic}\n`)
  try {
    if (sessionId) {
      sessionUpdate({
        sessionUpdate: 'agent_message_chunk',
        messageId: `approval-error:${itemId}`,
        content: { type: 'text', text: diagnostic },
      })
    }
  } catch (notifyError) {
    process.stderr.write(
      `[codex-app-server-acp] approval failure notification failed: ${notifyError?.message ?? notifyError}\n`,
    )
  }
  try {
    appWrite({
      id: message.id,
      error: {
        code: -32603,
        message: diagnostic,
        data: { method, itemId, paramsSummary },
      },
    })
  } catch (responseError) {
    process.stderr.write(
      `[codex-app-server-acp] ${method} error response ${itemId} failed: ${responseError?.message ?? responseError}\n`,
    )
  }
}

/**
 * @typedef {{
 *   requestedSchema?: {type?: string, properties?: unknown} | null,
 *   itemId?: RpcId, serverName?: string, message?: string, toolName?: string, tool?: string,
 *   tool_params?: unknown, toolParams?: unknown, choices?: unknown, availableChoices?: unknown,
 *   _meta?: {tool_name?: string, toolName?: string, tool_params?: unknown, codex_approval_kind?: string, choices?: unknown},
 * }} McpElicitation
 */
/** @param {McpElicitation} params */
function guguMcpToolElicitationCanAutoAccept(params) {
  if (String(params?.serverName ?? '') !== GUGU_MCP_CONFIG_KEY) return false
  if (!isMcpToolCallApproval(params)) return false
  return mcpElicitationHasEmptyObjectSchema(params)
}

/** @param {McpElicitation} params */
function mcpElicitationHasEmptyObjectSchema(params) {
  const schema = params?.requestedSchema
  const properties = schema?.properties
  return schema?.type === 'object'
    && properties
    && typeof properties === 'object'
    && !Array.isArray(properties)
    && Object.keys(properties).length === 0
}

/** @param {McpElicitation} params */
function mcpElicitationCanUseApprovalBand(params) {
  const schema = params?.requestedSchema
  return schema == null || mcpElicitationHasEmptyObjectSchema(params)
}

/** @param {unknown} value */
function jsonSummary(value, maxLength = 1_200) {
  let summary
  try {
    summary = JSON.stringify(value)
  } catch {
    summary = '<could not serialize>'
  }
  if (!summary) summary = '<none>'
  return summary.length > maxLength ? `${summary.slice(0, maxLength)}...` : summary
}

/** @param {McpElicitation} params */
function mcpElicitationToolName(params) {
  const explicit = [
    params?.toolName,
    params?.tool,
    params?._meta?.tool_name,
    params?._meta?.toolName,
  ].find((value) => typeof value === 'string' && value.trim())
  if (explicit) return explicit.trim()
  const message = String(params?.message ?? '')
  const match = message.match(/\btool\s+["'`]([^"'`]+)["'`]/i)
  return match?.[1]?.trim() || 'MCP tool'
}

/** @param {McpElicitation} params */
function mcpElicitationToolParams(params) {
  return params?._meta?.tool_params ?? params?.tool_params ?? params?.toolParams ?? {}
}

/** @param {McpElicitation} params */
function isMcpToolCallApproval(params) {
  return params?._meta?.codex_approval_kind === 'mcp_tool_call'
}

/** @param {McpElicitation} params */
function mcpElicitationTitle(params) {
  const server = String(params?.serverName ?? '').trim() || 'unknown server'
  const tool = mcpElicitationToolName(params)
  // A tool-call approval carries no item id, so it is named the way `itemTool` names its row; its parameters ride as rawInput.
  if (isMcpToolCallApproval(params)) return `mcp__${server}__${tool}`
  const message = String(params?.message ?? '').trim()
  const parts = [`MCP request from ${server}: ${tool}`]
  if (message) parts.push(message)
  parts.push(`Parameters: ${jsonSummary(mcpElicitationToolParams(params))}`)
  return parts.join(' | ')
}

/** @param {McpElicitation} params */
function mcpElicitationActions(params) {
  const supplied = params?.choices ?? params?.availableChoices ?? params?._meta?.choices
  if (Array.isArray(supplied)) {
    const actions = supplied
      .map((choice) => typeof choice === 'string' ? choice : choice?.action ?? choice?.value)
      .filter((action) => action === 'accept' || action === 'decline' || action === 'cancel')
    if (actions.length > 0) return [...new Set(actions)]
  }
  // Codex supplies these three actions by default.
  return ['accept', 'decline', 'cancel']
}

/** @param {McpElicitation} params */
function mcpElicitationChoices(params) {
  return mcpElicitationActions(params).map((action, index) => ({
    optionId: `codex-mcp-action-${index}`,
    name: action === 'accept' ? 'Allow' : action === 'decline' ? 'Reject' : 'Cancel',
    kind: action === 'accept' ? 'allow_once' : 'reject_once',
    value: action,
  }))
}
/** @param {RpcFrame & {params?: McpElicitation | null}} message */
async function answerMcpElicitation(message) {
  const params = message.params ?? {}
  if (guguMcpToolElicitationCanAutoAccept(params)) {
    appWrite({ id: message.id, result: { action: 'accept', content: {} } })
    return
  }
  const itemId = String(params.itemId ?? message.id)
  try {
    if (!mcpElicitationCanUseApprovalBand(params)) {
      throw new Error('MCP elicitation schema requires fields that the permission band cannot render')
    }
    const selected = await askHumanChoice(
      itemId,
      mcpElicitationTitle(params),
      mcpElicitationChoices(params),
      `mcp-elicitation:${message.id}`,
      { requireSelection: true, rawInput: isMcpToolCallApproval(params) ? mcpElicitationToolParams(params) : undefined },
    )
    const action = selected?.value
    if (action !== 'accept' && action !== 'decline' && action !== 'cancel') {
      throw new Error(`ACP host selected unknown MCP elicitation action '${String(action)}'`)
    }
    appWrite({
      id: message.id,
      result: action === 'accept' ? { action, content: {} } : { action, content: null },
    })
  } catch (error) {
    failApprovalLoud(
      message,
      'mcpServer/elicitation/request',
      itemId,
      params,
      error,
    )
  }
}
/** @param {RpcFrame & {params?: NativeApprovalParams | null}} message @param {string} method */
async function answerApproval(message, method) {
  const params = message.params ?? {}
  const itemId = String(params.itemId ?? message.id)
  const choices = method === 'item/permissions/requestApproval'
    ? permissionChoices()
    : approvalChoices(method, params)
  const title = method === 'item/commandExecution/requestApproval'
    ? commandApprovalTitle(params)
    : method === 'item/fileChange/requestApproval'
      ? fileApprovalTitle(params)
      : permissionApprovalTitle(params)
  let result
  try {
    if (choices.length === 0) {
      throw new Error(`${method} did not provide a renderable decision`)
    }
    const selected = await askHumanChoice(itemId, title, choices, `approval:${message.id}`, { subjectToolCall: { toolCallId: itemId } })
    if (method === 'item/permissions/requestApproval') {
      result = deniedPermissionResult()
      if (selected?.value === 'turn' || selected?.value === 'session') {
        result = {
          permissions: params.permissions ?? {},
          scope: selected.value,
          strictAutoReview: false,
        }
      }
    } else {
      result = { decision: selected?.value == null ? 'decline' : selected.value }
    }
  } catch (error) {
    // A delivery error means the request never reached the person. A decline would falsely attribute it to them.
    // Surface delivery failures distinctly from a person's decision.
    failApprovalLoud(message, method, itemId, params, error)
    return
  }
  try {
    appWrite({ id: message.id, result })
  } catch (error) {
    process.stderr.write(
      `[codex-app-server-acp] ${method} response ${itemId} failed: ${error?.message ?? error}\n`,
    )
  }
}
/** @typedef {{itemId?: RpcId, isBlocking?: boolean, questions?: (UserInputQuestion | null)[] | null}} NativeUserInputParams */
/** @param {RpcFrame & {params?: NativeUserInputParams | null}} message */
async function answerUserInput(message) {
  const itemId = String(message.params?.itemId ?? '')
  // Codex defaults to blocking (protocol/src/request_user_input.rs).
  const isBlocking = message.params?.isBlocking !== false
  // "Ask, then keep working": Codex still holds the tool call until it is replied to, so reply at once with no answers,
  // and raise the card whose answer arrives later.
  if (!isBlocking) raiseNonBlockingQuestions(itemId, message.params?.questions ?? [])
  /** @type {Record<string, {answers: Awaited<ReturnType<typeof askHuman>>}>} */
  const answers = {}
  for (const question of message.params?.questions ?? []) {
    const id = String(question?.id ?? '').trim()
    if (!id) continue
    if (!isBlocking || !questionIsRenderable(question)) {
      // ❌ If the prompt could not be rendered, the person had no chance to answer. Return no answer rather than inventing one.
      answers[id] = { answers: [] }
      continue
    }
    try {
      answers[id] = { answers: await askHuman(itemId, { ...question, id }) }
    } catch (error) {
      process.stderr.write(
        `[codex-app-server-acp] requestUserInput ${id} unanswered: ${error?.message ?? error}\n`,
      )
      // Cancellation or disconnection is also an unanswered question.
      answers[id] = { answers: [] }
    }
  }
  try {
    appWrite({ id: message.id, result: { answers } })
  } catch (error) {
    process.stderr.write(
      `[codex-app-server-acp] requestUserInput reply failed: ${error?.message ?? error}\n`,
    )
  }
}
/** @param {RpcFrame & {params?: (McpElicitation & NativeApprovalParams & NativeUserInputParams & {previousAccountId?: string | null}) | null}} message */
function handleAppRequest(message) {
  const method = String(message.method ?? '')
  if (method === 'account/chatgptAuthTokens/refresh' && nativeAuthRefresh) {
    void nativeAuthRefresh(message.params ?? {}).then(
      result => appWrite({ id: message.id, result }),
      error => appWrite({ id: message.id, error: { code: -32000, message: error instanceof Error ? error.message : 'Codex native sign-in unavailable; run codex login' } }),
    )
    return
  }
  if (method === 'mcpServer/elicitation/request') {
    void answerMcpElicitation(message)
    return
  }
  if (
    method === 'item/commandExecution/requestApproval' ||
    method === 'item/fileChange/requestApproval' ||
    method === 'item/permissions/requestApproval'
  ) {
    void answerApproval(message, method)
    return
  }
  if (method === 'item/tool/requestUserInput') {
    void answerUserInput(message)
    return
  }
  appWrite({
    id: message.id,
    error: { code: -32601, message: `Gugu does not handle app-server request ${method}` },
  })
}

/** @param {string} line */
function onAppLine(line) {
  let message
  try {
    message = JSON.parse(line)
  } catch {
    failProtocol(jsonlParseError('Codex app-server stdout', line))
    return
  }
  if (message.id !== undefined && (message.result !== undefined || message.error !== undefined)) {
    const pending = appPending.get(message.id)
    if (!pending) return
    appPending.delete(message.id)
    if (message.error !== undefined) {
      /** @type {Error & RpcError} */
      const error = new Error(String(message.error?.message ?? 'Codex app-server error'))
      error.code = message.error?.code
      error.data = message.error?.data
      pending.reject(error)
    } else pending.resolve(message.result)
    return
  }
  if (message.id !== undefined && message.method) handleAppRequest(message)
  else if (message.method) onAppNotification(message)
}

const MCP_STATUS_TIMEOUT = Symbol('mcp status timeout')
/** @type {WeakMap<NativeChild, Map<string, Promise<NativeRpc['mcpServerStatus/list'][1] | typeof MCP_STATUS_TIMEOUT>>>} */
const mcpStatusReads = new WeakMap()

/** @param {NativeChild} native @param {string} threadId */
function sharedCodexMcpStatus(native, threadId) {
  let reads = mcpStatusReads.get(native)
  if (!reads) { reads = new Map(); mcpStatusReads.set(native, reads) }
  const existing = reads.get(threadId)
  if (existing) return existing

  // The caller's deadline does not cancel the app-server scan. Keep one bounded answer for all opens
  // until the native request settles or its process exits. Do not add waiters to a hung scan after timeout.
  const request = appRequest('mcpServerStatus/list', { threadId, detail: 'toolsAndAuthOnly', limit: 128 }, null)
  /** @type {NodeJS.Timeout | undefined} */ let timer
  const deadline = new Promise(resolve => {
    timer = setTimeout(() => resolve(MCP_STATUS_TIMEOUT), 2200)
    timer.unref?.()
  })
  const finished = () => { clearTimeout(timer); reads.delete(threadId) }
  void request.then(finished, finished)
  const bounded = Promise.race([request, /** @type {Promise<typeof MCP_STATUS_TIMEOUT>} */ (deadline)])
  reads.set(threadId, bounded)
  return bounded
}

/** @param {RpcId} id @param {{sessionId?: string}} params */
async function readReadyCodexMcpStatus(id, params) {
  // A status read must never start a native process or load/resume a thread.
  const threadId = sessionId
  const native = app
  if (!established || !native?.stdin.writable || !threadId || params.sessionId !== threadId) {
    return respond(id, { kind: 'not-running' })
  }
  try {
    const reply = await sharedCodexMcpStatus(native, threadId)
    if (!established || native !== app || threadId !== sessionId) return respond(id, { kind: 'not-running' })
    if (reply === MCP_STATUS_TIMEOUT) return respond(id, { kind: 'timeout' })
    if (!Array.isArray(reply?.data)) return respond(id, { kind: 'unavailable' })
    const servers = reply.data.slice(0, 128).flatMap(server =>
      typeof server?.name === 'string' && server.name.length > 0 && server.name.length <= 256
        ? [{ name: server.name, runtimeStatus: server.runtimeStatus ?? null, authStatus: server.authStatus ?? null }] : [])
    return respond(id, { kind: 'ready', servers, truncated: !!reply.nextCursor || servers.length < reply.data.length })
  } catch (error) {
    const code = /** @type {{code?: unknown}|null} */ (error)?.code
    return respond(id, { kind: code === -32601 ? 'unsupported' : codexStartupKind(error) === 'timeout' ? 'timeout' : 'unavailable' })
  }
}

async function handleAcpRequest(message) {
  const id = message.id
  const method = String(message.method ?? '')
  const params = message.params ?? {}
  auditAcpRequest(method, params)
  if (method === 'initialize') {
    respond(id, {
      protocolVersion: 2,
      capabilities: { session: { prompt: { image: {} }, mcp: { http: {} }, fork: {} } },
      _meta: { steering: { supported: true } },
      info: { name: 'codex-app-server', version: 'local' },
    })
    return
  }
  if (method === '_session/mcp_status') return readReadyCodexMcpStatus(id, params)
  if (method === '_session/revert') return revertAcpSession(id, params)
  if (method === 'session/fork') return forkAcpSession(id, params)
  if (method === '_session/async_task/stop') return stopAcpBackgroundTask(id, params)
  if (method === 'session/list') return listAcpSessions(id, params)
  if (method === 'session/close') return closeAcpSession(id, params)
  if (method === 'session/new') return newAcpSession(id, params)
  if (method === 'session/resume') return resumeAcpSession(id, params)
  if (method === '_session/steering') return steerAcpSession(id, params)
  if (method === 'session/prompt') return promptAcpSession(id, params)
  if (method === 'session/set_config_option') return setAcpConfigOption(id, params)
  respond(id, null, { code: -32601, message: `unsupported ACP method: ${method}` })
}

/** @param {RpcId} id @param {{sessionId?: string, before?: unknown, restoreFiles?: unknown}} params */
async function revertAcpSession(id, params) {
  if (!established || params.sessionId !== sessionId || typeof params.before !== 'string' || !params.before) {
    throw new Error('Invalid conversation revert target')
  }
  if (!historyCanRevert) throw new Error('Conversation revert requires persisted paginated Codex history')
  // `thread/revert` "does not revert local file changes": its points never offer files, so a restore is a client bug.
  if (params.restoreFiles) throw new Error('Codex cannot restore files on revert')
  if (revertingHistory || activeCycle || runningCommands.size) {
    throw new Error('Wait for current work to finish before reverting')
  }
  revertingHistory = true
  try {
    const result = await appRequest('thread/revert', { threadId: sessionId, beforeTurnId: params.before })
    if (result?.thread?.id !== sessionId) throw new Error('Codex revert changed the thread ID')
    loadGeneration += 1
    respond(id, { sessionId })
  } finally { revertingHistory = false }
}

/** @typedef {Pick<NewSessionRequest, 'cwd' | 'additionalDirectories'> & {mcpServers?: McpServers}
 * & NonNullable<Parameters<typeof developerInstructionsFrom>[0]> & NonNullable<Parameters<typeof codexThreadPermissionFrom>[0]>} OpenAcpSession */
/** @param {RpcId} id @param {OpenAcpSession & {sessionId: string, _meta?: {gugu?: {ephemeralFork?: boolean, forkKeepsAgent?: boolean}}}} params */
async function forkAcpSession(id, params) {
  await startApp(params.mcpServers)
  await requireCodexAccount()
  const requestedPermission = codexThreadPermissionFrom(params)
  // Side-chat forks are ephemeral by default. The host passes false for a fork that can reopen.
  const ephemeralFork = params?._meta?.gugu?.ephemeralFork !== false
  // A billing-route fork keeps the agent and injects readable history into a new thread. See @@@route-switch-history.
  // ❌ thread/fork would carry sealed reasoning from the previous account, which cannot be opened on the new route.
  const keepsAgent = params?._meta?.gugu?.forkKeepsAgent === true
  let forked
  if (keepsAgent) {
    const history = await routeSwitchHistory(appRequest, params.sessionId)
    forked = await startThread(nativeThreadStartOptions(params, requestedPermission))
    recordOpenedSession(forked, 'start')
    if (history.items.length) await appRequest('thread/inject_items', { threadId: sessionId, items: history.items })
    // 压缩摘要带不过去时,人也要知道:等宿主接回这条新线程(session/resume)之后在会话里报一行。
    routeSwitchNoticeFor = history.sealedSummaryDropped ? sessionId : null
  } else {
    forked = await appRequest('thread/fork', {
      threadId: params.sessionId,
      ephemeral: ephemeralFork,
      excludeTurns: true,
      ...nativeThreadStartOptions(params, null),
    })
    recordOpenedSession(forked, 'fork')
    // @@@fork-identity Codex ignores fork instructions (#19045). Append the new identity only for a persistent fork.
    if (!ephemeralFork) {
      await appRequest('thread/inject_items', {
        threadId: sessionId,
        items: codexForkHandoffItems(developerInstructionsFrom(params).developerInstructions),
      })
    }
  }
  if (requestedPermission) await applyRequestedPermission(requestedPermission)
  return replyOpenedSession(id, forked, params, requestedPermission)
}

/** @param {OpenAcpSession} params @param {ReturnType<typeof codexThreadPermissionFrom>} requestedPermission */
function nativeThreadStartOptions(params, requestedPermission) {
  return {
    cwd: params.cwd,
    ...(appServerThreadConfig ? { config: appServerThreadConfig } : {}),
    ...(requestedPermission ? requestedPermission.threadStart : {}),
    ...developerInstructionsFrom(params),
  }
}

/** @param {ThreadOpened} opened @param {'start' | 'resume' | 'fork'} operation @param {{sessionId?: string | null}} [requested] */
function recordOpenedSession(opened, operation, requested) {
  sessionId = String(opened?.thread?.id ?? requested?.sessionId ?? '')
  if (!sessionId) throw new Error(`local Codex thread/${operation} returned no thread id`)
  openedServiceTier = opened?.serviceTier
}

/** @param {NonNullable<ReturnType<typeof codexThreadPermissionFrom>>} permission */
function applyRequestedPermission(permission) {
  return appRequest('thread/settings/update', {
    threadId: sessionId,
    permissions: permission.profile,
    approvalsReviewer: permission.threadStart.approvalsReviewer,
    approvalPolicy: permission.threadStart.approvalPolicy,
  })
}

/** @param {ThreadOpened} opened */
function markThreadEstablished(opened) {
  historyCanRevert = opened?.thread?.historyMode === 'paginated' && !opened?.thread?.ephemeral
  established = true
}

/** @param {ThreadOpened} opened */
function nativeRecordMeta(opened) {
  const path = opened?.thread?.path
  return typeof path === 'string' && path ? { guguTranscript: { providerSessionId: sessionId, path: plainCodexPath(path) } } : {}
}

/** @param {ThreadOpened} opened */
function currentThreadProfile(opened) {
  return opened?.activePermissionProfile ?? opened?.thread?.activePermissionProfile
}

/** @param {ReturnType<typeof codexThreadPermissionFrom>} requestedPermission @param {Awaited<ReturnType<typeof probePermissionModes>>} modes @param {PermissionProfile} activePermissionProfile */
function threadSelectedProfile(requestedPermission, modes, activePermissionProfile) {
  return requestedPermission?.mode ?? modes?.selected ?? permissionProfileId(activePermissionProfile)
}

/** @param {RpcId} id @param {ThreadOpened} opened @param {Pick<OpenAcpSession, 'cwd' | 'additionalDirectories'>} params
 * @param {ReturnType<typeof codexThreadPermissionFrom>} requestedPermission
 */
async function replyOpenedSession(id, opened, params, requestedPermission, includeInitialCommands = false) {
  // A fork is a side conversation with its own slash menu. Publishing only for new conversations left those menus empty.
  markThreadEstablished(opened)
  const activeProfile = currentThreadProfile(opened)
  const modes = await probePermissionModes(params.cwd, activeProfile)
  selectedPermissionProfile = threadSelectedProfile(requestedPermission, modes, activeProfile)
  const responseModes = permissionModesWithRequestedProfile(modes, requestedPermission?.mode)
  // ⚠️ The effective model and reasoningEffort are top-level response fields. result.thread lacks both. Updates use effort, not reasoningEffort.
  selectedModel = String(opened?.model ?? '').trim() || null
  selectedEffort = String(opened?.reasoningEffort ?? '').trim() || null
  const models = await modelCatalogOnce()
  respond(id, {
    sessionId,
    _meta: nativeRecordMeta(opened),
    ...(includeInitialCommands ? { availableCommands: CODEX_OWN_COMMANDS } : {}),
    configOptions: threadConfigOptions(opened?.configOptions, responseModes, selectedModel, selectedEffort, models),
  })
  // Command updates use the session ID, so publish them after the opening reply.
  void publishAvailableCommands(params.cwd, params.additionalDirectories)
}

/** @param {RpcId} id @param {{sessionId?: string, asyncTaskId?: string}} params */
async function stopAcpBackgroundTask(id, params) {
  const command = params.sessionId === sessionId && [...runningCommands.values()]
    .find((entry) => entry.turnId === null && entry.processId === params.asyncTaskId)
  respond(id, command ? await terminateCommand(command.processId) : { stopped: false })
}

/** @param {RpcId} id @param {NativePage} params */
async function listAcpSessions(id, params) {
  const page = await readSessionList({ cursor: params.cursor ?? null })
  respond(id, { sessions: (page.data ?? []).map(thread => ({ sessionId: thread.id, cwd: thread.cwd,
    ...(thread.name || thread.preview ? { title: thread.name || thread.preview } : {}),
    ...(thread.updatedAt ? { updatedAt: new Date(thread.updatedAt * 1000).toISOString() } : {}) })),
    ...(page.nextCursor ? { nextCursor: page.nextCursor } : {}) })
}

/** @param {RpcId} id @param {CloseSessionRequest} params */
function closeAcpSession(id, params) {
  const requestedSessionId = String(params.sessionId ?? '')
  if (!sessionId || requestedSessionId !== sessionId) {
    respond(id, null, {
      code: -32602,
      message: `cannot close Codex session ${requestedSessionId || '(missing)'}; adapter owns ${sessionId || '(none)'}`,
    })
    return
  }
  // The ACP runtime releases this adapter's exclusive process lease after this response.
  // Process teardown closes the app-server; do not resume/rejoin/unsubscribe another thread here.
  respond(id, {})
}

/** @param {RpcId} id @param {OpenAcpSession} params */
async function newAcpSession(id, params) {
  await startApp(params.mcpServers)
  await requireCodexAccount()
  const requestedPermission = codexThreadPermissionFrom(params)
  const started = await startThread(nativeThreadStartOptions(params, requestedPermission))
  recordOpenedSession(started, 'start')
  return replyOpenedSession(id, started, params, requestedPermission, true)
}

/** @param {RpcId} id @param {OpenAcpSession & {sessionId: string}} params */
async function resumeAcpSession(id, params) {
  /** Reject unsupported replay cursors before resuming (#980). @type {{replay?: boolean, error?: RpcError}} */
  const replayRequest = resumeReplayRequest(params)
  if (replayRequest.error) {
    respond(id, undefined, replayRequest.error)
    return
  }
  const generation = ++loadGeneration
  const loadStartedAt = Date.now()
  await startApp(params.mcpServers)
  await requireCodexAccount()
  const requestedPermission = codexThreadPermissionFrom(params)
  // Codex resumes with the provider key saved in the rollout. Managed routes configure
  // the shared key (and the old custom key) with the active endpoint and credentials.
  // The host sends a history-preserving fork for switches that cannot resume safely.
  const resumed = await appRequest('thread/resume', {
    excludeTurns: true,
    threadId: params.sessionId,
    // 同 session/new:档位由 argv 单一决定。重开一个会话不该把它悄悄提到全权。
    ...nativeThreadStartOptions(params, null),
  }, null) // A live resume stays restoring; EOF, protocol failure or host cancellation ends it.
  recordOpenedSession(resumed, 'resume', params)
  if (requestedPermission) await applyRequestedPermission(requestedPermission)
  markThreadEstablished(resumed)
  // ACP v2 without replayFrom and legacy _meta.history.replay=false leave history to the host (#980).
  // Finish replay before the host leaves its replay phase at the load reply. Count time spent in thread/resume.
  // Replay before responding: the host leaves replay mode as soon as it sees the load reply. Resume time is part of the same budget.
  const replayDeadline = Math.min(
    Date.now() + REPLAY_BUDGET_MS,
    loadStartedAt + SESSION_LOAD_SOFT_BUDGET_MS,
  )
  /** @type {ReplayStatus} */
  // Omitted history is a host decision. Only an attempted replay can make history unknown.
  let historyStatus = { status: 'omitted' }
  if (replayRequest.replay) {
    historyStatus = await replayHistoryWithinBudget(replayDeadline, () => replayHistory(sessionId, generation, replayDeadline))
    if (historyStatus.status === 'unknown') {
      process.stderr.write(`[codex-app-server-acp] History unknown: ${historyStatus.reason}\n`)
    }
  }
  const activePermissionProfile = currentThreadProfile(resumed)
  const modes = await probePermissionModes(params.cwd, activePermissionProfile)
  // ⚠️ Resuming returns effective model and reasoningEffort at the top level. result.thread lacks both. Updates use effort, not reasoningEffort.
  const resumedModel = String(resumed?.model ?? '').trim() || null
  let resumedEffort = String(resumed?.reasoningEffort ?? '').trim() || null
  // A timed-out load can finish replay after its retry. Keep the latest load's settings.
  // 回包照旧要发(宿主还等着这个 id),但共享状态只让当前那一代写。
  // A timed-out load may reach this write after its retry. Always return its RPC reply, but an old generation cannot overwrite the current state.
  if (generation === loadGeneration) {
    selectedModel = resumedModel
    selectedEffort = resumedEffort
    // Keep the profile reported on resume if discovery fails. An absent profile stays null.
    selectedPermissionProfile = threadSelectedProfile(requestedPermission, modes, activePermissionProfile)
  }
  const responseModes = permissionModesWithRequestedProfile(modes, requestedPermission?.mode)
  const models = await modelCatalogOnce()
  if (generation === loadGeneration && resumedModel && resumedEffort && models.find((model) => model.id === resumedModel)?.efforts.length === 0) {
    await dropEffort(sessionId, resumedModel)
    resumedEffort = null
  }
  const resumedTurnId = activeTurnIdFromThread(resumed)
  if (resumedTurnId) beginCycle(resumedTurnId)
  sessionUpdate({ sessionUpdate: 'state_update', state: resumedTurnId ? 'running' : 'idle' })
  const configOptions = threadConfigOptions(resumed?.configOptions, responseModes, resumedModel, resumedEffort, models)
  replyWithResumedHistory(id, { _meta: nativeRecordMeta(resumed), configOptions }, historyStatus)
  if (routeSwitchNoticeFor === sessionId) {
    routeSwitchNoticeFor = null
    sessionUpdate({ sessionUpdate: 'notice', severity: 'warning', title: ROUTE_SWITCH_SUMMARY_NOTICE })
  }
  // 重开的会话同样要报 —— 只在 new 里推的话,回到旧会话面板就是空的
  // (opencode 的 anomalyco#18819 正是这个形状,❌ 别自己再造一个)。
  void publishAvailableCommands(params.cwd, params.additionalDirectories)
}

/** @typedef {Awaited<ReturnType<typeof replayHistoryWithinBudget>> | {status: 'omitted'}} ReplayStatus */
/** @param {RpcId} id @param {{_meta: ReturnType<typeof nativeRecordMeta>, configOptions: ConfigOptions}} setup @param {ReplayStatus} historyStatus */
function replyWithResumedHistory(id, setup, historyStatus) {
  // The thread and settings did recover. Keep those facts while refusing to claim known history.
  if (historyStatus.status === 'unknown') {
    notify('session/update', { sessionId, update: { sessionUpdate: 'config_option_update', configOptions: setup.configOptions } })
  }
  respond(id, setup, historyStatus.status === 'unknown' ? historyUnknownError(sessionId, historyStatus.reason) : undefined)
}

/** @param {RpcId} id @param {Pick<PromptRequest, 'prompt'>} params */
async function steerAcpSession(id, params) {
  let outcome = 'promptRequired'
  const turnId = activeCycle?.turnId
  if (turnId) {
    try {
      await appRequest('turn/steer', { threadId: sessionId, input: promptInputItems(params.prompt),
        expectedTurnId: turnId, clientUserMessageId: `gugu-steer:${randomUUID()}` })
      outcome = 'injected'
    } catch (error) {
      if (error.code !== -32600) throw error
    }
  }
  respond(id, { outcome })
}

/** @param {readonly {type: string, text?: unknown}[] | null | undefined} prompt */
function goalCommandOfPrompt(prompt) {
  const lead = prompt?.[0]
  return lead?.type === 'text' ? parseGoalCommand(String(lead.text ?? '')) : null
}

/** @param {RpcId} id @param {Pick<PromptRequest, 'prompt'>} params */
async function promptAcpSession(id, params) {
  if (revertingHistory) throw new Error('Conversation revert is in progress')
  if (!sessionId) throw new Error('no local Codex session')
  const input = promptInputItems(params.prompt)
  // Register before the first await: a `session/cancel` that lands while native auth is being confirmed
  // (an HTTP round trip) must find this request, or the cancel is lost and the prompt still starts a turn.
  const insertion = expectPromptInsertion(id, params.prompt)
  // This input's own turn takes over: the late plain idle must not end it.
  if (!goalCommandOfPrompt(params.prompt)) forgetGoalContinuation()
  await nativeAuthSession?.ensure()
  throwIfInsertionCancelled(insertion)
  // The host puts a command in the first block and any context after it (cell `leadsWithCommand`): the goal is that block.
  const goalCommand = goalCommandOfPrompt(params.prompt)
  if (goalCommand) {
    const goal = await runGoalCommand(goalCommand, insertion)
    // Codex keeps the goal, not the line the person typed: the host journals that line (`UNRECORDED_PROMPT`).
    await receipt(id, insertion, '', { [UNRECORDED_PROMPT]: true })
    // @@@goal-command-ends - a goal command is not a turn. The host holds this input's work open until the agent
    // reports idle; Codex opens a turn of its own only for a goal left active (set, resume), and a running turn reports
    // its own idle. Anything else (show, clear, pause) ends here as a finished turn does, or the session stays working
    // with nothing for Stop to cancel and every later message waits behind it.
    if (!activeCycle && goal?.status !== 'active') sessionUpdate({ sessionUpdate: 'state_update', state: 'idle', stopReason: 'end_turn' })
    return
  }
  if (joinPromptText(params.prompt).trim() === '/compact') {
    if (activeCycle || compactInsertion) throw new Error('local Codex cannot compact while foreground work is active')
    compactInsertion = insertion
    try {
      await appRequest('thread/compact/start', { threadId: sessionId })
      // Codex records the compaction, not the line the person typed: the host journals that line, as for `/goal`.
      await receipt(id, insertion, '', { [UNRECORDED_PROMPT]: true })
    } finally {
      if (compactInsertion === insertion) compactInsertion = null
    }
    return
  }
  throwIfInsertionCancelled(insertion)
  const tier = codexTierForTurn((await modelCatalogOnce()).find((model) => model.id === selectedModel), selectedFastMode, openedServiceTier)
  const started = await appRequest('turn/start', { threadId: sessionId, input,
    serviceTierForTurn: tier, clientUserMessageId: insertion.clientId })
  const turnId = String(started?.turn?.id ?? '')
  if (!turnId) throw new Error('local Codex turn/start returned no turn id')
  if (insertion.cancelled && activeCycle?.turnId === turnId) await cancelTurn(turnId)
  throwIfInsertionCancelled(insertion)
  await receipt(id, insertion, turnId)
}

/** @param {RpcId} id @param {string} message @param {unknown} [data] */
function rejectOption(id, message, data) {
  respond(id, null, { code: -32602, message, ...(data === undefined ? {} : { data }) })
}

/** @@@codex-mode-switch — update the native thread before replying. @param {RpcId} id @param {SetSessionConfigOptionRequest} params */
async function setAcpConfigOption(id, params) {
  // @@@codex-mode-switch Without this request branch the picker listed modes, but selecting one hit -32601 and showed “Failed to change session mode”.
  if (!established) throw new Error('no local Codex session')
  if (params.type !== 'id') throw new Error('Codex config options require an id value')
  const configId = String(params.configId ?? '')

  if (configId === 'fast') return setAcpFastOption(id, params)

  // thread/settings/update silently ignores unknown fields and values. Validate model and effort locally.
  if (configId === 'model' || configId === 'effort') return setAcpModelOption(id, params, configId)

  if (configId !== 'mode') return rejectOption(id, `unsupported configId: ${configId}`)
  const wanted = String(params.value ?? '').trim()
  // Validate against the catalog for the current profile. Its loader can append that profile to the provider's list.
  const modes = await loadPermissionModes(null, selectedPermissionProfile)
  // ❌ Reject an unknown permission mode here. An omitted field leaves the setting alone; an invalid update otherwise fails away from the picker.
  if (wanted && !modes.available.some((mode) => mode.id === wanted)) {
    const offered = modes.available.map((mode) => mode.id).join(', ')
    return rejectOption(id, `unknown permission profile: ${wanted}; local Codex offers ${offered}`)
  }
  // codex app-server 的 `thread/settings/update`:给**已加载**线程排队一次 next-turn
  // 设置的部分更新,不起轮次、不加 transcript 条目(app-server README)。
  // `permissions` selects the sandbox profile; approvalPolicy must change with it.
  // ⚠️ 它只认内存里的线程(load_thread → get_thread 只查内存表),所以必须在
  //    thread/start / thread/resume 之后调用,established 那个前置判断不能去掉。
  const mode = Object.entries(CODEX_PERMISSION_MODES).find(([, profile]) => profile.id === wanted)?.[0]
  const autonomy = CODEX_AUTONOMY_BY_MODE[mode]
  await appRequest('thread/settings/update', {
    threadId: sessionId,
    permissions: OUTER_SANDBOX ? NO_CODEX_SANDBOX : mode === 'ai-review' ? CODEX_AI_REVIEW_PROFILE : wanted,
    ...(autonomy ? { approvalPolicy: approvalPolicyHere(autonomy.approvalPolicy), approvalsReviewer: autonomy.approvalsReviewer } : {}),
  })
  selectedPermissionProfile = wanted || null
  // 切权限档的回包也要带上 model / thought_level 两组 —— 只回 mode 一组,
  // 宿主的 deriveConfigGroups 会把没报的那两组读成 null,界面上模型与推理档当场消失。
  respond(id, {
    configOptions: withModelConfigOptions(
      ensurePermissionModeConfigOptions(null, selectedPermissionProfile, modes.available),
      selectedModel,
      selectedEffort,
      await modelCatalogOnce()
    ),
  })
}

/** @param {RpcId} id @param {Pick<SetSessionConfigOptionRequest, 'value'>} params */
async function setAcpFastOption(id, params) {
  const value = String(params.value ?? '')
  const models = await modelCatalogOnce()
  if (!['on', 'off'].includes(value) || !codexFastTier(models.find((model) => model.id === selectedModel))) {
    return rejectOption(id, 'Fast is not available for the current Codex model')
  }
  selectedFastMode = value === 'on'
  const modes = await probePermissionModes(null, selectedPermissionProfile)
  respond(id, { configOptions: threadConfigOptions(null, modes, selectedModel, selectedEffort, models) })
}

/** @param {RpcId} id @param {Pick<SetSessionConfigOptionRequest, 'value'>} params @param {'model' | 'effort'} configId */
async function setAcpModelOption(id, params, configId) {
  const wantedValue = String(params.value ?? '').trim()
  const models = await modelCatalogOnce()
  if (models.length === 0) {
    respond(id, null, {
      code: -32603,
      message: 'local Codex model/list is unavailable; cannot apply a model or reasoning effort',
    })
    return
  }
  if (configId === 'model') {
    if (!models.some((model) => model.id === wantedValue)) {
      const offered = models.map(model => model.id).join(', ')
      return rejectOption(id, `unknown model: ${wantedValue}; local Codex offers ${offered}`, {
        kind: 'model-unavailable', requestedValue: wantedValue,
      })
    }
    await appRequest('thread/settings/update', { threadId: sessionId, model: wantedValue })
    selectedModel = wantedValue
    // A model switch can invalidate the current effort. Pick the nearest supported value.
    // Measured effort choices differ by model (sol/terra ultra, luna max, 5.5/5.2 xhigh). The current effort can be invalid after a switch.
    const nextEfforts = models.find((model) => model.id === wantedValue)?.efforts ?? []
    if (selectedEffort && !nextEfforts.includes(selectedEffort)) {
      selectedEffort = nearestSupportedEffort(selectedEffort, nextEfforts)
      if (selectedEffort) {
        await appRequest('thread/settings/update', { threadId: sessionId, effort: selectedEffort })
      } else {
        await dropEffort(sessionId, wantedValue)
      }
    }
  } else {
    const efforts = models.find((model) => model.id === selectedModel)?.efforts ?? []
    if (!efforts.includes(wantedValue)) {
      return rejectOption(id, `unknown reasoning effort: ${wantedValue}; model ${selectedModel} offers ${efforts.join(', ')}`)
    }
    // Verified against a real rollout: settings accepts effort and silently ignores the read-side key.
    await appRequest('thread/settings/update', { threadId: sessionId, effort: wantedValue })
    selectedEffort = wantedValue
  }
  const modes = await probePermissionModes(null, selectedPermissionProfile)
  respond(id, { configOptions: threadConfigOptions(null, modes, selectedModel, selectedEffort, models) })
}

/** @param {RpcFrame & {params?: {sessionId?: string}}} message */
function handleAcpNotification(message) {
  if (message.method === 'session/cancel' && message.params?.sessionId && message.params.sessionId !== sessionId) {
    void subagents.stop(message.params.sessionId).catch((error) => process.stderr.write(`[codex-subagents] stop failed: ${error.message}\n`))
    return
  }
  if (message.method === 'session/cancel') {
    for (const entry of promptInsertions.values()) if (entry.messageId === null) {
      entry.cancelled = true
      entry.resolve({ error: 'Request cancelled before insertion', code: -32800 })
    }

    // 人撤了这一轮 => 还在等他回答的提问就地了结(落到 `answers: []`),
    // 否则那条 promise 永不 settle,codex 的 turn 会一直挂着。
    cancelAcpPending('session cancelled')
    forgetGoalContinuation()
  }
  if (message.method === 'session/cancel' && activeCycle) {
    if (activeCycle.interruptError && !isCodexKeyRefusal(activeCycle.interruptError)) return
    void cancelTurn(activeCycle.turnId).catch((error) => {
      process.stderr.write(`[codex-app-server-acp] cancel failed: ${error.message}\n`)
    })
  } else if (message.method === 'session/cancel') {
    // No native turn to interrupt, so none will report the end the host's Stop waits for: report it here (a host that
    // is not working ignores it). Without this a session held working by input that started no turn never comes back.
    sessionUpdate({ sessionUpdate: 'state_update', state: 'idle', stopReason: 'cancelled' })
  }
}

// Node's errno when the pipe to the local Codex breaks: the person sees what stopped, not the bare errno.
const PIPE_LOST = new Set(['ECONNRESET', 'EPIPE'])
const reader = createJsonlReader({ input: process.stdin, onClose: shutdown, onError: failProtocol, onLine: (line) => {
  let message
  try {
    message = JSON.parse(line)
  } catch {
    const error = jsonlParseError('ACP stdin', line)
    respond(null, null, { code: -32700, message: error.message })
    failProtocol(error)
    return
  }
  // A frame with an id and no method answers a request from the bridge.
  if (message.id !== undefined && !message.method) {
    // Replies to bridge-initiated asks have an id without a method. Dropping that frame once made askUser unable to reach a decision.
    if (!settleAcpResponse(message)) {
      process.stderr.write(`[codex-app-server-acp] unmatched ACP response id=${String(message.id)}\n`)
    }
    return
  }
  if (message.id !== undefined && message.method) {
    const run = () =>
      handleAcpRequest(message).catch((error) => {
        forgetPromptInsertion(message.id)
        respond(message.id, null, {
          code: typeof error.code === 'number' ? error.code : -32603,
          message: PIPE_LOST.has(error.code) ? `The local Codex process stopped unexpectedly (${error.message})` : error.message || String(error),
          data: error.data,
        })
      })
    // Serialize settings so concurrent model and effort changes use the same profile.
    if (message.method === 'session/set_config_option') serializeConfigOption(run)
    else void run()
  } else if (message.method) handleAcpNotification(message)
} })

let shutdownExitCode = 0
/** @param {Error} error */
function failProtocol(error) {
  tagCodexStartupFailure(error, 'protocol')
  process.stderr.write(`[codex-app-server-acp] ERROR: ${error.message}\n`)
  shutdownExitCode = 1
  rejectAppPending(error)
  shutdown()
}

function shutdown() {
  if (shuttingDown) return
  shuttingDown = true
  const probe = bundledCatalog.current()
  preparationAbort.abort()
  rejectAppPending(new Error('ACP host connection closed'))
  cancelAcpPending('ACP host connection closed')
  for (const entry of promptInsertions.values()) entry.resolve({ error: 'ACP host connection closed' })
  promptInsertions.clear()
  reader.close()
  appReader?.close()
  // Let approval handlers flush their explicit denial. The catalog probe owns a separate process
  // group: let its abort finish stopping that group before this bridge exits.
  setTimeout(async () => {
    try {
      await appServer?.stop()
      await probe
    } catch (error) {
      if (error !== preparationAbort.signal.reason) {
        process.stderr.write(`gugu codex-acp: shutdown failed: ${error.message}\n`)
        shutdownExitCode = 1
      }
    }
    process.exit(shutdownExitCode)
  }, 0)
}

process.on('SIGTERM', shutdown)
process.on('SIGINT', shutdown)
