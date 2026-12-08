import { useMemo } from 'react'
import { createAccountCatchupPriority } from '../lib/account/accountCatchupPriority'
import { platform } from '../platform'

export function useChatCatchupPriority(accountId: string | null) {
  return useMemo(() => {
    if (!accountId || platform.kind !== 'capacitor') return null
    const priority = createAccountCatchupPriority()
    // Hold even if the revision subscription starts before the initial list effect.
    return { ...priority, initialReadCompleted: priority.begin() }
  }, [accountId])
}

export type ChatCatchupPriority = ReturnType<typeof useChatCatchupPriority>
