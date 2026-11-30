import { useVoiceNoteHandler } from '../assistant/useVoiceNoteHandler'
import '../assistant/assistant-onboarding.css'
import { IdeasEntry } from '@/session/renderer/features/assistant/assistant-ideas'
import { useIdeasEntryHidden } from '../../lib/assistantIdeas'
import type { ComposerChip } from './appComposerActions'

/**
 * The row above the composer of the account's own assistant chat beside its App, as the built-in page's
 * (AssistantComposerEntries): the App's capsule (its `chip` entry, run as in the 「+」) in the built-in 「灵感」 capsule
 * (IdeasEntry), hidden while a voice note records and where the person hid the built-in's on this computer (the same record,
 * by assistant). None: no row.
 */
export function AppComposerRow({ assistant, chip }: {
  assistant: { id: string; name: string }; chip: ComposerChip | null
}) {
  const chipHidden = useIdeasEntryHidden(assistant.id)
  const { recording } = useVoiceNoteHandler()
  const capsule = chip && !chipHidden && !recording ? chip : null
  if (!capsule) return null
  return (
    <div className="ta-composer-entries" data-testid="app-composer-entries">
      {/* The built-in capsule itself, carrying the App's entry (it hides itself on the same two conditions). */}
      {capsule ? <IdeasEntry assistantId={assistant.id} busy={recording} onOpen={capsule.onSelect} label={capsule.label} icon={capsule.icon} /> : null}
    </div>
  )
}
