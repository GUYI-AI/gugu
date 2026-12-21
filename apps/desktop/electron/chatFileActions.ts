import { join } from 'node:path'
import type { FileContext, FileMetadata } from '@gugu/core/shared/fileResolver'
import type { ChatFileActions, FileOption } from '../shared/chat-file-actions'
import type { HostCatalog } from '../shared/host-localization'
import { sanitizeRemoteFileName } from './remoteFileOpen'

type Options = {
  downloads: string
  labels(): HostCatalog['fileActions']
  metadata(context: FileContext): Promise<FileMetadata>
  local(sha: string): Promise<string | null>
  programs(path: string): Promise<{ id: string; label: string }[]>
  withFile(context: FileContext, name: string, sha: string, run: (path: string) => Promise<void>): Promise<void>
  reveal(path: string): void
  copy(path: string): void
  open(path: string, handler: string): Promise<void>
}

/** Shared by the chat row, the viewer and the folder. A menu read never starts a download. */
export function chatFileActions(options: Options): ChatFileActions {
  return async (context, pick) => {
    const words = options.labels()
    const metadata = await options.metadata(context)
    if (metadata.status !== 'ready' || !metadata.revision.sha256) {
      if (!pick) return []
      throw new Error(words.unavailable)
    }
    const { sha256: sha, file_name: name } = metadata.revision
    if (pick && pick.sha !== sha) throw new Error(words.changed)
    const path = await options.local(sha)
    if (pick) {
      if (pick.action === 'copy') {
        if (!path) throw new Error(words.changed)
        options.copy(path)
      } else if (pick.action === 'open' || pick.action === 'reveal') {
        await options.withFile(context, name, sha, async file => {
          if (pick.action === 'open') await options.open(file, pick.handler)
          else options.reveal(file)
        })
      } else throw new Error(words.unavailable)
      return []
    }
    const system = process.platform === 'darwin' ? words.finder : process.platform === 'win32' ? words.explorer : words.manager
    const optionsForFile: FileOption[] = [{ label: path ? system : words.download.replace('{action}', system), pick: { sha, action: 'reveal' } }]
    const handlers = await options.programs(path ?? join(options.downloads, sanitizeRemoteFileName(name)))
    if (handlers.length) optionsForFile.push({ label: words.open, choices: handlers.map(handler => ({
      label: handler.label, pick: { action: 'open', handler: handler.id, sha },
    })) })
    if (path) optionsForFile.push({ label: words.path, pick: { sha, action: 'copy' } })
    return optionsForFile
  }
}
