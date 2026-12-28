// @@@2073 recent-action window — the small windowed accumulator for a host's recent tool calls: push one entry per tool
// INVOCATION, keep a rolling window, and expose the flat tool-name list and the newest action time that presence
// (`recent_actions`, `last_action_at`) carries. Pure + injectable clock so it unit-tests without a live runtime.

export interface RecentActionEntry {
  tool: string
  atMs: number
}

// 「近 5 分钟」, as the session record timeline counts it (session-core recent-actions).
const RECENT_ACTION_WINDOW_MS = 5 * 60 * 1000
// Bound the per-agent memory: a very chatty agent just keeps its newest N tool calls.
const RECENT_ACTION_MAX_ENTRIES = 60

// Append one tool invocation, dropping entries that fell out of the window, then cap the length. Returns a
// new array (never mutates the input) so callers can store the result back without aliasing surprises.
export function pushRecentAction(
  entries: readonly RecentActionEntry[],
  tool: string,
  atMs: number,
  windowMs: number = RECENT_ACTION_WINDOW_MS,
  maxEntries: number = RECENT_ACTION_MAX_ENTRIES,
): RecentActionEntry[] {
  const kept = entries.filter((e) => atMs - e.atMs <= windowMs)
  kept.push({ tool, atMs })
  return kept.length > maxEntries ? kept.slice(kept.length - maxEntries) : kept
}

// The flat tool-name list, chronological (oldest→newest), one element per invocation — exactly the shape
// `recent_actions` (text[]) stores. The latest action is the
// last element.
export function recentActionList(entries: readonly RecentActionEntry[]): string[] {
  return entries.map((e) => e.tool)
}

// ISO timestamp of the newest action, or null when the window is empty. Feeds `last_action_at`.
export function lastActionAtIso(entries: readonly RecentActionEntry[]): string | null {
  const last = entries[entries.length - 1]
  return last ? new Date(last.atMs).toISOString() : null
}
