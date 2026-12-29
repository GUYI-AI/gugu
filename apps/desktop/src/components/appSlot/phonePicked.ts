import { userIdFromSupabaseAccessToken } from '@gugu/core/cloud/runtimeAuthProvider'
import { createGuguSupabaseClient } from '@gugu/core/cloud/supabase'
import { updateUserSettingsConfig, type VersionedSettingsTableClient } from '@gugu/core/cloud/userSettings'
import { readDisplayIdentities } from '../../lib/identityReadAdapter'
import { rendererLogger } from '../../lib/log'
import { getRendererAccessToken } from '../../lib/sessionPublication'
import { withWanted } from '../../session/shared/extensions/account-apps'
import { appKey } from '../../session/shared/extensions/app-identity'
import { phoneApps } from './phoneApps'

/**
 * The person picked, in an App on this phone, one of their agents or computers: that computer gets the App too, set as
 * their account has it (the computer's `account-apps-sync.ts` installs it). An App the account has no record of is left
 * alone. The pick never waits on it.
 */
export function phonePicked(extensionId: string, picked: { agent: string } | { device: string }): void {
  void (async () => {
    const identity = phoneApps.identityOf(extensionId)
    const token = getRendererAccessToken()
    const userId = token ? userIdFromSupabaseAccessToken(token) : null
    if (!identity || !token || !userId) return
    let deviceId: string | null = 'device' in picked ? picked.device : null
    if ('agent' in picked) {
      const [agent] = await readDisplayIdentities([picked.agent.replace(/^user:/, '')])
      deviceId = agent && agent.owner_user_id === userId ? agent.device_id : null
    }
    if (!deviceId) return
    const client = createGuguSupabaseClient({ schema: 'identity', headers: { Authorization: `Bearer ${token}` } }) as unknown as VersionedSettingsTableClient
    const wanted = deviceId
    await updateUserSettingsConfig(client, userId, 'apps', (rows) => withWanted(rows, appKey(identity), wanted))
  })().catch((error: unknown) => rendererLogger('app-slot/picked').warn({ extensionId, error: String(error) }, 'the picked computer was not asked to install'))
}
