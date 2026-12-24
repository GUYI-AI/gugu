import { eq } from 'drizzle-orm'
import { isAutoApproveIntent, resolveSessionPermissionMode } from '@gugu/session-core/acp'
import { db } from '@main/db/client'
import { sessions } from '@main/db/schema'
import { persistedWorkspacePath } from '@main/core/projects/utils'
import { resolveLocalAgentRunContext } from '@main/core/agents/agent-run-context'
import { claudeSandboxEnabled } from '@main/core/agents/claude-sandbox-setting'

/**
 * Engines whose sandbox state Gugu has checked: Codex in Full access runs danger-full-access, the opencode family and
 * dsh have no sandbox, and Claude's sandbox.enabled is read below. Any other engine may sandbox its commands in a way
 * Gugu cannot read (Qwen, Grok, Copilot and others), so it is refused.
 */
const SANDBOX_KNOWN = new Set(['codex', 'claude', 'opencode', 'kilocode', 'mimocode', 'dsh'])

/**
 * Why this session may not use password_run now, or null when it may. The command runs in Gugu's own process, outside
 * the engine's permission tier and sandbox, so only a session the person runs in Full access may ask, and only while
 * the engine's own sandbox is known to be off. Read from the session record (the tier the person chose, written back on every
 * change they make) when the Agent asks and again when the person allows.
 */
export async function passwordRunRefusal(sessionId: string): Promise<string | null> {
  const row = db.select().from(sessions).where(eq(sessions.id, sessionId)).get()
  if (!row || row.archivedAt) return 'This session no longer exists.'
  const tier = { permissionMode: row.config?.permissionMode, planMode: row.config?.type === 'acp' && row.config.planMode === true }
  if (!isAutoApproveIntent(tier)) {
    return `password_run is only for sessions in Full access, and this one is in ${resolveSessionPermissionMode(tier)}.`
  }
  if (!row.provider || !SANDBOX_KNOWN.has(row.provider)) {
    return `password_run is not available in ${row.provider ?? 'this'} sessions: Gugu cannot tell whether its sandbox is on, and the command would run outside it.`
  }
  if (row.provider === 'claude') {
    const cwd = row.workspaceId ? persistedWorkspacePath(row.workspaceId) : null
    if (!cwd) throw new Error(`Session ${sessionId} has no folder`)
    const run = await resolveLocalAgentRunContext('claude', { role: 'acp', startRuntime: { preflightOnly: true } })
    if (await claudeSandboxEnabled({ ...process.env, ...run.env, ...run.configRootEnv, ...run.pinnedEnv }, cwd)) {
      return 'password_run is not available while Claude Code\'s sandbox is on (sandbox.enabled in its settings): the command would run outside it.'
    }
  }
  return null
}
