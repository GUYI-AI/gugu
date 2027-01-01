import { app, ipcMain } from 'electron'
import { resolveMachineHardwareId, type RuntimeAuthProvider } from '@gugu/core'
import { billingSchema } from '@gugu/core/cloud/billingSchema'
import { capabilityOffered } from '@gugu/core/cloud/optionalServices'
import { claimDeviceFreeCredits, deviceClaimHash, readDeviceClaimStatus } from '../shared/device-free-credits'
import { fileDeviceClaimStore } from './device-free-credits'
import { createLogger } from './lib/logger'
import { makeIdentityClient } from './supabase'
import { dataPath } from '@gugu/core/local/state/localData'

export function registerDeviceFreeCreditsHost(currentAuthProvider: () => RuntimeAuthProvider | null) {
  // 免费额度跟设备走(官方会员口径):owner 确立时认领一次,结果记在本机;失败静默,下次启动再试。
  const deviceClaimStore = () => fileDeviceClaimStore(dataPath(app.getPath('userData'), 'device-free-credits.json'))
  async function claimFreeCreditsForOwner(provider: RuntimeAuthProvider, ownerUserId: string): Promise<void> {
    const log = createLogger('billing/device-claim')
    // Asked early only to skip reading auth where billing is absent; the gate is billingSchema in the claim below.
    // Claimed again on the next start when the installation cannot be read now.
    if (!await capabilityOffered('billing').catch((error) => { log.warn({ err: error }, 'capabilities() unreadable; claim deferred'); return false })) return
    const auth = await provider.getAuth().catch(() => null)
    if (!auth || auth.userId !== ownerUserId) return
    const status = await claimDeviceFreeCredits({
      machineId: resolveMachineHardwareId,
      claim: async (accessToken, deviceHash) => {
        const { data, error } = await (await billingSchema(makeIdentityClient(accessToken)))
          .rpc('claim_device_free_credits', { p_device_hash: deviceHash })
        if (error) throw new Error(error.message)
        return data
      },
      store: deviceClaimStore(),
      warn: (message) => log.warn({ ownerUserId }, message),
    }, auth)
    if (status) log.info({ ownerUserId, status }, 'device free credits claim')
  }
  ipcMain.handle('device:free-credits-status', async (_event, expectedUserId?: unknown) => {
    const auth = await currentAuthProvider()?.getAuth()
    return auth && (expectedUserId === undefined || expectedUserId === auth.userId)
      ? readDeviceClaimStatus(deviceClaimStore(), auth.userId)
      : null
  })

  // The renderer claims the cloud computer trial itself; only the hash leaves main.
  ipcMain.handle('device:claim-hash', async () => deviceClaimHash(await resolveMachineHardwareId()))

  return claimFreeCreditsForOwner
}
