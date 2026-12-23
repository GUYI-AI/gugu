import { useEffect } from 'react'
import { UI_EVENTS } from '@gugu/edition-api/protocol/ui-events'

export type TeamSection = 'organization' | 'members' | 'credits' | 'usage' | 'information'
const TEAM_NAVIGATION_EVENT = UI_EVENTS.openOrganization
function isTeamSection(value: unknown): value is TeamSection {
  return typeof value === 'string' && ['organization', 'members', 'credits', 'usage', 'information'].includes(value)
}
export function openTeamPage(section: TeamSection = 'organization') {
  window.dispatchEvent(new CustomEvent(TEAM_NAVIGATION_EVENT, { detail: { section } }))
}
export function useTeamNavigation(onOpen: (section: TeamSection) => void) {
  useEffect(() => {
    const open = (event: Event) => {
      const section = (event as CustomEvent<{ section?: unknown }>).detail?.section
      onOpen(isTeamSection(section) ? section : 'organization')
    }
    window.addEventListener(TEAM_NAVIGATION_EVENT, open)
    return () => window.removeEventListener(TEAM_NAVIGATION_EVENT, open)
  }, [onOpen])
}

export function teamSectionLabel(section: TeamSection) {
  return section === 'organization' ? 'organizationChart' : section === 'members' ? 'memberList' : section === 'credits' ? 'creditsUsage' : section === 'information' ? 'teamInformation' : 'myUsage'
}

/** Credits and usage are billing pages: shown only where the installation runs billing; credits only to admins. */
export function teamSectionOpen(section: TeamSection, admin: boolean, billing: boolean): boolean {
  if (section === 'credits') return admin && billing
  if (section === 'usage') return billing
  return true
}
