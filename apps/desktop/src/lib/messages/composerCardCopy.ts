import { composerCardPreview, type ComposerCard } from '@gugu/core/shared/ui/agentCardModels'
import { i18n } from '../../i18n/runtime'

/** Each card's name (its head, a quote's head) and its one-line form (chat list, reply previews), in `messaging`. */
export const composerCardCopy = {
  task: { head: 'message.agentCard.title', line: 'message.agentCard.line' },
  schedule: { head: 'message.agentCard.schedule', line: 'message.agentCard.scheduleLine' },
  'app-install': { head: 'message.agentCard.appInstall', line: 'message.agentCard.appInstallLine' },
  question: { head: 'message.agentCard.question', line: 'message.agentCard.questionLine' },
} as const satisfies Record<ComposerCard['type'], { head: string; line: string }>

/** A card's one-line form from the card or a cut-down preview of it; anything else stays as it is. */
export function composerCardLine(preview: string): string {
  const card = composerCardPreview(preview)
  if (!card) return preview
  return i18n.t(composerCardCopy[card.type].line, { ns: 'messaging', text: card.text })
}
