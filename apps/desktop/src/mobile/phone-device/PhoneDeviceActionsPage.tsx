import { useTranslation } from 'react-i18next'
import { useAuth } from '@/store/auth'
import { SettingsGroup, SettingsPage, SettingsRow } from '@/components/settings/SettingsPrimitives'
import { ChevronRight } from '@/lib/icons'
import { PhoneAgentHostControl } from '../local-agent/PhoneAgentHostControl'
import { openPhonePermissions } from './phonePermissionsNavigation'
import { RecordingSyncControl } from './RecordingSyncControl'

/** Phone data is authorized per category for this phone's task Agents only. */
export function PhoneDeviceActionsPage() {
  const { t } = useTranslation('main')
  const { user } = useAuth()
  const userId = user?.id ?? null
  if (!userId) return null
  return (
    <SettingsPage className="gg-phone-device-page" data-testid="settings-phone-device-actions">
      <PhoneAgentHostControl key={`host:${userId}`} ownerId={userId} />
      <RecordingSyncControl key={userId} ownerId={userId} />
      <SettingsGroup presentation="navigation"><SettingsRow title={t('settings.nav.permissions')} data-testid="phone-device-open-permissions" control={<ChevronRight className="size-4" aria-hidden="true" />} onClick={() => openPhonePermissions()} /></SettingsGroup>
    </SettingsPage>
  )
}
