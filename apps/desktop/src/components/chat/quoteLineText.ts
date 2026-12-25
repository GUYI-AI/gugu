import type { TFunction } from 'i18next'
import { composerCardPreview } from '@gugu/core/shared/ui/agentCardModels'
import { messageFileRefOf, parseAttachmentContent } from '@gugu/core/shared/ui/attachmentModels'
import { parseVoiceAttachmentContent } from '@gugu/core/shared/ui/voiceAttachmentModels'
import { widgetMessagePreview } from '@gugu/core/shared/ui/widgetModels'
import { displayAgentReferences } from '@/lib/mentionMdast'
import { firstFencedLine, markdownPlainText } from '../../lib/messages/markdownPlainText'

const CJK = '\\u3000-\\u303f\\u3400-\\u9fff\\uff00-\\uffef'
const CJK_GAP = new RegExp(`(?<=[${CJK}])\\s+(?=[${CJK}])`, 'g')

/**
 * @@@quote-line-text - a quoted message as the one line every quote shows (in a bubble, a topic's original message, the
 * draft's quote), never empty after the sender:
 * - an original that is gone (retracted, deleted, no words left) says so, one sentence for all of them, whether it is
 *   loaded or not; one whose words were not read yet (`unloaded`, a session's quote of a message it did not receive) is
 *   only named, ❌ never said to be gone;
 * - a voice message, a picture (attached, or Markdown that is only one) and a file are named by their kind (a file also
 *   by its name);
 * - a widget by its text, a composer card by its text with the card's head in the sender's place (`card`);
 * - words as plain text in one line (Markdown read, lines joined, no space between two CJK characters), and a message
 *   that is only a code block by its first line of code.
 * `words` replaces the message's own words when the quote shows something else: an excerpt, or a system notice's text.
 */
export function quoteLineText(t: TFunction<'messaging'>, quoted: { id: string; content: string | null | undefined; gone?: boolean; unloaded?: boolean; blocked?: boolean }, words?: string | null): {
  card: NonNullable<ReturnType<typeof composerCardPreview>>['type'] | null
  text: string
} {
  const gone = { card: null, text: t('quoteLine.gone') }
  const raw = quoted.content ?? ''
  if (quoted.blocked) return { card: null, text: t('safety.hidden') }
  if (quoted.gone) return gone
  if (!raw.trim()) return quoted.unloaded ? { card: null, text: t('quoteLine.unloaded') } : gone
  if (words == null) {
    if (parseVoiceAttachmentContent(raw)) return { card: null, text: t('quoteLine.voice') }
    // The quoted file is the quoted message's own: a copy in a reply names it, the message is where it lives.
    const file = parseAttachmentContent(raw, messageFileRefOf({ id: quoted.id }))
    if (file) return { card: null, text: file.kind === 'image' ? t('quoteLine.image') : t('quoteLine.file', { name: file.fileName }) }
  }
  const shown = words ?? widgetMessagePreview(raw) ?? raw
  const card = composerCardPreview(shown)
  const references = displayAgentReferences(card?.text ?? shown, (_id, label) => `@${label}`)
  const plain = (markdownPlainText(references) || firstFencedLine(references)).replace(CJK_GAP, '').replace(/\s+/g, ' ').trim()
  if (plain || card) return { card: card?.type ?? null, text: plain }
  // Markdown that is only a picture has no words, and is not gone.
  return /!\[[^\]]*\]\(/.test(references) ? { card: null, text: t('quoteLine.image') } : gone
}
