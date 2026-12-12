import { REACTIONS } from '@gugu/core/shared/ui/reactionCatalog'
import { normalizeExpressionQuery, searchComposerEmoji } from '@gugu/core/shared/ui/stickerExpressions'
import { fluentEmojiCatalog } from '@gugu/session-chat-ui/fluent-emoji-assets'

type Choice = { emoji: string; en: string; zh: string }

const choices = new Map<string, Choice>(REACTIONS.map(item => [item.emoji, item]))
for (const { unicode: emoji, en, zh } of fluentEmojiCatalog) {
  if (!choices.has(emoji)) choices.set(emoji, { emoji, en: en ?? emoji, zh: zh ?? emoji })
}
const catalog = Array.from(choices.values())
const names = catalog.map(({ emoji, en, zh }) => [emoji, en, zh].map(normalizeExpressionQuery))

/** The composer lists the shipped catalog, plus existing system-only picks. Agent reactions retain their own shortlist. */
export function findComposerFluentEmoji(query: string): readonly Choice[] {
  const needle = normalizeExpressionQuery(query)
  if (!needle) return catalog
  const oldMatches = new Set(searchComposerEmoji(query))
  return catalog.filter(({ emoji }, index) => oldMatches.has(emoji) || names[index].some(name => name.includes(needle)))
}
