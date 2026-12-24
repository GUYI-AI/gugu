import { useCapability } from '@/lib/installationCapabilities'
import { platform } from '@/platform'
import type { ActiveSection } from '@gugu/core/shared/enums/settingsSectionModels'

/** Managed accounts hide Subscriptions. Their organization opens from phone settings or the desktop account menu. */
export function useSettingsSectionsForAccount(sections: readonly ActiveSection[], managed: boolean, mobile = false): ActiveSection[] {
  const feedback = useCapability('feedback')
  const billing = useCapability('billing')
  return sections.filter(section => {
    if (section === 'organization') return managed && mobile
    if (section === 'subscriptions') return !managed && billing
    if (section === 'help') return feedback || (!mobile && platform.kind === 'electron')
    return true
  })
}
