import { serverNow } from '@gugu/core/shared/serverClock'
// @@@recent-action-model (#437) - pure helpers for the recent-action pop-out: aggregate the windowed

// The host freezes the windowed actions at the last reported action, so once the agent has been idle
// longer than the window the cached counts no longer reflect "近 5 分钟". Gate the counts on the
// last-activity time so a stale burst isn't shown under that label. (#437)
const RECENT_ACTIVITY_WINDOW_MS = 5 * 60 * 1000

function isRecentActivity(
  iso: string | null | undefined,
  nowMs: number = serverNow(),
  windowMs: number = RECENT_ACTIVITY_WINDOW_MS
): boolean {
  if (!iso) return false
  const t = Date.parse(iso)
  if (!Number.isFinite(t)) return false
  return nowMs - t <= windowMs
}

// @@@agent-action-tag (#791) - the current tool action = latest chronological non-empty entry, but only
// while still fresh (host freezes the window at the last action, so a long-idle agent's frozen burst must
// NOT read as "current"). Powers the group agent bar's inline text tag, e.g. "运行中 · Bash". null = nothing
// fresh to show → the tag falls back to the bare status label.
export function latestRecentAction(
  actions: readonly string[],
  lastActiveAt: string | null | undefined,
  nowMs: number = serverNow()
): string | null {
  if (!isRecentActivity(lastActiveAt, nowMs)) return null
  for (let i = actions.length - 1; i >= 0; i--) {
    if (actions[i]) return actions[i]
  }
  return null
}
