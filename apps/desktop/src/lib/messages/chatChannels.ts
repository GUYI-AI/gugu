import { createChatChannelsClient, type ChatChannelsClient } from '@gugu/core/cloud/chatChannels'
import { getSupabaseAnonKey } from '@gugu/core/cloud/config'
import { authBoundedFetch } from '../authBoundedFetch'
import { cloudComputerAccessToken, rendererCloudComputerBaseUrl } from '../devices/cloudComputerConnection'

/**
 * #7199 渲染层到「聊天渠道」的那一条:和云电脑同一扇门(管家的 /channels),地址、令牌、登录态边界都照
 * `rendererCloudComputerClient`。连接应用中的微信流程读取此 client;拿不到地址就返回 null。
 */
let cached: { baseUrl: string; client: ChatChannelsClient } | null = null

export function rendererChatChannelsClient(): ChatChannelsClient | null {
  const baseUrl = rendererCloudComputerBaseUrl()
  if (!baseUrl) return null
  if (cached?.baseUrl === baseUrl) return cached.client
  const client = createChatChannelsClient({
    baseUrl,
    accessToken: cloudComputerAccessToken,
    anonKey: getSupabaseAnonKey(),
    fetch: authBoundedFetch,
  })
  cached = { baseUrl, client }
  return client
}
