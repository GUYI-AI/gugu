import { useEffect } from 'react'
import { refreshTag } from '@/lib/replica'
import { onMachineEvent } from '@renderer/lib/ipc'
import { subscriptionSignInSavedChannel } from '@shared/core/sessions/subscriptionSwitchEvents'
import { SUBSCRIPTIONS } from './subscription-queries'

/** The connection row obtains the signed-in account from its normal local auth status read. */
export function useLocalCodexSignInRefresh(machine: string | null, agentId: string) {
  useEffect(() => {
    if (machine !== null || agentId !== 'codex') return
    return onMachineEvent(null, subscriptionSignInSavedChannel, ({ providerId }) => {
      void refreshTag(SUBSCRIPTIONS, null, providerId)
    })
  }, [machine, agentId])
}
