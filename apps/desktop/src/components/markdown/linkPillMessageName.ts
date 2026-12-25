import type { TFunction } from 'i18next'
import { graphemes } from '@shared/core/search'
import type { MessageItem } from '@gugu/core/shared/types/chat'
import type { Identity } from '../../lib/displayIdentity'
import { shownMemberName } from '../../lib/memberFallbackName'
import { shownAs } from '../../lib/contactDisplayName'
import { quoteLineText } from '../chat/quoteLineText'

/** A pill sits inside running text, with no ellipsis of its own: its words stop at 24 grapheme clusters (an emoji is never split). */
const PILL_CHARS = 24

export function linkPillMessageSender(identity?: Identity, alias?: string | null): string | undefined {
  return identity && shownMemberName(shownAs(identity.display_name, alias), identity.removed_at)
}

/** A message link's name: the sender, then the message as every quote writes it in one line (quoteLineText), cut to fit a pill. */
export function linkPillMessageName(row: MessageItem, t: TFunction<'messaging'>, sender?: string): string {
  const chars = Array.from(graphemes.segment(quoteLineText(t, { id: row.id, content: row.content, gone: !!row.retracted_at }).text), ({ segment }) => segment)
  const words = chars.length > PILL_CHARS ? `${chars.slice(0, PILL_CHARS).join('')}…` : chars.join('')
  return sender ? t('linkPill.message', { sender, words }) : words
}
