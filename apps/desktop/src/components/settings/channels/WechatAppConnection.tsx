import '@/lib/connection-copy'
import '@/i18n/registerSettingsCatalog'
import { useState } from 'react'
import { useTranslation } from 'react-i18next'
import { AppConnectionHero } from '@/components/connections/AppConnectionHero'
import { ChannelsReadFailed } from './ChannelsReadFailed'
import { ConnectedChannels } from './ChatChannelsPanel'
import { chatChannels } from '@/components/connections/connection-replicas'
import { WechatConnectDialog } from './WechatConnectDialog'
import { useChatChannels } from './channelAgents'
import { ChannelBrandIcon } from './ChannelBrandIcon'

/** WeChat uses its existing authorization transport; the app detail has the same surface as every provider. */
export function WechatAppConnection({ connectOnly = false }: { connectOnly?: boolean } = {}) {
  const { t } = useTranslation('connections')
  const { client, reading, list, apply } = useChatChannels()
  const [connecting, setConnecting] = useState(false)
  const connected = list?.channels.some(item => item.kind === 'wechat')
  const available = !!client && !!list?.kinds.includes('wechat')
  return <>
    <AppConnectionHero icon={<ChannelBrandIcon kind="wechat" size={56} />} description={t('connectors.wechatDescription')}
      loading={reading.state === 'unknown'} disabled={!available || (connectOnly && connected)} label={t(connected ? (connectOnly ? 'connectors.connected' : 'connectors.manage') : 'connectors.connect')}
      onConnect={() => setConnecting(true)} />
    <ChannelsReadFailed reading={reading} />
    {!connectOnly && connected && client && list ? <ConnectedChannels client={client} list={list} apply={apply} /> : null}
    {connecting && client && list ? <WechatConnectDialog client={client} list={list} refresh={() => chatChannels.refresh()} apply={apply} onClose={() => setConnecting(false)} /> : null}
  </>
}
