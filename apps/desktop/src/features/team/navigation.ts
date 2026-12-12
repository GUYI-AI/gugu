import { useEffect } from 'react'

export type TeamSection = 'overview' | 'directory' | 'usage' | 'search' | 'members' | 'credits' | 'agents' | 'governance'
const TEAM_NAVIGATION_EVENT = 'gugu:open-team'
let pending: { section: TeamSection; expires: number } | undefined
/** The shell opens settings in response to the same event; preserve its entry anchor for that frame. */
export function initialTeamSection(): TeamSection { return pending && pending.expires > Date.now() ? pending.section : 'overview' }
function isTeamSection(value: unknown): value is TeamSection {
  return typeof value === 'string' && ['overview', 'directory', 'usage', 'search', 'members', 'credits', 'agents', 'governance'].includes(value)
}
export function openTeamPage(section: TeamSection = 'overview') {
  pending = { section, expires: Date.now() + 1500 }
  window.dispatchEvent(new CustomEvent(TEAM_NAVIGATION_EVENT, { detail: { section } }))
}
export function useTeamNavigation(onOpen: (section: TeamSection) => void) {
  useEffect(() => {
    const open = (event: Event) => {
      const section = (event as CustomEvent<{ section?: unknown }>).detail?.section
      onOpen(isTeamSection(section) ? section : 'overview')
    }
    window.addEventListener(TEAM_NAVIGATION_EVENT, open)
    return () => window.removeEventListener(TEAM_NAVIGATION_EVENT, open)
  }, [onOpen])
}
