import { sessionContextChoiceSchema } from '@shared/core/sessions/session-config'
import type { ReplyContinuation } from '@shared/core/agents/session-reload'
import type { IpcMainInvokeEvent } from 'electron'
import type { GuguPermissionMode } from '@gugu/session-core/acp'
import { codexStartupKind } from '@gugu/core/local/codex-startup-failure.mjs'
import { MIN_CLIENT_PROTOCOL } from '@gugu/core/cloud/serverMachineHealth'
import { requiredIpcString } from './ipc-args'

/** Desktops up to protocol 20 read `notStarted` and start the session themselves. Raising the floor past 20 fails here: delete `notStarted`. */
MIN_CLIENT_PROTOCOL satisfies 18 | 19 | 20

type ReloadBridge = Pick<typeof import('./sessionpage/emdash-main-bridge'), 'reloadEmdashSession'>

// Reload from the persisted session settings and return the backend's original error.
// #5160/#5157 A model or MCP choice that cannot change live is already persisted. Keep the original error: a shared attached adapter and a failed provider resume ask the person to take different next steps.
export function createSessionReloadHandler(loadEmdashBridge: () => ReloadBridge | null) {
  return async (_event: IpcMainInvokeEvent, input: unknown) => {
    const row = (input ?? {}) as {
      sessionId?: unknown
      reason?: unknown
      model?: unknown
      modelSource?: unknown
      effort?: unknown
      mcpDisabledServers?: unknown
      contextChoice?: unknown
      permissionMode?: unknown
      continueWith?: ReplyContinuation
    }
    const reason = row.reason === 'mcp-toggle' || row.reason === 'manual' || row.reason === 'permission-switch'
      ? row.reason : 'model-switch'
    const emdash = loadEmdashBridge()
    // ❌ An unloaded bridge cannot reload the session. Returning success would show completion with no bytes delivered.
    if (!emdash) return { ok: false, error: 'session page module is not loaded; cannot reload the session' }
    try {
      const model = typeof row.model === 'string' ? row.model.trim() : ''
      const reloaded = await emdash.reloadEmdashSession({
        sessionId: requiredIpcString(row.sessionId, 'sessionId'),
        reason,
        ...(model ? {
          model,
          // A model without its billing route is rejected by reloadEmdashSession.
          modelSource: row.modelSource === 'platform' || row.modelSource === 'own' ? row.modelSource : undefined,
        } : {}),
        // A null effort resets the model default; an absent effort preserves the current choice.
        ...(row.effort === null || typeof row.effort === 'string'
          ? { effort: typeof row.effort === 'string' ? row.effort.trim() || null : null }
          : {}),
        // An explicit empty MCP list still requests a dedicated adapter.
        ...(Array.isArray(row.mcpDisabledServers)
          ? { mcpDisabledServers: row.mcpDisabledServers.filter((v): v is string => typeof v === 'string') }
          : {}),
        // The reload path owns permission validation. Pass the requested mode through so an unknown mode fails there.
        ...(row.permissionMode !== undefined ? { permissionMode: row.permissionMode as GuguPermissionMode } : {}),
        ...(row.contextChoice !== undefined ? { contextChoice: sessionContextChoiceSchema.parse(row.contextChoice) } : {}),
        ...(row.continueWith ? { continueWith: { text: requiredIpcString(row.continueWith.text, 'continueWith.text'), messageId: requiredIpcString(row.continueWith.messageId, 'continueWith.messageId') } } : {}),
      })
      return reloaded.nativeSession === 'not-started' ? { ok: true, notStarted: true } : { ok: true }
    } catch (error) {
      const startupReason = codexStartupKind(error)
      return { ok: false, error: error instanceof Error ? error.message : String(error), ...(startupReason ? { startupReason } : {}) }
    }
  }
}
