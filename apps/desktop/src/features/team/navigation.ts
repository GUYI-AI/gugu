import { useEffect } from 'react'

export type TeamSection = 'members' | 'credits' | 'usage' | 'information'
const TEAM_NAVIGATION_EVENT = 'gugu:open-team'
function isTeamSection(value: unknown): value is TeamSection {
  return typeof value === 'string' && ['members', 'credits', 'usage', 'information'].includes(value)
}
export function openTeamPage(section: TeamSection = 'members') {
  window.dispatchEvent(new CustomEvent(TEAM_NAVIGATION_EVENT, { detail: { section } }))
}
export function useTeamNavigation(onOpen: (section: TeamSection) => void) {
  useEffect(() => {
    const open = (event: Event) => {
      const section = (event as CustomEvent<{ section?: unknown }>).detail?.section
      onOpen(isTeamSection(section) ? section : 'members')
    }
    window.addEventListener(TEAM_NAVIGATION_EVENT, open)
    return () => window.removeEventListener(TEAM_NAVIGATION_EVENT, open)
  }, [onOpen])
}

export function teamSectionLabel(section: TeamSection) {
  return section === 'members' ? 'memberList' : section === 'credits' ? 'creditsUsage' : section === 'information' ? 'teamInformation' : 'myUsage'
}
