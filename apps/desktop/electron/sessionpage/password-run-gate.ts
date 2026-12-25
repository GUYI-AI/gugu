import { eq } from 'drizzle-orm'
import { isAutoApproveIntent, resolveSessionPermissionMode } from '@gugu/session-core/acp'
import { db } from '@main/db/client'
import { sessions } from '@main/db/schema'
import { persistedWorkspacePath } from '@main/core/projects/utils'
import { resolveLocalAgentRunContext } from '@main/core/agents/agent-run-context'
import { claudeSandboxEnabled } from '@main/core/agents/claude-sandbox-setting'
import { readSessionOptions } from '@main/core/session-timeline/live-options'
import { permissionModeForProviderMode } from '@main/core/sessions/record-live-session-setting'

/**
 * Engines whose sandbox state Gugu has checked: Codex in Full access runs danger-full-access, OpenCode, MiMo Code and
 * dsh have no sandbox, and Claude's sandbox.enabled is read below. Any other engine may sandbox its commands in a way
 * Gugu cannot read (Kilo, Qwen, Grok, Copilot and others), so it is refused.
 */
const SANDBOX_KNOWN = new Set(['codex', 'claude', 'opencode', 'mimocode', 'dsh'])

/**
 * Why this session may not use password_run now, or null when it may. The command runs in Gugu's own process, outside
 * the engine's permission tier and sandbox, so only a chat session the person runs in Full access may ask, and only while
 * the engine's own sandbox is known to be off. Read when the Agent asks and again when the person allows: the tier the
 * person chose from the session record (written back on every change they make), and the mode the engine reports it
 * runs in, where it reports one (an engine that could not start in Full access runs a stricter one).
 */
export async function passwordRunRefusal(sessionId: string): Promise<string | null> {
  const row = db.select().from(sessions).where(eq(sessions.id, sessionId)).get()
  if (!row || row.archivedAt) return 'This session no longer exists.'
  if (row.config?.type !== 'acp') return 'password_run is only for chat sessions, not terminal ones: the result could not reach the Agent.'
  const tier = { permissionMode: row.config?.permissionMode, planMode: row.config.planMode === true }
  if (!isAutoApproveIntent(tier)) {
    return `password_run is only for sessions in Full access, and this one is in ${resolveSessionPermissionMode(tier)}.`
  }
  if (!row.provider || !SANDBOX_KNOWN.has(row.provider)) {
    return `password_run is not available in ${row.provider ?? 'this'} sessions: Gugu cannot tell whether its sandbox is on, and the command would run outside it.`
  }
  const running = (await readSessionOptions(sessionId)).mode?.selected
  const engineTier = running ? permissionModeForProviderMode(row.provider, running) : null
  if (engineTier && engineTier !== 'full-access') {
    return `password_run is only for sessions in Full access, and the engine runs this one in ${engineTier}.`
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
