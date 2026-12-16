import type { ActiveSection } from '@gugu/core/shared/enums/settingsSectionModels'

/** Team accounts (`useTeamAccount`) hide Subscriptions. Team opens from phone settings or the desktop account menu. */
export function settingsSectionsForAccount(sections: readonly ActiveSection[], team: boolean, mobile = false): ActiveSection[] {
  return sections.filter(section => (section !== 'team' || (team && mobile)) && (!team || section !== 'subscriptions'))
}
