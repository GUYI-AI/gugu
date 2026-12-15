// 桌面这一端的免费额度认领记账处:userData 下的一个 JSON 文件。认领规矩本身在 ../shared/device-free-credits.ts。
import { readFile } from 'node:fs/promises'
import { atomicWriteText } from '@gugu/core'
import type { DeviceClaimRecord, DeviceClaimStore } from '../shared/device-free-credits'

export function fileDeviceClaimStore(path: string): DeviceClaimStore {
  const read = async (): Promise<DeviceClaimRecord> => {
    try {
      const parsed: unknown = JSON.parse(await readFile(path, 'utf8'))
      return parsed && typeof parsed === 'object' ? parsed as DeviceClaimRecord : {}
    } catch {
      return {}
    }
  }
  return {
    read,
    record: async (userId, status) => atomicWriteText(path, JSON.stringify({ ...await read(), [userId]: status })),
  }
}
