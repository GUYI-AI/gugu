import { useRef } from 'react'
import type { ContactWithProfile } from '@gugu/core/shared/types/contacts'
import { useContactsStore } from '../../store/contactsContext'
import { rendererLogger } from '../../lib/log'
import { commitManualAgentDesiredStatus } from '../../lib/manualAgentDesiredStatus'

/** Pause or resume, one at a time. */
export function useAgentPause(agent: ContactWithProfile, onFailed: (error: unknown) => void) {
  const { setAgentDesiredStatus } = useContactsStore()
  const busy = useRef(false)
  const paused = agent.desired_status === 'offline'
  const change = async () => {
    if (busy.current) return
    busy.current = true
    try {
      const next = paused ? 'online' : 'offline'
      await commitManualAgentDesiredStatus(agent, next, () => setAgentDesiredStatus(agent.id, next))
    }
    catch (error) { rendererLogger('agents/pause').error({ error }, 'pause agent failed'); onFailed(error) }
    finally { busy.current = false }
  }
  return { paused, change }
}
