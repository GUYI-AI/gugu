import { useState } from 'react'
import { ofMachine, refreshFailure, refreshTag, replica, useReplica } from '@/lib/replica'
import { appsApiOf, INSTALLED, LOCAL_HOST, unwrap } from '@renderer/features/apps/apps-api'

type AccountAppRow = { id: string; name: string; version: string }

const accountOnlyApps = replica({
  name: 'accountOnlyApps',
  tags: [INSTALLED],
  ...ofMachine,
  read: async (_owner: string, hostKey: string): Promise<AccountAppRow[]> => unwrap(await appsApiOf(hostKey).accountApps(), "The account's Apps"),
})

/**
 * The account's Apps this computer does not have, and opening one here. `here` false: this is not this computer's
 * Installed page, and nothing is asked.
 */
export function useAccountApps(here: boolean, onOpen: ((appId: string) => void) | undefined) {
  const reading = useReplica(accountOnlyApps, here ? [LOCAL_HOST] : null)
  const [opening, setOpening] = useState<string | null>(null)
  const open = async (appId: string): Promise<void> => {
    setOpening(appId)
    try {
      const result = await appsApiOf(LOCAL_HOST).openFromAccount({ extensionId: appId })
      if (!result.success) throw new Error(result.error)
      await refreshTag(INSTALLED, LOCAL_HOST)
      onOpen?.(appId)
    } finally {
      setOpening(null)
    }
  }
  return { reading, failure: refreshFailure(reading), opening, open }
}
