import { createContext, useContext } from 'react'
import type { AgentProviderId } from '@gugu/session-plugins/agents'

export const FirstRunInstallContext = createContext<(ids: readonly AgentProviderId[]) => Promise<void>>(() => {
  throw new Error('FirstRunInstallProvider is missing')
})

export const useFirstRunInstaller = () => useContext(FirstRunInstallContext)
