import { useSyncExternalStore, type ComponentProps } from 'react'
import { activeMentionPicks } from '@/lib/mention'
import { ComposerNotificationControl } from './ComposerNotificationControl'
import { useComposerNotification } from './useComposerNotification'
import type { ChatDraftState, MentionTarget } from './useChatDraft'

/** This is the only toolbar item whose contents depend on the words being typed. */
export function DraftNotification({ live, picks, input, ...control }: {
  live: ChatDraftState['live']; picks: MentionTarget[]
  input: Omit<Parameters<typeof useComposerNotification>[0], 'text' | 'mentionIds'>
} & Omit<ComponentProps<typeof ComposerNotificationControl>, 'preview'>) {
  const text = useSyncExternalStore(live.subscribe, live.read)
  const mentionIds = activeMentionPicks(text, picks, input.mentionMembers).map(target => target.userId)
  const preview = useComposerNotification({ ...input, text, mentionIds })
  return <ComposerNotificationControl {...control} preview={preview} />
}
