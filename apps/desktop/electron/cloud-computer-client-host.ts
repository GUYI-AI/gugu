import type { RuntimeAuthProvider } from '@gugu/core'
import { cloudComputerBaseUrl, createCloudComputerClient } from '@gugu/core/cloud/cloudComputer'
import { getSupabaseAnonKey, getSupabaseUrl } from '@gugu/core/cloud/config'
import { capabilityOffered } from '@gugu/core/cloud/optionalServices'
import { teamAccountTokenHint } from '../edition-team/wire/team-account-claims'

export function createCloudComputerClientHost(readAuth: RuntimeAuthProvider['getAuth']) {
  /** #7199 主进程到云电脑管家的那一条;拿不到地址 = null(这个功能不在)。 */
  return async function cloudComputerClient() {
    const baseUrl = cloudComputerBaseUrl({ enabled: await capabilityOffered('cloud_computer'), override: process.env.GUGU_CLOUD_COMPUTER_URL ?? null, supabaseUrl: getSupabaseUrl() })
    if (!baseUrl) return null
    const account = await readAuth()
    if (account && teamAccountTokenHint(account.accessToken) !== 'personal') return null
    return createCloudComputerClient({
      baseUrl,
      accessToken: async () => {
        const auth = await readAuth()
        if (!auth?.accessToken) throw new Error('this machine is not signed in to 咕咕')
        if (teamAccountTokenHint(auth.accessToken) !== 'personal') throw new Error('Cloud computer spending requires a separate personal account')
        return auth.accessToken
      },
      anonKey: getSupabaseAnonKey(),
    })
  }
}
