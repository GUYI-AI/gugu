import type { PostgrestSingleResponse } from '@supabase/supabase-js'
import { readOwnSettings, updateOwnSettingsKey } from './ownSettings'
import { DEVICE_FILE_UPLOAD_KEY, parseFileStorage, type FileStorage } from '@gugu/core/shared/fileStorage'
import { chatDb } from './supabase'

// 「文件存储与读取」的读写(规则在 @gugu/core/shared/fileStorage)。宿主不缓存这一格:后端每次用到时现读,改完下一次就生效。

export async function readFileStorage(userId: string): Promise<FileStorage> {
  return parseFileStorage(await readOwnSettings(userId, 'user'))
}

/** 读-改-写同一行:配置里别的键原样留着,file_storage 里这一版不认识的键(更新的客户端写的)也原样留着。 */
export async function writeFileStorage(userId: string, change: Partial<FileStorage>): Promise<FileStorage> {
  const saved = await updateOwnSettingsKey(userId, 'user', 'file_storage', (value) => ({
    ...(value as Record<string, unknown> | undefined), ...parseFileStorage({ file_storage: value }), ...change,
  }))
  return parseFileStorage(saved.config)
}

/** One device's own choice for the files sent from it (deviceUploads): the other devices' choices stay as they are. */
export async function writeDeviceUpload(userId: string, deviceId: string, upload: boolean): Promise<void> {
  await updateOwnSettingsKey(userId, 'user', DEVICE_FILE_UPLOAD_KEY, (value) => ({ ...(value && typeof value === 'object' && !Array.isArray(value) ? value : {}), [deviceId]: upload }))
}

/** What the 「文件存储与读取」 dashboard shows: the caller's own cloud copies (chat.file_storage_overview_as). */
export type FileStorageClass = 'temporary' | 'kept'
export type FileStorageOverview = {
  total_bytes: number
  count: number
  expiring_7d_bytes: number
  classes: Record<FileStorageClass, { bytes: number; count: number }>
  groups: { chat_id: string; name: string | null; project: boolean; bytes: number; count: number }[]
  expiring: { chat_id: string; expires_at: string; bytes: number; class: FileStorageClass; item_id: string | null; file_name: string | null }[]
  machines: { device_id: string; label: string; files: number; bytes: number }[]
  /** The deployment's idle-expiry policy (chat.file_transfer_expire): larger than large_file_bytes and unopened for
   *  idle_seconds is deleted from the cloud; null = the deployment sets none. */
  expiry: { large_file_bytes: number; idle_seconds: number } | null
}

export async function readFileStorageOverview(): Promise<FileStorageOverview> {
  const { data, error }: PostgrestSingleResponse<unknown> = await chatDb.rpc('file_storage_overview_as')
  if (error) throw new Error(error.message)
  if (!data || typeof data !== 'object' || !('expiry' in data)) throw new Error('The storage overview has no expiry policy: the backend is older than this app')
  return data as FileStorageOverview
}

/** One of the caller's copies by its message or folder file, or every one of a class (in a chat, or all). */
type FileStorageRef = { message_id: string } | { item_id: string } | { class: FileStorageClass; chat_id?: string }

/** The uploader marks copies temporary, kept (permanent) or clears them now (release); the server refuses anyone else's. */
export async function markFileStorage(refs: FileStorageRef[], action: 'temporary' | 'permanent' | 'release'): Promise<number> {
  const { data, error }: PostgrestSingleResponse<number> = await chatDb.rpc('file_storage_mark_as', { p_refs: refs, p_action: action })
  // The hint is the refusal's stable code (file_storage_no_cloud_copy …): messageForUser reads it.
  if (error) throw Object.assign(new Error(error.message), { hint: error.hint, code: error.code })
  return data as number
}
