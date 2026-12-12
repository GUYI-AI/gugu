import { classifyFileLink } from '@gugu/core/shared/ui/guguLink'
import { isWebLink } from '@/session/shared/link-menu'
import { openWebLink } from '@renderer/lib/open-web-link'
import { openPathWithFailureToast, revealPathWithFailureToast } from '@renderer/lib/local-file-actions'
import { platform } from '@/platform'
import { allDirectoryRows, deviceSessionsOf, directoryDevices, liveDeviceSessions } from '@renderer/lib/remote-sessions/session-directory'
import { homeDirectory } from '@renderer/lib/machine-paths'
import { expandHomeTilde, isAbsolutePath, isPathInsideWorkspace, resolveWorkspacePath } from '@renderer/features/sessions/stores/workspace-path'
import type { MessageActionTarget } from './messageActionItems'
export { selectLinkForMenu } from '@/lib/selectLinkForMenu'

/** Where the files a message names by path are: `local` only when they are on this computer (its session runs here). */
export type LinkFilePlace = {
  local: boolean
  /** The working copy relative paths are read in, where it is known. */
  root?: string
  /** The working copy the files are in, for the default app. */
  workspace?: { projectId: string; workspaceId: string }
}

/**
 * The file a path names, and whether this computer's Finder and default app can take it (`here`): it is on this computer,
 * absolute once read (`~/` as this computer's home, a relative path in the working copy), and inside home — the main
 * process refuses anything outside home (`showItemInFolder`), so a row there could only fail. A path that cannot be read
 * keeps the words it was written with. Attachment card and link menu alike.
 */
export function placedFile(place: LinkFilePlace | null, named: string): { path: string; here: boolean } {
  const home = place?.local ? homeDirectory.peekValue() : undefined
  if (place?.local && home === undefined) void homeDirectory.prefetch()
  const path = named.startsWith('~/') ? (home ? expandHomeTilde(named, home) : named) : place ? resolveWorkspacePath(place.root, named) : named
  return { path, here: !!home && isAbsolutePath(path) && isPathInsideWorkspace(home, path) }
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

type LinkActions = Pick<MessageActionTarget, 'linkKind' | 'onOpenLink' | 'onOpenLinkSystem' | 'onOpenLinkWithApp' | 'onRevealLink' | 'onCopyLink'>

/**
 * The link rows of a message's menu (@@@link-menu) for the link under the pointer, in group and task messages alike. A web
 * link: its own click (Gugu's browser), the system browser, copy. A file named by its path: its own click (the side panel),
 * then — only when it is on this computer — its default app and Finder, then copy the path. Any other link: open, copy.
 * `placeOf` is asked only for a path. `act` wraps each row's work (closing the menu, checking the page is still there). No link ⇒ no rows.
 */
export function messageLinkActions(link: HTMLAnchorElement | null, placeOf: () => LinkFilePlace | null, copy: (text: string) => void,
  act: (work: () => void) => () => void): LinkActions {
  const href = link?.getAttribute('href')
  if (!link || !href) return {}
  const open = act(() => link.click())
  if (isWebLink(href)) return { linkKind: 'web', onOpenLink: open, onOpenLinkSystem: act(() => openWebLink(href, 'system')), onCopyLink: act(() => copy(href)) }
  const file = classifyFileLink(href)
  if (file.kind !== 'workspace-file') return { linkKind: 'other', onOpenLink: open, onCopyLink: act(() => copy(href)) }
  const place = placeOf()
  const { path, here } = placedFile(place, file.path)
  return {
    linkKind: 'path', onOpenLink: open,
    ...(here ? { onOpenLinkWithApp: act(() => void openPathWithFailureToast(path, place?.workspace)), onRevealLink: act(() => void revealPathWithFailureToast(path)) } : {}),
    onCopyLink: act(() => copy(path)),
  }
}

/** A chat menu's `act`: each row does its work, then closes the menu. */
export const closingAfter = (close: () => void) => (work: () => void) => () => { work(); close() }
