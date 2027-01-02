import { isRateRefusal } from '@gugu/core/shared/rateRefusal'
import { DEVICE_LIMIT_REACHED_PREFIX, machineLimitMessage, machineLimitRefusalFromError } from '@gugu/core/cloud/machineLimit'
import { i18n } from '@/i18n/runtime'
import { rendererLogger } from '@/lib/log'
import { isAuthError } from '@supabase/supabase-js'
import { egressFailureKind, isConnectionFailure, safeFailureLine } from '@/session/renderer/features/sessions/gugu-reason'
import { translateSessionMessage } from '@/session/renderer/localization/locale-store'
import { codexStartupKind, isCodexProviderStartupKind } from '@gugu/core/local/codex-startup-failure.mjs'
import { sessionStartupFailureCopy } from '@/session/renderer/features/sessions/session-input-failure-copy'
import { authSessionFailureCopy } from './authSessionFailureCopy'
import { transferBudgetText } from '@/lib/files/transferBudgetText'

const CONVERSATION_FAILURES = {
  agent_detach_pending: 'session.archiveDetachPending',
  agent_restore_before_detach: 'session.archiveRestoreBeforeDetach',
  GHH01: 'groupSettings.hideHistoryRetired',
  native_conversation_publication_denied: 'nativePublication.denied',
  dm_friendship_required: 'humanDm.friendshipRequired',
  contact_blocked: 'safety.refused',
  conversation_delete_owner_required: 'conversationDelete.ownerRequired',
  conversation_dm_identity_unverified: 'conversationDelete.identityUnverified',
  conversation_agent_in_use: 'conversationDelete.agentInUse',
  conversation_assistant_in_use: 'conversationDelete.assistantInUse',
  human_group_owner_required: 'conversationDelete.groupOwnerRequired',
  human_group_required: 'conversationDelete.groupRequired',
  group_manager_required: 'conversationDelete.managerRequired',
  group_not_visible: 'conversationDelete.notVisible',
  assistant_retired: 'assistant.retired',
  queued_message_not_a_command: 'transcript.queuedNotACommand',
  permission_command_withheld: 'transcript.permissionCommandWithheld',
  agent_conversation_missing: 'agentConversation.missing',
  phone_agent_conversation_missing: 'agentConversation.missingOnPhone',
} as const
type ServerDenial = keyof typeof CONVERSATION_FAILURES
const isServerDenial = (value: unknown): value is ServerDenial => typeof value === 'string' && Object.hasOwn(CONVERSATION_FAILURES, value)

/** Recognize only the server's stable denials, including persisted attachment/IPC wrappers; null: none of them. */
export function serverDenial(error: unknown): ServerDenial | null {
  if (typeof error === 'object' && error !== null) {
    const value = error as { code?: unknown; hint?: unknown; reason?: unknown }
    const named = [value.code, value.hint, value.reason].find(isServerDenial)
    if (named) return named
  }
  const line = String((error as Error)?.message ?? error)
    .replace(/^Error invoking remote method '[^']+':\s*(?:Error:\s*)?/, '')
    .replace(/^Error:\s*/, '').split(/\r?\n/, 1)[0]!.trim()
    .replace(/^attachments\/[a-z-]+:\s*/, '')
    .replace(/^Native personal-message publication failed:\s*/, '')
  return isServerDenial(line) ? line : null
}

const diagnosticNames = new Set([
  'Error', 'TypeError', 'RangeError', 'ReferenceError', 'SyntaxError', 'URIError', 'EvalError', 'AggregateError',
  'DOMException', 'AbortError', 'TimeoutError', 'NetworkError', 'NotAllowedError', 'NotFoundError', 'InvalidStateError',
  'SecurityError', 'AuthError', 'AuthApiError', 'AuthUnknownError', 'AuthSessionMissingError', 'PostgrestError',
  'SessionpageRpcError', 'MachineUnreachableError',
])
const diagnosticCodes = new Set([
  'EACCES', 'EPERM', 'ENOENT', 'ENOTDIR', 'ENOSPC', 'EIO', 'EEXIST', 'EBUSY', 'ETIMEDOUT', 'ECONNRESET', 'ECONNREFUSED',
  'ENETUNREACH', 'EHOSTUNREACH', 'ENOTFOUND', 'EAI_AGAIN', 'ERR_NETWORK', 'ERR_CANCELED', 'ABORT_ERR',
  'host_call_timeout', 'device_offline', 'unreachable', 'timeout', 'method_not_found',
  'harness_install_failed', 'harness_runtime_missing', 'permission_denied', 'invalid_request', 'unauthenticated',
])
const stableDiagnosticCode = /^(?:(?:[0-9][0-9A-Z]|F0|HV|P0|XX)[0-9A-Z]{3}|PGRST[0-9]{3})$/

/** Keep typed diagnostics, not provider prose. Even name/code may come from a remote response. */
export function safeErrorDiagnostic(error: unknown): { name: string; code?: string } {
  if (typeof error !== 'object' || error === null) return { name: 'Error' }
  const own = Object.getOwnPropertyDescriptor(error, 'name')?.value
  const prototype = Object.getPrototypeOf(error)
  const name = own ?? (error instanceof DOMException ? error.name : prototype && Object.getOwnPropertyDescriptor(prototype, 'name')?.value)
  const code = Object.getOwnPropertyDescriptor(error, 'code')?.value
  return {
    name: typeof name === 'string' && diagnosticNames.has(name) ? name : 'Error',
    ...(typeof code === 'string' && (diagnosticCodes.has(code) || isServerDenial(code) || stableDiagnosticCode.test(code)) ? { code } : {}),
  }
}

type ErrorDisplay = { fallback: string; scope?: string }

/** A rate refusal (the notice outlet knows this sentence, `@@@one-rate-notice`) or a used-up resource. */
function serverLimitText(error: unknown): string | null | undefined {
  return isRateRefusal(error) ? i18n.t('common:toast.rateRefused') : transferBudgetText(error)
}

export function messageForUser(error: unknown, display?: ErrorDisplay): string {
  const machine = machineLimitRefusalFromError(error)
  if (machine) return machineLimitMessage(machine)
  // The server's limit sentence survives wrappers and the operation's generic fallback.
  const full = serverLimitText(error)
  if (full) return full
  // Malformed resource responses must not expose diagnostics or a private machine inventory.
  const { hint, message } = (error ?? {}) as { hint?: unknown; message?: unknown }
  const raw = typeof error === 'string' ? error : message
  if (hint === 'resource_limit' || typeof raw === 'string' && raw.includes(DEVICE_LIMIT_REACHED_PREFIX)) {
    return display?.fallback ?? translateSessionMessage('sessionError.serverRefused')
  }
  const code = typeof error === 'object' && error !== null && 'code' in error && typeof error.code === 'string' ? error.code.toLowerCase() : ''
  const auth = isAuthError(error) || code.startsWith('auth_') || ['pgrst301', 'pgrst303'].includes(code)
    ? authSessionFailureCopy(error) : null
  if (auth) return auth
  const kind = codexStartupKind(error)
  if (isCodexProviderStartupKind(kind)) return sessionStartupFailureCopy({ startupReason: kind }, translateSessionMessage)
  const denial = serverDenial(error)
  if (denial) return translateSessionMessage(CONVERSATION_FAILURES[denial])
  return transportOrFallback(error, display)
}

function transportOrFallback(error: unknown, display?: ErrorDisplay): string {
  const raw = String((error as Error)?.message ?? error)
  // PostgREST can flatten EgressError into a message. Keep only the known category, never the endpoint.
  const egress = egressFailureKind(raw)
  if (egress) {
    if (display?.scope) rendererLogger(display.scope).warn({ name: 'EgressError', kind: egress }, 'operation failed')
    return i18n.t('errors.offline', { ns: 'common' })
  }
  if (!display) return safeFailureLine(raw)

  // This opt-in keeps opaque errors out of normal UI. Never log arbitrary response text, URLs, or identifiers.
  const network = isConnectionFailure(raw)
  if (display.scope) rendererLogger(display.scope).warn({ ...safeErrorDiagnostic(error), ...(network ? { message: raw } : {}) }, 'operation failed')
  if (network) return i18n.t('errors.offline', { ns: 'common' })
  if (raw === 'Wire transport disconnected' || raw.startsWith('[session] host bridge unavailable:')) return safeFailureLine(raw)
  return display.fallback
}
