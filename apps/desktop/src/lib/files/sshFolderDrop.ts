import { SESSION_ATTACHMENT_PROTOCOL, MAX_ATTACHMENT_FOLDER_FILES, REMOTE_WORKSPACE_MAX_FILE_BYTES } from '@gugu/session-core/session-record/contract'
import { readCachedDevices } from '@/store/devicesCache'
import { rpcOn } from '@/session/renderer/lib/ipc'
import { findRemoteHostsBridge } from '@/session/shared/remote-hosts'
import { transfersFor } from '@/session/renderer/features/remote-hosts/workspace/remote-transfer-wiring'
import { entryUploadItems, type DropEntry } from '@/session/renderer/features/remote-hosts/workspace/remote-drop-items'

/** The workspace a folder dropped into a session composer goes to, on the session's machine. */
type FolderDropTarget = { deviceId: string; projectId?: string; workspaceId?: string | null }

/** Only this computer's explicit SSH mapping can carry a dropped folder. A tunnel is a different route. */
export function usesSshLink(deviceId: string): boolean {
  return findRemoteHostsBridge()?.listDevices().find(device => device.id === deviceId)?.connectVia === 'ssh'
}

/**
 * A folder dropped into the composer of a session on another machine reached over SSH: copied into that session's
 * workspace (`.gugu/dropped/<id>/<folder>`), its path there given back to be mentioned in the words. A folder is not a
 * file of a chat's folder: it is part of the workspace the agent works in.
 */
export async function pushSessionDirectory(to: FolderDropTarget, entry: FileSystemDirectoryEntry): Promise<string> {
  if (!usesSshLink(to.deviceId)) throw new Error('This computer has no SSH connection to the task host')
  if ((readCachedDevices().find(row => row.device_id === to.deviceId)?.capabilities?.remote_protocol ?? 0) < SESSION_ATTACHMENT_PROTOCOL) {
    throw Object.assign(new Error('Update the task host to receive folders'), { code: 'host_update_required' })
  }
  const { projectId, workspaceId } = to
  if (!projectId || !workspaceId) throw new Error('The task workspace is not available')
  const items = await entryUploadItems(entry as unknown as DropEntry)
  // The copy carries each file only up to the workspace transfer's own limit: refused before anything is copied.
  if (items.length > MAX_ATTACHMENT_FOLDER_FILES || items.some(item => item.size > REMOTE_WORKSPACE_MAX_FILE_BYTES)) {
    throw Object.assign(new Error(`A folder can contain at most 10,000 files, each at most ${REMOTE_WORKSPACE_MAX_FILE_BYTES} bytes`), { code: 'folder_too_large' })
  }
  const files = rpcOn(to.deviceId).workspace.files
  const root = await files.getAbsolutePath(projectId, workspaceId, '.')
  if (!root.success) throw new Error('The task workspace is not available')
  const id = crypto.randomUUID()
  let directory = root.data.path
  for (const name of ['.gugu', 'dropped']) {
    const created = await files.createEntry(projectId, workspaceId, directory, name, 'folder')
    if (!created.success && created.error.type !== 'exists') throw new Error('Could not create the dropped folder directory')
    directory = `${directory.replace(/\/$/, '')}/${name}`
  }
  const created = await files.createEntry(projectId, workspaceId, directory, id, 'folder')
  if (!created.success) throw new Error('Could not create the dropped folder directory')
  directory = `${directory}/${id}`
  if (items.length) {
    const transfers = transfersFor(to.deviceId, projectId, workspaceId)
    const result = await transfers.upload(directory, items, id)
    if (!result || result.status !== 'done' || result.skipped.length) throw result?.error ?? new Error('SSH folder upload failed')
  } else {
    const empty = await files.createEntry(projectId, workspaceId, directory, entry.name, 'folder')
    if (!empty.success) throw new Error('Could not create the empty folder')
  }
  return `${directory}/${entry.name}`
}
