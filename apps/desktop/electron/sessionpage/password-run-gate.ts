import { eq } from 'drizzle-orm'
import { isAutoApproveIntent, resolveSessionPermissionMode } from '@gugu/session-core/acp'
import { db } from '@main/db/client'
import { sessions } from '@main/db/schema'
import { readSessionOptions } from '@main/core/session-timeline/live-options'
import { permissionModeForProviderMode } from '@main/core/sessions/record-live-session-setting'

/**
 * Why this session may not use password_run now, or null when it may. The command runs in Gugu's own process, outside
 * the engine's permission tier and sandbox: the person sees the whole command and allows each run. Only a chat session they
 * run in Full access may ask, with any engine; ❌ a list of engines or a look at their sandboxes. Read when the Agent asks
 * and again when the person allows: the tier the person chose from the session record (written back on every change they
 * make), and the mode the engine reports it runs in, where it reports one (an engine that could not start in Full access
 * runs a stricter one).
 */
export async function passwordRunRefusal(sessionId: string): Promise<string | null> {
  const row = db.select().from(sessions).where(eq(sessions.id, sessionId)).get()
  if (!row || row.archivedAt) return 'This session no longer exists.'
  if (row.config?.type !== 'acp') return 'password_run is only for chat sessions, not terminal ones: the result could not reach the Agent.'
  const tier = { permissionMode: row.config?.permissionMode, planMode: row.config.planMode === true }
  if (!isAutoApproveIntent(tier)) {
    return `password_run is only for sessions in Full access, and this one is in ${resolveSessionPermissionMode(tier)}.`
  }
  const running = (await readSessionOptions(sessionId)).mode?.selected
  const engineTier = running ? permissionModeForProviderMode(row.provider, running) : null
  if (engineTier && engineTier !== 'full-access') {
    return `password_run is only for sessions in Full access, and the engine runs this one in ${engineTier}.`
  }
  return null
}
