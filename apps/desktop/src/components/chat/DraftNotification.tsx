import type { ComponentProps } from 'react'
import { sameShallow, useSelect } from '@/lib/selectStore'
import { ComposerNotificationControl } from './ComposerNotificationControl'
import { useComposerNotification } from './useComposerNotification'
import type { ComposerDelivery } from './composerAddress'
import type { ChatDraftState } from './useChatDraft'

/** This is the only toolbar item whose contents depend on the words being typed. */
export function DraftNotification({ live, planFor, input, ...control }: {
  live: ChatDraftState['live']; planFor: (text: string) => { delivery: ComposerDelivery }
  input: Omit<Parameters<typeof useComposerNotification>[0], 'plan' | 'phone' | 'userId'>
} & Omit<ComponentProps<typeof ComposerNotificationControl>, 'preview' | 'status' | 'coming'>) {
  // Keep parsing every edit (opening names and @s can change mid-word), but only subscribe to the address.
  // A new planFor also invalidates the captured roster, annotations, reply and attachments.
  const { plan } = useSelect({ subscribe: live.subscribe, get: live.read },
    text => ({ planFor, plan: planFor(text).delivery }),
    (a, b) => a.planFor === b.planFor && a.plan.route === b.plan.route && sameShallow(a.plan.named, b.plan.named)
      && sameShallow(a.plan.explicit, b.plan.explicit))
  const notification = useComposerNotification({ ...input, phone: control.phone, userId: control.userId, enabled: input.enabled && plan.canSubmit, plan })
  return <ComposerNotificationControl {...control} {...notification} />
}
