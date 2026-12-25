import { ownServer } from '@gugu/core/cloud/ownServer'
import { CloudComputerError, cloudComputerBaseUrl } from '@gugu/core/cloud/cloudComputer'
import { getSupabaseUrl } from '@gugu/core/cloud/config'
import { cloudComputerEnabled } from '@gugu/core/cloud/optionalServices'
import { getRendererAccessToken } from '../sessionPublication'

function overrideUrl(): string {
  return !ownServer() && typeof __GUGU_CLOUD_COMPUTER_URL__ === 'string' ? __GUGU_CLOUD_COMPUTER_URL__ : ''
}

function supabaseUrlOrNull(): string | null {
  try {
    return getSupabaseUrl()
  } catch {
    return null
  }
}

export function rendererCloudComputerBaseUrl(): string | null {
  return cloudComputerBaseUrl({ enabled: cloudComputerEnabled(), override: overrideUrl(), supabaseUrl: supabaseUrlOrNull() })
}

export async function cloudComputerAccessToken(): Promise<string> {
  const token = getRendererAccessToken()
  if (!token) throw new CloudComputerError(0, 'unauthorized', 'Not authenticated')
  return token
}
