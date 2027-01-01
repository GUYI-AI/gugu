import { createCloudComputerClient, type CloudComputerClient } from '@gugu/core/cloud/cloudComputer'
import { getSupabaseAnonKey } from '@gugu/core/cloud/config'
import { egress } from '@gugu/core/shared/egress'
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
    // The client's DELETE deadline covers both headers and body. Keep the
    // account boundary without a second 30s header cutoff or a replay.
    fetch: (input, init) => init?.method === 'DELETE'
      ? authBoundedFetch(input, init, (url, request) => egress.fetch(url, { ...request, timeoutMs: 0 }), 'once')
      : authBoundedFetch(input, init),
    rereadState: async () => (await import('../cloudComputer')).readCloudSnapshotNow(),
  })
  cached = { baseUrl, client }
  return client
}
