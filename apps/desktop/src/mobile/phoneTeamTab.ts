import { edition } from '@gugu/edition/renderer'
import { MOBILE_TABS } from '@gugu/core/shared/enums/sidebarTabModels'

/** What the edition says of its phone tab; null when it has none, or none for this account. */
export function usePhoneTeamEntry(shown: boolean): { label: string; pending: number } | null {
  return edition.shell.phoneTab?.useEntry(shown) ?? null
}

/** The tabs of an account without an organization. Stable: the pager positions itself by this array. */
export const PERSONAL_TABS = MOBILE_TABS.filter((tab) => tab !== 'team')
