/**
 * 「文件存储与读取」(owner 10-27):一个人一份,不按群设。存在账号设置(identity.user_settings,scope 'user')的
 * file_storage 一格;发文件的人用自己这一份,后端在用到时现读(chat.file_storage_of)。
 * 取值与后端的 CHECK 是同一张表,缺省值也一样:没设过 = 默认。读写库在 app 侧(apps/desktop/src/lib/fileStorage.ts)。
 * 从哪台设备发的文件上不上传是**每台设备一份**(owner 11-28,D4),在同一行的 device_file_upload 一格(deviceUploads)。
 */
import type { DeviceConnectVia } from './types/deviceHost'
import { coreLogger } from '../log'

export const FILE_RETENTIONS = ['read-once', '1d', '7d', '30d'] as const
export const TEMPORARY_RETENTIONS = ['1d', '7d', '30d'] as const

export type FileStorage = {
  /** 有人打开留在机器上的文件时,经云端临时中转。 */
  temporary_transfer: boolean
  /** 那份临时副本留多久。 */
  retention: (typeof FILE_RETENTIONS)[number]
  /** 标成「临时」的文件留多久。用上传者自己的这一格。 */
  temporary_retention: (typeof TEMPORARY_RETENTIONS)[number]
}

/** 上传时(agent 或人)给这份文件定的分类:临时(到期删云端副本)或一直保留。不给 = 照这个群的规矩。 */
export const FILE_KEEPS = ['temporary', 'permanent'] as const
export type FileKeep = (typeof FILE_KEEPS)[number]

export const DEFAULT_FILE_STORAGE: FileStorage = { temporary_transfer: true, retention: '7d', temporary_retention: '7d' }

/**
 * 账号设置里那一格 → 生效值。认识的键写坏了 throw(❌ 当默认值悄悄用):后端的 CHECK 本来就写不进去。
 * 不认识的键是别的版本的客户端写的(如已发布客户端还写的 image_retention):这里不管它,❌ 把整格判成坏的 —— 写回时由 writeFileStorage 原样留着。
 */
export function parseFileStorage(config: Record<string, unknown>): FileStorage {
  const value = config.file_storage
  if (value === undefined) return DEFAULT_FILE_STORAGE
  if (!value || typeof value !== 'object' || Array.isArray(value)) throw new Error('user_settings.file_storage is malformed')
  const stored = value as Record<string, unknown>
  const next: Record<string, unknown> = { ...DEFAULT_FILE_STORAGE }
  for (const key of Object.keys(DEFAULT_FILE_STORAGE)) if (stored[key] !== undefined) next[key] = stored[key]
  if (typeof next.temporary_transfer !== 'boolean'
    || !FILE_RETENTIONS.includes(next.retention as FileStorage['retention'])
    || !TEMPORARY_RETENTIONS.includes(next.temporary_retention as FileStorage['temporary_retention'])) {
    throw new Error('user_settings.file_storage is malformed')
  }
  return next as FileStorage
}

/** The settings key holding each device's own choice: `{ <device id>: true (upload) | false (keep on that device) }`. */
export const DEVICE_FILE_UPLOAD_KEY = 'device_file_upload'

/**
 * Do files sent from this device go up to the cloud (owner 11-28, D4: one setting, per device)? The device's own choice
 * when it has one; otherwise by how the device is reached: an SSH host keeps them (its desktop reads them over SSH, no
 * cloud copy), a desktop or a tunnel host uploads them (a tunnel is not read over SSH, so a kept file would still need a
 * temporary cloud copy). A value that is not a boolean is no choice: the default applies, so one bad settings row does not
 * stop every attachment from the device; it is logged once per value so the row can be found.
 */
export function deviceUploads(config: Record<string, unknown>, deviceId: string, connectVia: DeviceConnectVia | undefined): boolean {
  const value = config[DEVICE_FILE_UPLOAD_KEY]
  const plain = !!value && typeof value === 'object' && !Array.isArray(value)
  const chosen = plain ? (value as Record<string, unknown>)[deviceId] : undefined
  if (typeof chosen === 'boolean') return chosen
  if ((value !== undefined && !plain) || chosen !== undefined) {
    const seen = JSON.stringify(plain ? { [deviceId]: chosen } : value)
    if (!malformedSeen.has(seen)) {
      malformedSeen.add(seen)
      coreLogger('file-storage').warn({ deviceId, value: seen }, `user_settings.${DEVICE_FILE_UPLOAD_KEY} is malformed; the device default applies`)
    }
  }
  return connectVia !== 'ssh'
}
const malformedSeen = new Set<string>()
