import { useSyncExternalStore, type ComponentProps } from 'react'
import { composerCitedEditors } from '@/lib/citedFileEditors'
import { useReplica } from '@/lib/replica'
import { ComposerNotificationControl } from './ComposerNotificationControl'
import { useComposerNotification } from './useComposerNotification'
import type { ComposerDelivery } from './composerAddress'
import type { ChatDraftState } from './useChatDraft'

/** This is the only toolbar item whose contents depend on the words being typed. */
export function DraftNotification({ live, planFor, readEditors, input, ...control }: {
  live: ChatDraftState['live']; planFor: (text: string) => { delivery: ComposerDelivery }; readEditors: boolean
  input: Omit<Parameters<typeof useComposerNotification>[0], 'plan' | 'recipients' | 'fileLookupFailed'>
} & Omit<ComponentProps<typeof ComposerNotificationControl>, 'preview' | 'status'>) {
  const text = useSyncExternalStore(live.subscribe, live.read)
  const { delivery: plan } = planFor(text)
  const editors = useReplica(composerCitedEditors, readEditors && plan.fileIds.length ? [plan.fileIds] : null)
  const fileLookupFailed = editors.state !== 'unknown' && !!editors.error
  const fileAuthors = !plan.fileIds.length || fileLookupFailed ? [] : editors.state === 'value' ? editors.value : null
  const notification = useComposerNotification({
    ...input, enabled: input.enabled && plan.canSubmit, plan,
    recipients: fileAuthors === null ? null : plan.recipients(fileAuthors), fileLookupFailed,
  })
  return <ComposerNotificationControl {...control} {...notification} />
}
