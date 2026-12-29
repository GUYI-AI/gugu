import { powerMonitor } from 'electron'

/**
 * D-31 (125 10-06): gugu's window comes in front for an agent's ask only while the person is at this computer — elsewhere
 * the same ask is on their phone's or another desktop's timeline, and this one takes no focus.
 */
export const IN_USE_IDLE_SECONDS = 60

/**
 * TEST-ONLY, env-gated (GUGU_SESSION_TEST_HOOKS=1): a rig sets `__guguConsentInUseForTest = { idleSeconds, raised: [] }` on the
 * main process over its inspector — the reading is taken from it, and a raise is recorded there instead of done: on a shared
 * machine (mac1) a raised window comes in front of whoever is using it (125 10-06). Unset in production.
 */
type InUseTestHook = { idleSeconds: number; raised: string[] }
function inUseTestHook(): InUseTestHook | null {
  if (process.env.GUGU_SESSION_TEST_HOOKS !== '1') return null
  const hook = (globalThis as { __guguConsentInUseForTest?: Partial<InUseTestHook> }).__guguConsentInUseForTest
  return hook && typeof hook.idleSeconds === 'number' && Array.isArray(hook.raised) ? (hook as InUseTestHook) : null
}

/**
 * Whether to bring the window forward for this ask now. Asked in the window's own process: an account's process cannot
 * tell whether the person is here (its idle time reads 0).
 */
export function raiseForPerson(requestId: string | undefined): boolean {
  const hook = inUseTestHook()
  if ((hook?.idleSeconds ?? powerMonitor.getSystemIdleTime()) >= IN_USE_IDLE_SECONDS) return false
  if (hook && requestId) hook.raised.push(requestId)
  return !hook
}
