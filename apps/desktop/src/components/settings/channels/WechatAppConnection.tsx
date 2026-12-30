import '@/lib/connection-copy'
import '@/i18n/registerSettingsCatalog'
import { ChannelsReadFailed } from './ChannelsReadFailed'
import { ConnectedChannels } from './ChatChannelsPanel'
import { useChatChannels } from './channelAgents'

/** A connected WeChat: its agent, its health and disconnecting it. There is no way to connect one from here. */
export function WechatAppConnection() {
  const { client, reading, list, apply } = useChatChannels()
  return <>
    <ChannelsReadFailed reading={reading} />
    {client && list ? <ConnectedChannels client={client} list={list} apply={apply} /> : null}
  </>
}
