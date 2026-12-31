import type { ReactNode } from 'react'
import { usePhoneAgentRetirement } from '@/lib/devices/phoneAgentsOffered'
import { PhoneSessionRetirement, type PhoneSession } from './PhoneSessionRetirement'

/**
 * Where a retiring installation changes a conversation's page: a notice above a phone agent's conversation while it
 * still takes turns, and in the composer's place once it does not.
 */
export function usePhoneSessionRetirement(phoneHost: boolean, session: PhoneSession): { banner?: ReactNode; closedNotice?: ReactNode } {
  const retirement = usePhoneAgentRetirement()
  if (!phoneHost || !retirement) return {}
  const notice = <PhoneSessionRetirement retirement={retirement} {...session} />
  return retirement.stopped ? { closedNotice: notice } : { banner: notice }
}
