import '@/i18n/registerSettingsCatalog'
import type { Device } from '@gugu/core/shared/types/chat'
import { metadataSeparator } from '@/i18n/format'

/** Public builds have product names; development tiers keep their diagnostic names. */
export function deviceVersionLabel(tier: string | undefined, t: (key: string) => string): string {
  return tier === 'production' ? t('devices.versionNames.production')
    : tier === 'beta' ? t('devices.versionNames.beta')
      : tier || t('devices.configurationUnknown')
}

/** Another version of this computer, as one tag: which version and whether it is running (「咕咕 · 离线」). */
export function deviceVersionTag(device: Pick<Device, 'tier' | 'is_online'>, t: (key: string) => string): string {
  return [deviceVersionLabel(device.tier, t), t(device.is_online ? 'devices.online' : 'devices.offline')].join(metadataSeparator())
}
