import { fileUrlToMachinePath } from '@shared/preview/remote-page-url'
import type { OpenTarget } from '@gugu/core/shared/ui/guguLink'
import { followLink, type LinkSource } from '../guguLinks'
import { notify } from '../notices'
import { platform } from '../../platform'
import { rendererLogger } from '../log'
import { messageForUser } from '../userFacingError'

const log = rendererLogger('message-link')

/**
 * A link clicked in a message — a chat bubble, a session transcript, a Markdown file shown as one: a `file:` link is this
 * computer's path (`@@@local-file-url`); anything else as `followLink` takes it. A page preview keeps its own `file:`
 * handling (`followLink` leaves `file:` to it).
 */
export function followMessageLink(raw: string | OpenTarget, source?: Pick<LinkSource, 'message'>): boolean {
  const localPath = typeof raw === 'string' ? localFileUrlPath(raw) : null
  if (localPath) { showLocalPath(localPath); return true }
  return source ? followLink(raw, source) : followLink(raw)
}

// A `file:` URL naming an absolute path on this computer (`file:///…`, `file://localhost/…`, `file:/…`, `file:///C:/…`).
// `file://host/…` names another computer's, `file:x` no absolute path: neither is one.
const LOCAL_FILE_URL = /^file:(?:\/\/(?:localhost)?)?\/(?!\/)/i

/**
 * @@@local-file-url — the path a `file:` link names, read on the computer it is clicked on: whoever sent the message and
 * from whichever machine (an agent elsewhere may tell its person where a file is on their own computer). ❌ Asking the
 * sender, its device or its working copy. Null: not such a link.
 */
export function localFileUrlPath(href: string): string | null {
  const url = href.trim()
  return LOCAL_FILE_URL.test(url) ? fileUrlToMachinePath(url) : null
}

/**
 * Shows a path of this computer in its file manager — main's `openIn` Finder: a folder opens, anything else (an app, a
 * script) is only selected, never run — or says it is not on this computer. A phone has none of the computer's files.
 */
export function showLocalPath(path: string): void {
  void (async () => {
    const [{ i18n }] = await Promise.all([import('../../i18n'), import('../../i18n/registerLinksCatalog')])
    if (platform.kind !== 'electron') { notify({ tier: 'error', title: i18n.t('links:fileNotOnThisComputer'), description: path }); return }
    const { rpc } = await import('../../session/renderer/lib/ipc')
    const result = await rpc.app.openIn({ app: 'finder', path })
    if (result.success) return
    if (result.missing) { notify({ tier: 'error', title: i18n.t('links:fileNotOnThisComputer'), description: path }); return }
    // The system's own words go to the log; the person reads what they can act on.
    log.error({ err: result.error, path }, 'showing a local path failed')
    notify({ tier: 'error', title: i18n.t('links:fileShowFailed'), description: messageForUser(result.error) })
  })().catch((error: unknown) => {
    log.error({ err: error, path }, 'showing a local path failed')
    notify({ tier: 'error', title: messageForUser(error) })
  })
}
