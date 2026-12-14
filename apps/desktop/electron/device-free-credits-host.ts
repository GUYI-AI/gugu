import { app, ipcMain } from 'electron'
import { join } from 'path'
import { resolveMachineHardwareId, type RuntimeAuthProvider } from '@gugu/core'
import { officialServicesEnabled } from '@gugu/core/cloud/optionalServices'
import { claimDeviceFreeCredits, readDeviceClaimStatus } from '../shared/device-free-credits'
import { fileDeviceClaimStore } from './device-free-credits'
import { createLogger } from './lib/logger'
import { makeIdentityClient } from './supabase'

export function registerDeviceFreeCreditsHost(currentAuthProvider: () => RuntimeAuthProvider | null) {
  // 免费额度跟设备走(官方会员口径):owner 确立时认领一次,结果记在本机;失败静默,下次启动再试。
  const deviceClaimStore = () => fileDeviceClaimStore(join(app.getPath('userData'), 'device-free-credits.json'))
  async function claimFreeCreditsForOwner(provider: RuntimeAuthProvider, ownerUserId: string): Promise<void> {
    if (!officialServicesEnabled()) return
    const auth = await provider.getAuth().catch(() => null)
    if (!auth || auth.userId !== ownerUserId) return
    const log = createLogger('billing/device-claim')
    const outcome = await claimDeviceFreeCredits({
      machineId: resolveMachineHardwareId,
      claim: async (accessToken, deviceHash) => {
        const { data, error } = await makeIdentityClient(accessToken).schema('billing')
          .rpc('claim_device_free_credits', { p_device_hash: deviceHash })
        if (error) throw new Error(error.message)
        return data
      },
      store: deviceClaimStore(),
      warn: (message) => log.warn({ ownerUserId }, message),
    }, auth)
    if (outcome) log.info({ ownerUserId, ...outcome }, 'device free credits claim')
  }
  ipcMain.handle('device:free-credits-status', async (_event, expectedUserId?: unknown) => {
    const auth = await currentAuthProvider()?.getAuth().catch(() => null)
    return auth && (expectedUserId === undefined || expectedUserId === auth.userId)
      ? readDeviceClaimStatus(deviceClaimStore(), auth.userId)
      : null
  })

  return claimFreeCreditsForOwner
}
