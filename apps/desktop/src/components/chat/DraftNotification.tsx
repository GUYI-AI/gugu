import type { ComponentProps } from 'react'
import { sameShallow, useSelect } from '@/lib/selectStore'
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
  // Keep parsing every edit (opening names and @s can change mid-word), but only subscribe to the address.
  // A new planFor also invalidates the captured roster, annotations, reply and attachments.
  const { plan } = useSelect({ subscribe: live.subscribe, get: live.read },
    text => ({ planFor, plan: planFor(text).delivery }),
    (a, b) => a.planFor === b.planFor && a.plan.route === b.plan.route && sameShallow(a.plan.named, b.plan.named)
      && sameShallow(a.plan.explicit, b.plan.explicit) && sameShallow(a.plan.fileIds, b.plan.fileIds))
  const editors = useReplica(composerCitedEditors, readEditors && plan.fileIds.length ? [plan.fileIds] : null)
  const fileLookupFailed = editors.state !== 'unknown' && !!editors.error
  const fileAuthors = !plan.fileIds.length || fileLookupFailed ? [] : editors.state === 'value' ? editors.value : null
  const notification = useComposerNotification({
    ...input, enabled: input.enabled && plan.canSubmit, plan,
    recipients: fileAuthors === null ? null : plan.recipients(fileAuthors), fileLookupFailed,
  })
  return <ComposerNotificationControl {...control} {...notification} />
}
