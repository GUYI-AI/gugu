import { isAuthError } from '@supabase/supabase-js'
import { safeFailureLine } from '@/session/renderer/features/sessions/gugu-reason'
import { translateSessionMessage } from '@/session/renderer/localization/locale-store'
import { codexStartupKind, isCodexProviderStartupKind } from '@gugu/core/local/codex-startup-failure.mjs'
import { sessionStartupFailureCopy } from '@/session/renderer/features/sessions/session-input-failure-copy'
import { authSessionFailureCopy } from './authSessionFailureCopy'

const CONVERSATION_FAILURES = {
  GHH01: 'groupSettings.hideHistoryRetired',
  native_conversation_publication_denied: 'nativePublication.denied',
  dm_friendship_required: 'humanDm.friendshipRequired',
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

/** The existing UI error boundary preserves the cause and removes sensitive text. */
export function messageForUser(error: unknown): string {
  const code = typeof error === 'object' && error !== null && 'code' in error && typeof error.code === 'string' ? error.code.toLowerCase() : ''
  const auth = isAuthError(error) || code.startsWith('auth_') || ['pgrst301', 'pgrst303'].includes(code)
    ? authSessionFailureCopy(error) : null
  if (auth) return auth
  const kind = codexStartupKind(error)
  if (isCodexProviderStartupKind(kind)) return sessionStartupFailureCopy({ startupReason: kind }, translateSessionMessage)
  const denial = serverDenial(error)
  return denial ? translateSessionMessage(CONVERSATION_FAILURES[denial]) : safeFailureLine(String((error as Error)?.message ?? error))
}
