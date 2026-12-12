import { findComposerFluentEmoji } from './composerFluentEmojiCatalog'
export const RECENT_LIMIT = 24
const emojiKeys = new Set(findComposerFluentEmoji('').map(({ emoji }) => `emoji:${emoji}`))

export interface ExpressionPreferences {
  readonly recent: readonly string[]
}

export const EMPTY_EXPRESSION_PREFERENCES: ExpressionPreferences = { recent: [] }

function normalizeKeys(value: unknown): string[] {
  if (!Array.isArray(value)) return []
  return [...new Set(value.filter((key): key is string => typeof key === 'string' && emojiKeys.has(key)))].slice(0, RECENT_LIMIT)
}

const storageKey = (accountId: string) => `gugu:composer-expressions:1:${accountId}`

/** Only known catalog keys. Never store a custom image id, display name, path or query in browser preferences. */
export function readExpressionPreferences(accountId?: string | null): ExpressionPreferences {
  if (!accountId) return EMPTY_EXPRESSION_PREFERENCES
  try {
    const raw: unknown = JSON.parse(localStorage.getItem(storageKey(accountId)) ?? 'null')
    if (!raw || typeof raw !== 'object') return EMPTY_EXPRESSION_PREFERENCES
    const row = raw as Record<string, unknown>
    return { recent: normalizeKeys(row.recent) }
  } catch {
    return EMPTY_EXPRESSION_PREFERENCES
  }
}

export function writeExpressionPreferences(accountId: string | null | undefined, next: ExpressionPreferences): void {
  if (!accountId) return
  try {
    localStorage.setItem(storageKey(accountId), JSON.stringify(next))
  } catch {
    // Images/text can still be staged when persistence is unavailable. The open picker keeps the current selection.
  }
}
