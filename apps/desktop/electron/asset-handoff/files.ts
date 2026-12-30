import { accountAttachmentsEndpoint, attachmentRequest } from '@gugu/core/cloud/attachmentsApi'
import { getSupabaseAnonKey, getSupabaseUrl } from '@gugu/core/cloud/config'
import { shaFolder } from '@gugu/core/local/files/fileSnapshots'
import { DEVICE_STORE, requireFileRevision, type FileRevision } from '@gugu/core/shared/fileResolver'
import type { ConfirmedUpload } from '../desktopFileAccess'
import { makeChatClient } from '../supabase'
import type { SourceIdentity } from './authority'
import { groupFile, type GroupFile } from './inventory'

export type UploadHeld = (file: unknown, proof: ConfirmedUpload) => Promise<void>

export async function listGroupFiles(accessToken: () => Promise<string>, device: string) {
  const files: GroupFile[] = []
  let after: string | null = null
  for (;;) {
    const { data, error } = await makeChatClient(await accessToken()).rpc('my_device_group_files', {
      p_after: after, p_limit: 100,
    })
    const page = groupFile.array().max(100).safeParse(data)
    if (error || !page.success) throw new Error('Unavailable')
    for (const file of page.data) {
      if (after && after >= file.item_id) throw new Error('Unexpected file cursor')
      after = file.item_id
      if (file.device_id === device) files.push(file)
    }
    if (page.data.length < 100) return files
  }
}

/** Only a published copy inside this account's device store. Do not read a project directory
 * or honor a renderer path. Old project-backed rows without a managed copy stay untouched. */
export function matchesPublishedCopy(file: GroupFile, row: FileRevision & { status?: string }, owner: SourceIdentity) {
  if (row?.status !== 'ready' || row.source !== 'local' || row.host_project_id !== DEVICE_STORE || row.host_root != null ||
      row.item_id !== file.item_id || row.file_name !== file.filename || row.chat_id !== file.chat_id ||
      row.host_account_id !== owner.accountId || row.host_device_id !== owner.deviceId || file.device_id !== owner.deviceId ||
      row.sha256 !== file.sha256 || row.size_bytes !== file.size_bytes || row.updated_at !== file.updated_at) return false
  try { requireFileRevision(row) } catch { return false }
  const name = row.relative_path?.split('/').at(-1)
  return Boolean(name) && row.relative_path === `.gugu/attachments/${shaFolder(file.sha256)}/${name}`
}

export async function uploadGroupFile(file: GroupFile, owner: SourceIdentity, getAccessToken: () => Promise<string>, upload: UploadHeld) {
  const endpoint = await accountAttachmentsEndpoint({ supabaseUrl: getSupabaseUrl(), anonKey: getSupabaseAnonKey(), getAccessToken })
  endpoint.getAccessToken = getAccessToken
  const { accountId, deviceId } = owner
  const row = await attachmentRequest(endpoint, 'file-resolve', {
    ref: { item_id: file.item_id }, as: accountId,
  }) as FileRevision & { status?: string }
  if (!matchesPublishedCopy(file, row, owner)) return 'stale'
  await upload({ ...row, host_root: null }, { accountId, deviceId, endpoint })
  return 'done'
}
