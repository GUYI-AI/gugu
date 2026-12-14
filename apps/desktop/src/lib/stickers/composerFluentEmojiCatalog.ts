import { REACTIONS } from '@gugu/core/shared/ui/reactionCatalog'
import { fluentEmojiCatalog } from '@gugu/session-chat-ui/fluent-emoji-assets'

type Choice = { emoji: string; en: string; zh: string }

const choices = new Map<string, Choice>(REACTIONS.map(item => [item.emoji, item]))
for (const { unicode: emoji, en, zh } of fluentEmojiCatalog) {
  if (!choices.has(emoji)) choices.set(emoji, { emoji, en: en ?? emoji, zh: zh ?? emoji })
}

/** The composer lists the shipped catalog, plus existing system-only picks. Agent reactions retain their own shortlist. */
export const composerFluentEmoji: readonly Choice[] = Array.from(choices.values())
