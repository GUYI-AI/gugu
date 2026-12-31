import { useEffect, useMemo } from 'react'
import { refreshCapabilities, useCapabilityAnswer, useCapabilitySet } from '@/lib/installationCapabilities'

/**
 * Phone agents run only on official models (functions/v1/model-access), so an installation without them offers no
 * phone as a place to run. Hidden only on a definite "no": while unanswered the official app keeps its entries.
 */
export function usePhoneAgentsOffered(): boolean {
  return useCapabilityAnswer('platform_models') !== false
}

/**
 * @@@phone-agent-retirement - an installation retires phone agents by naming capabilities, apart from `platform_models`
 * (which would take the official models with it). `phone_agents_end_YYYYMMDD`: no new ones, the existing keep working
 * until that day. `phone_agents_stopped`: they take no more turns (the phone's host refuses too); what was said stays
 * readable and can be exported. null while neither is named.
 */
export interface PhoneAgentRetirement { endsOn: Date | null; stopped: boolean }

const END = /^phone_agents_end_(\d{4})(\d{2})(\d{2})$/

export function readPhoneAgentRetirement(capabilities: ReadonlySet<string>): PhoneAgentRetirement | null {
  const stopped = capabilities.has('phone_agents_stopped')
  const day = [...capabilities].map(name => END.exec(name)).find(match => !!match)
  // A day on the calendar, the same one in every time zone.
  const endsOn = day ? new Date(Number(day[1]), Number(day[2]) - 1, Number(day[3])) : null
  return stopped || endsOn ? { endsOn, stopped } : null
}

export function usePhoneAgentRetirement(): PhoneAgentRetirement | null {
  const capabilities = useCapabilitySet()
  // The names are written while apps are running: asked anew as a surface opens and as the app comes back to the front.
  useEffect(() => {
    const ask = () => { if (document.visibilityState === 'visible') refreshCapabilities() }
    ask()
    document.addEventListener('visibilitychange', ask)
    return () => document.removeEventListener('visibilitychange', ask)
  }, [])
  return useMemo(() => readPhoneAgentRetirement(capabilities), [capabilities])
}

/** Whether a new phone agent may be made, or one set up. */
export function usePhoneAgentsCreatable(): boolean {
  const offered = usePhoneAgentsOffered()
  return !usePhoneAgentRetirement() && offered
}
