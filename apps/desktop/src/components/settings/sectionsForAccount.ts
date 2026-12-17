import { useCapability } from '@/lib/installationCapabilities'
import { platform } from '@/platform'
import type { ActiveSection } from '@gugu/core/shared/enums/settingsSectionModels'

/** Team accounts (`useTeamAccount`) hide Subscriptions. Team opens from phone settings or the desktop account menu. */
export function useSettingsSectionsForAccount(sections: readonly ActiveSection[], team: boolean, mobile = false): ActiveSection[] {
  const feedback = useCapability('feedback')
  const billing = useCapability('billing')
  return sections.filter(section => {
    if (section === 'team') return team && mobile
    if (section === 'subscriptions') return !team && billing
    if (section === 'help') return feedback || (!mobile && platform.kind === 'electron')
    return true
  })
}
