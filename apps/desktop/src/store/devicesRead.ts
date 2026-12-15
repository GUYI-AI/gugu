import type { Device } from '@gugu/core/shared/types/chat'
import { chatService } from '../lib/chat'
import { isLifecycleCancellation } from '../lib/authBoundedFetch'
import { isLocalDeviceUnidentified } from '../lib/localDeviceIdentity'
import { rendererLogger } from '../lib/log'
import { SERVER_SSH_MACHINES_CHANNELS } from '../../shared/server-ssh-machines'
import { desktopIpc } from '../platform/desktopIpc'

const devicesLog = rendererLogger('devices')

/**
 * What the read uses of the replica it fills. devicesCache passes it in: that file loads this one on demand, so this one
 * does not import it back.
 */
type DevicesReadCache = {
  /** The machines read last (`readCachedDevices`). */
  previous: () => Device[]
  /** Whether the replica holds a list now. */
  holdsList: () => boolean
  /** The list with this read's answer landed where no later read landed (devicesCache @@@later-read-wins). */
  land: (rows: Device[]) => Device[]
}

/** One full read of the account's machines (the devices replica's reader). */
export async function readDevices(owner: string, cache: DevicesReadCache): Promise<Device[]> {
  try {
    // #7199 一次读全(含手机):设置 → 设备要列出手机;「在哪跑」等只读拆出来的 devices(没有手机)。
    const rows = await chatService.listDevices({ includePhones: true })
    // #6264 在别的电脑上被移除的远程 SSH 机器,这台电脑也忘掉它(只凭刚成功读到的完整名单对账)。
    void desktopIpc()?.invoke(SERVER_SSH_MACHINES_CHANNELS.reconcile, { owner, present: rows.map((row) => row.device_id) }).catch(() => undefined)
    return cache.land(rows)
  } catch (err) {
    // Not a failure: this computer is not identified yet, so no row of this read can be told apart as its own.
    // The list on screen (its own row marked) stays; the read is repeated the moment it is identified.
    if (isLocalDeviceUnidentified(err) && cache.holdsList()) {
      devicesLog.info({}, 'device list kept until this computer is identified among the account devices')
      return cache.previous()
    }
    // fail-loud:原因只进日志,不拼进用户那句话(#4891)——用户拿到的是「怎么办」,排查的人拿到的是「为什么」。
    if (!isLifecycleCancellation(err)) devicesLog.error({ err: String((err as Error)?.message ?? err) }, 'list devices failed')
    throw err
  }
}
