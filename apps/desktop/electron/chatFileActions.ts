import { basename } from 'path'
import type { FileContext, FileMetadata } from '@gugu/core/shared/fileResolver'
import type { ChatFileActions, FileOption, FilePick } from '../shared/chat-file-actions'
import type { ChatFile, Keeping } from '../shared/keeping'
import type { HostCatalog } from '../shared/host-localization'
import { sanitizeRemoteFileName } from './remoteFileOpen'

type Options = {
  labels(): HostCatalog['fileActions']
  metadata(context: FileContext): Promise<FileMetadata>
  local(context: FileContext, sha: string): Promise<string | null>
  /** The one way out for the window `scope` (@@@keeping): `keepInWindow`. */
  keep(scope: number, file: ChatFile, run: (leave: Keeping) => Promise<{ saved: boolean }>): Promise<{ saved: boolean }>
  /** False: the person cancelled. */
  download(leave: Keeping, context: FileContext, name: string, sha: string, scope: number): Promise<boolean>
  programs(path: string | null, name: string): Promise<{ id: string; label: string; icon?: string }[]>
  withFile(leave: Keeping, context: FileContext, name: string, sha: string, run: (path: string) => Promise<void>): Promise<void>
  reveal(path: string): Promise<void>
  copy(path: string): Promise<void>
  open(path: string, handler: string): Promise<void>
}

/** Shared by the chat row, the viewer and the folder. A menu read never starts a download. */
export function chatFileActions(options: Options): ChatFileActions {
  return async (context, request, scope) => {
    // A native folder popup must supply a complete tree. Chat and preview can mount programs on demand.
    const pick = request === 'menu' ? undefined : request
    const words = options.labels()
    const metadata = await options.metadata(context)
    if (metadata.status !== 'ready' || !metadata.revision.sha256) {
      if (!pick) return []
      throw new Error(words.unavailable)
    }
    const { sha256: sha, file_name: name } = metadata.revision
    if (pick && pick.sha !== sha) throw new Error(words.changed)
    const path = await options.local(context, sha)
    if (pick) {
      await runFileAction(options, context, name, path, pick, scope)
      return []
    }
    const optionsForFile: FileOption[] = [path
      ? { label: fileManager(words), pick: { sha, action: 'reveal' } }
      : { label: words.download, pick: { sha, action: 'download' } }]
    const handlers = request === 'menu' ? [] : await options.programs(path, sanitizeRemoteFileName(name))
    if (handlers.length) optionsForFile.push({ label: words.open, choices: handlers.map(handler => ({
      label: handler.label, icon: handler.icon, pick: { action: 'open', handler: handler.id, sha },
    })) })
    if (path) optionsForFile.push(
      { label: words.path, pick: { sha, action: 'copy' } },
      { label: words.saveAs, pick: { sha, action: 'saveAs' } },
    )
    return optionsForFile
  }
}

const fileManager = (words: HostCatalog['fileActions']) =>
  process.platform === 'darwin' ? words.finder : process.platform === 'win32' ? words.explorer : words.manager

/** A row of a computer's own file: the host runs it on the path it resolved, so it carries no pick. */
export type LocalFileAction = { label: string; icon?: string; run: () => Promise<void> }
export type LocalFileOption = LocalFileAction | { label: string; choices: LocalFileAction[] }

/**
 * A file on this computer (a working copy's), in the same rows as a chat file's saved copy: its folder in the file manager,
 * and the programs the system opens it with (`programs`, as for a chat file). Its path is already this computer's.
 */
export function localFileActions(options: Pick<Options, 'labels' | 'programs' | 'reveal' | 'open'>) {
  return async (path: string): Promise<LocalFileOption[]> => {
    const words = options.labels()
    const handlers = await options.programs(path, basename(path))
    return [
      { label: fileManager(words), run: () => options.reveal(path) },
      ...(handlers.length ? [{ label: words.open, choices: handlers.map(handler => ({
        label: handler.label, icon: handler.icon, run: () => options.open(path, handler.id),
      })) }] : []),
    ]
  }
}

async function runFileAction(options: Options, context: FileContext, name: string, path: string | null, pick: FilePick, scope?: number) {
  const { sha } = pick
  switch (pick.action) {
    case 'download':
    case 'saveAs':
      if (scope === undefined || (pick.action === 'saveAs') !== !!path) break
      await options.keep(scope, { ref: context.ref, name, actor: context.actor }, async leave => ({ saved: await options.download(leave, context, name, sha, scope) }))
      return
    case 'open': {
      if (scope === undefined) break
      const open = (file: string) => options.open(file, pick.handler)
      await options.keep(scope, { ref: context.ref, name, actor: context.actor }, async leave => {
        await (path ? open(path) : options.withFile(leave, context, name, sha, open))
        return { saved: true }
      })
      return
    }
    case 'reveal':
      if (path) return options.reveal(path)
      break
    case 'copy':
      if (path) return options.copy(path)
      break
  }
  throw new Error(options.labels().changed)
}
