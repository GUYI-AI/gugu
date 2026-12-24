import { useState } from 'react'
import type { ContactWithProfile } from '@gugu/core/shared/types/contacts'
import { useContactsStore } from '../../store/contactsContext'
import { rendererLogger } from '../../lib/log'
import { commitManualAgentDesiredStatus } from '../../lib/manualAgentDesiredStatus'

export function useAgentPause(agent: ContactWithProfile) {
  const { setAgentDesiredStatus } = useContactsStore()
  const [busy, setBusy] = useState(false)
  const [failed, setFailed] = useState(false)
  const paused = agent.desired_status === 'offline'
  const change = async () => {
    if (busy) return
    setBusy(true)
    setFailed(false)
    try {
      const next = paused ? 'online' : 'offline'
      await commitManualAgentDesiredStatus(agent, next, () => setAgentDesiredStatus(agent.id, next))
    }
    catch (error) { rendererLogger('agents/pause').error({ error }, 'pause agent failed'); setFailed(true) }
    finally { setBusy(false) }
  }
  return { paused, busy, failed, change }
}
