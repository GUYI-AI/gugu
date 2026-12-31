import { useCapability } from '@/lib/installationCapabilities'
import { platform } from '@/platform'
import { useOwnHelpRows } from './ownHelpRows'
import type { ActiveSection } from '@gugu/core/shared/enums/settingsSectionModels'

/** Managed accounts hide Subscriptions. */
export function useSettingsSectionsForAccount(sections: readonly ActiveSection[], managed: boolean, mobile = false): ActiveSection[] {
  const feedback = useCapability('feedback')
  const billing = useCapability('billing')
  const help = useOwnHelpRows().length > 0
  return sections.filter(section => {
    if (section === 'subscriptions') return !managed && billing
    if (section === 'help') return feedback || help || (!mobile && platform.kind === 'electron')
    return true
  })
}
