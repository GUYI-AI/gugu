import '@/lib/connection-copy'
import '@/i18n/registerSettingsCatalog'
import { useMemo } from 'react'
import { useTranslation } from 'react-i18next'
import { useReplica } from '@/lib/replica'
import { chatChannels } from './connection-replicas'
import { connectedApps, type ConnectedApp } from './connected-apps'

/**
 * @@@wechat belongs to the account, not to a connection route - it is held by the account's cloud computer (`/channels`),
 * so a connector list that is not built from the owner's connections (the `legacy` route) takes it from here.
 * null = no WeChat connection known for this account.
 */
export function useWechatApp(): ConnectedApp | null {
  const { t } = useTranslation('connections'), settings = useTranslation('settings').t
  const channels = useReplica(chatChannels, [])
  return useMemo(() => connectedApps([], channels, id => settings(`channels.${id}`), t('connectors.wechatDescription'))[0] ?? null,
    [channels, settings, t])
}
