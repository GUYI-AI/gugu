import { rpcOn } from '@/session/renderer/lib/ipc'
import { base64ToBytes } from '@/session/shared/lib/base64'
import {
  findRemoteHostsBridge,
  pickableWorkDevices,
  readRemoteHostDevices,
  subscribeRemoteHostDevices,
} from '@/session/shared/remote-hosts'
import { REMOTE_WORKSPACE_CHUNK_BYTES } from '@gugu/session-core/session-record/contract'

function devices() {
  return pickableWorkDevices(readRemoteHostDevices(), navigator.language).map((d) => ({
    id: d.id,
    name: d.label,
    online: d.isOnline,
  }))
}

type Host = ReturnType<typeof rpcOn>
async function read(host: Host, workspace: { projectId: string; workspaceId: string }, path: string, size: number) {
  const bytes = new Uint8Array(size)
  let version: string | undefined
  for (let offset = 0; offset < size; ) {
    const result = await host.workspace.files.readChunk(workspace.projectId, workspace.workspaceId, {
      path,
      offset,
      length: Math.min(REMOTE_WORKSPACE_CHUNK_BYTES, size - offset),
    })
    if (!result.success) throw Error('Workspace file unavailable')
    const part = result.data
    if (part.size !== size || (version !== undefined && version !== part.etag)) throw Error('Workspace file changed')
    const chunk = base64ToBytes(part.data)
    if (!chunk.length) throw Error('Incomplete workspace file')
    version = part.etag
    bytes.set(chunk, offset)
    offset += chunk.byteLength
  }
  return bytes
}

// No caller-supplied paths. Only an interactive selection on a currently available device can start a snapshot.
async function open(id: string) {
  if (!devices().some((d) => d.id === id && d.online)) throw Error('Device unavailable')
  const root = await findRemoteHostsBridge()?.pickFolder(id, '~')
  if (!root) return null
  const host = rpcOn(id)
  const workspace = await host.sessionTimeline.resolveFolderWorkspace(root)
  const again = () => readSelection(id, host, workspace, root)
  return { files: await again(), read: again }
}

async function readSelection(id: string, host: Host, workspace: { projectId: string; workspaceId: string }, root: string) {
  if (!devices().some((d) => d.id === id && d.online)) throw Error('Device unavailable')
  const list = await host.files.browseDirectory({ type: 'local', path: root })
  if (!list.success) throw Error('Directory unavailable')
  const files: File[] = []
  let total = 0
  for (const entry of list.data) {
    if (entry.type !== 'file' || !entry.size || !/^[^./\\][^/\\]*\.(txt|md|csv|html|json|pdf|docx|xlsx|pptx)$/i.test(entry.name)) continue
    const path = root.replace(/[\\/]$/, '') + '/' + entry.name
    if (entry.path.replaceAll('\\', '/') !== path.replaceAll('\\', '/')) throw Error('Unexpected directory entry')
    total += entry.size
    if (total > 20_000_000 || files.length >= 250) throw Error('Selection too large')
    files.push(new File([await read(host, workspace, path, entry.size)], entry.name))
  }
  return files.sort((a,b) => a.name.localeCompare(b.name))
}

async function pick(id: string) {
  return (await open(id))?.files ?? null
}

export const pickedDirectory = { devices, subscribe: subscribeRemoteHostDevices, pick, open }
