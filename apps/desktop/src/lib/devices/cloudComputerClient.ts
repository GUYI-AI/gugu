import { createCloudComputerClient, type CloudComputerClient } from '@gugu/core/cloud/cloudComputer'
import { getSupabaseAnonKey } from '@gugu/core/cloud/config'
import { refreshTag } from '../replica'
import { authBoundedFetch } from '../authBoundedFetch'
import { cloudComputerAccessToken, rendererCloudComputerBaseUrl } from './cloudComputerConnection'

/** #7199 到云电脑管家的那一条:`GUGU_CLOUD_COMPUTER_URL`,否则 `/functions/v1/cloud-computer`;都没有 = null。请求跟着登录态走(authBoundedFetch)。 */
let cached: { baseUrl: string; client: CloudComputerClient } | null = null

export function rendererCloudComputerClient(): CloudComputerClient | null {
  const baseUrl = rendererCloudComputerBaseUrl()
  if (!baseUrl) return null
  if (cached?.baseUrl === baseUrl) return cached.client
  const client = createCloudComputerClient({
    baseUrl,
    accessToken: cloudComputerAccessToken,
    anonKey: getSupabaseAnonKey(),
    fetch: authBoundedFetch,
    onTargetChanged: () => refreshTag('cloudComputer'),
  })
  cached = { baseUrl, client }
  return client
}
