import { classifyFileLink } from '@gugu/core/shared/ui/guguLink'
import { localFileUrlPath, showLocalPath } from '@/lib/messages/followMessageLink'
import type { LocalFile } from './fileTarget'
import { isWebLink } from '@/session/shared/link-menu'
import { openWebLink } from '@renderer/lib/open-web-link'
import { revealPathWithFailureToast } from '@renderer/lib/local-file-actions'
import { platform } from '@/platform'
import { allDirectoryRows, deviceSessionsOf, directoryDevices, liveDeviceSessions } from '@renderer/lib/remote-sessions/session-directory'
import { homeDirectory } from '@renderer/lib/machine-paths'
import { useReplica } from '@/lib/replica'
import { expandHomeTilde, isAbsolutePath, isPathInsideWorkspace, resolveWorkspacePath } from '@renderer/features/sessions/stores/workspace-path'
import type { MessageActionTarget } from './messageActionItems'

/** Where the files a message names by path are: `local` only when they are on this computer (its session runs here). */
export type LinkFilePlace = {
  local: boolean
  /** The working copy relative paths are read in, where it is known. */
  root?: string
  /** The working copy the files are in, for the default app. */
  workspace?: { projectId: string; workspaceId: string }
}

/**
 * The file a path names, and which of this computer's programs can take it. It must be on this computer and absolute once
 * read (`~/` as this computer's home, a relative path in the working copy); then each action has the main process's own
 * bound: Finder (`showItemInFolder`) only inside home, the default app (`openPath`) inside home or inside the task's
 * working copy. A row past its bound could only fail, so it is not offered. A path that cannot be read keeps the words it
 * was written with. Attachment card and link menu alike.
 */
/**
 * Holds this computer's home folder while messages show, so the first menu on a local file already knows it. Says
 * whether it is read: what is drawn from `placedFile` (a card's button) is drawn again when it is.
 */
export function useLinkHome(): boolean {
  return useReplica(homeDirectory, platform.kind === 'electron' ? [] : null).state === 'value'
}

export function placedFile(place: LinkFilePlace | null, named: string): { path: string; reveal: boolean; openWithApp: boolean } {
  const home = place?.local ? homeDirectory.peekValue() : undefined
  const path = named.startsWith('~/') ? (home ? expandHomeTilde(named, home) : named) : place ? resolveWorkspacePath(place.root, named) : named
  const reveal = !!home && isAbsolutePath(path) && isPathInsideWorkspace(home, path)
  const inWorkingCopy = !!place?.local && !!place.workspace && !!place.root && isAbsolutePath(path) && isPathInsideWorkspace(place.root, path)
  return { path, reveal, openWithApp: reveal || inWorkingCopy }
}

/** A placed file's menu target: absent where this computer can do nothing with it but copy its path. */
export function localFileOf({ path, reveal, openWithApp }: ReturnType<typeof placedFile>): LocalFile | undefined {
  if (!reveal && !openWithApp) return undefined
  return { kind: 'local', path, open: openWithApp, ...(reveal ? { reveal: () => void revealPathWithFailureToast(path) } : {}) }
}

/**
 * A group message's files are its sender's. The message does not say which of its tasks wrote it: the files are on this
 * computer only when every task of that agent of mine is here — and that is known only once every machine's list has been
 * read (one still loading may hold another task of it). A relative path is read in the task's working copy, which this
 * menu does not load: only an absolute one is offered to Finder.
 */
export function senderFilePlace(senderId: string | null | undefined): LinkFilePlace | null {
  const devices = directoryDevices(), live = liveDeviceSessions()
  const here = devices.find(device => device.is_current_device)?.device_id
  if (!senderId || !here || platform.kind !== 'electron') return null
  const read = devices.every(device => { const listed = deviceSessionsOf(device, live); return !listed.loading && listed.error === null })
  const tasks = allDirectoryRows().filter(row => row.session.agent?.userId === senderId)
  return { local: read && tasks.length > 0 && tasks.every(row => row.deviceId === here) }
}

type LinkActions = Pick<MessageActionTarget, 'linkKind' | 'fileSource' | 'onOpenLinkSystem' | 'onCopyLink'>

/**
 * The link rows of a message's menu (@@@link-menu) for the link under the pointer, in group and task messages alike: what
 * its click cannot do (its click opens it). A web link: the system browser, copy. A `file:` link: Finder, copy the path. A
 * file named by its path: — only when it is on this computer — its default app and Finder, then copy the path. Any other
 * link: copy.
 * `placeOf` is asked only for a path. `act` wraps each row's work (closing the menu, checking the page is still there). No link ⇒ no rows.
 */
export function messageLinkActions(link: HTMLAnchorElement | null, placeOf: () => LinkFilePlace | null, copy: (text: string) => void,
  act: (work: () => void) => () => void): LinkActions {
  const href = link?.getAttribute('href')
  if (!link || !href) return {}
  if (isWebLink(href)) return { linkKind: 'web', onOpenLinkSystem: act(() => openWebLink(href, 'system')), onCopyLink: act(() => copy(href)) }
  // A `file:` link is this computer's path, whoever sent it (`@@@local-file-url`): its file manager, and the path to copy.
  const localPath = localFileUrlPath(href)
  if (localPath) return { linkKind: 'path', fileSource: { kind: 'local', path: localPath, reveal: () => showLocalPath(localPath) }, onCopyLink: act(() => copy(localPath)) }
  const file = classifyFileLink(href)
  if (file.kind === 'group-file') return {
    linkKind: 'other', fileSource: { kind: 'item', itemId: file.itemId }, onCopyLink: act(() => copy(href)),
  }
  if (file.kind !== 'workspace-file') return { linkKind: 'other', onCopyLink: act(() => copy(href)) }
  const place = placeOf()
  const placed = placedFile(place, file.path), local = localFileOf(placed)
  return { linkKind: 'path', ...(local ? { fileSource: local } : {}), onCopyLink: act(() => copy(placed.path)) }
}

/** A chat menu's `act`: each row does its work, then closes the menu. */
export const closingAfter = (close: () => void) => (work: () => void) => () => { work(); close() }
