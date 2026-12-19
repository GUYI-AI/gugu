import { getSupabaseUrl } from '@gugu/core/cloud/config'
import { parseGuguLink, type FilePlace, type GuguLinkTarget, type LinkPlace, type OpenTarget } from '@gugu/core/shared/ui/guguLink'
import type { ChatItem, MessageItem } from '@gugu/core/shared/types/chat'
import type { TabOpenIntent } from '@shared/view-state'
import type { ViewBox } from '@shared/extensions/app-runtime-protocol'
import { fileUrlToMachinePath } from '@shared/preview/remote-page-url'
import type { SessionClickPlace } from '@shared/extensions/host-actions'
import { platform } from '../../platform'
import { notify } from '../notices'
import { loadPhoneHost } from '../phoneHost'
import { readMobileShell } from '../../hooks/useMobileShell'

/** One shell request for a resolved target, shared by the main and session renderer roots. */
export const OPEN_LINK_TARGET = 'gugu:open-link-target'
export type SenderFile = { path: string; at?: FilePlace }
/** `beside`: a Ctrl/Cmd-click (a message's avatar): the sender's 1:1 opens beside what the screen view shows, as a row's does. */
export type SenderChatTarget = { kind: 'sender'; userId: string; sourceChatId?: string; file?: SenderFile; beside?: true }
export type LinkNavigation = {
  target: GuguLinkTarget | SenderChatTarget
  /** The message it was clicked in: its chat is where a file's tab waits for the host's answer. */
  message?: MessageItem
  restore?: () => void
  /** A file's name as the click knew it: its waiting tab's title. */
  fileName?: string
  /**
   * Where it was asked: the chat an App page is drawn in, and its tab when it is a chat's panel page (the file's tab
   * then waits beside it, as the page's next page). What it opens shows there (`chatShowingFile`).
   */
  from?: { chatId: string; tabId?: string } | SessionClickPlace
  intent?: TabOpenIntent
  /** The chat the asker named the file in: it must be there. */
  chatId?: string
  /** API 57 (`openingViewOf`): the files an App page showed with it, and the clicked picture's box on the window. */
  among?: string[]
  origin?: ViewBox
  resolve(opened?: LinkPlace | 'own'): void
  reject(error: unknown): void
}

/**
 * The chat whose folder a conversation shows — the one answer every way of opening a file asks (a link, an App's
 * `files.openWith`, an App opened in a chat). A group shows its own; a topic, its source group's; a private chat with an
 * agent, that agent's one folder (`privateChatFolder`: its birth group's, or its parent's, else the private chat's own —
 * `agentFolderChat`); any other private chat, its own. Null: the conversation is not known (look it up; ❌ read as another).
 */
export function folderChatOf(row: Pick<ChatItem, 'id' | 'kind' | 'source_chat_id'> | undefined, privateChatFolder: (chatId: string) => string | null): string | null {
  if (!row) return null
  if (row.kind === 'topic') return row.source_chat_id ?? null
  if (row.kind === 'dm') return privateChatFolder(row.id) ?? row.id
  return row.id
}

/**
 * The chat a file (or an App of a folder) shows in: where it was asked, when that conversation shows the folder the
 * file's chat shows (`folderChatOf` of both) — the file's own chat, a topic of it, or the private chat of an agent born
 * there — and the file's own chat otherwise (asked nowhere: a banner, a URL from the OS; or a forwarded file of another
 * chat). Opening a file never moves the person out of the conversation they asked it in.
 */
export function chatShowingFile(askedIn: string | null | undefined, fileChat: string, folderOf: (chatId: string) => string | null): string {
  return askedIn && folderOf(askedIn) === (folderOf(fileChat) ?? fileChat) ? askedIn : fileChat
}

/** Where a page's `files.openWith` answer shows (`chatShowingFile`), with the asking tab when it shows in the page's chat. */
export function openWithPlace(detail: { askedIn?: string; chatId: string; from?: string }, folderOf: (chatId: string) => string | null): { chatId: string; from?: string } {
  const chatId = chatShowingFile(detail.askedIn, detail.chatId, folderOf)
  return detail.from && (detail.askedIn === undefined || detail.askedIn === chatId) ? { chatId, from: detail.from } : { chatId }
}

/** The person asked for something else before this open arrived: nothing failed, and no notice is owed for it. */
export class OpenSuperseded extends Error { constructor() { super('The file opening was superseded') } }
/** Which App opens the file could not be asked: this computer is offline. Only the latest request is told so. */
export class OpenOffline extends Error { constructor(cause: unknown) { super('The file opener could not be asked offline', { cause }) } }

export type LinkSource = Pick<LinkNavigation, 'message' | 'restore' | 'fileName' | 'from' | 'intent' | 'chatId' | 'among' | 'origin'>
export function openLinkTarget(target: GuguLinkTarget | SenderChatTarget, source: LinkSource = {}): Promise<LinkPlace | 'own' | void> {
  return new Promise((resolve, reject) => {
    const detail: LinkNavigation = { target, ...source, resolve, reject }
    if (window.dispatchEvent(new CustomEvent(OPEN_LINK_TARGET, { detail, cancelable: true }))) reject(new Error('The chat shell is not ready to open this link'))
  })
}

/** A click is parsed once here; main receives the target, not a URL to parse a second time. */
export function openLink(raw: string | OpenTarget, groupParticipantRequestId?: string, source?: Pick<LinkSource, 'message'>): Promise<boolean> | null {
  const target = typeof raw === 'string' ? parseGuguLink(raw, { supabaseUrl: readMobileShell() ? getSupabaseUrl() : undefined }) : raw
  if (!target) return null
  return groupParticipantRequestId || source ? openTarget(target, groupParticipantRequestId, source) : openTarget(target)
}

export async function openTarget(target: OpenTarget, groupParticipantRequestId?: string, source?: Pick<LinkSource, 'message'>): Promise<boolean> {
  if (target.kind === 'widget') {
    const [{ readMessageReference }, { getCurrentAuthUserId }] = await Promise.all([import('../widgetRegistry'), import('../supabase')])
    const account = await getCurrentAuthUserId()
    const origin = await readMessageReference(target, account)
    if (account !== await getCurrentAuthUserId()) return true
    if (origin.status !== 'readable') throw new Error('Widget reference is unavailable')
    await openLinkTarget({ kind: 'chat', chatId: origin.message.chat_id, messageId: origin.message.id })
    return true
  }
  try {
    const outcome = platform.kind === 'electron'
      ? await (await import('../../session/renderer/lib/ipc')).rpc.extensions.openLink({ target, ...(groupParticipantRequestId ? { groupParticipantRequestId } : {}), ...(source ? { source } : {}) })
      : await (await loadPhoneHost()).openPhoneLink(target, source)
    if (outcome.kind === 'not-gugu-link') return false
    if (outcome.kind === 'failed') {
      if (target.kind === 'session' && outcome.reason === 'no-session') {
        const { i18n } = await import('../../i18n')
        throw new Error(i18n.t('messaging:agent.turnFailure.reply.sessionUnavailable'))
      }
      throw new Error(`${outcome.name}: ${outcome.detail ?? outcome.reason}`)
    }
    return true
  } catch (error) {
    if (target.kind === 'file') throw new Error(await fileFailureMessage(target), { cause: error })
    throw error
  }
}

async function fileFailureMessage(target: Extract<GuguLinkTarget, { kind: 'file' }>): Promise<string> {
  const [{ i18n }, { fileMetadata }] = await Promise.all([
    import('../../i18n'), import('../fileAccess'), import('../../i18n/registerLinksCatalog'),
  ])
  const file = await Promise.resolve().then(() => fileMetadata(target.itemId)).catch(() => null)
  const key = file?.status === 'ready' && file.revision.source === 'local' && file.revision.host_online === false
    ? 'fileHostOffline'
    : file && file.status !== 'ready' ? 'fileMissing' : 'fileOpenFailed'
  return i18n.t(`links:${key}`)
}

/**
 * A link Ctrl/Cmd-clicked: a chat or a session opens beside what the screen view shows, the way a Ctrl/Cmd-click on its
 * row does (the same session-page request). A message link and anything else open as a plain click would.
 */
export function besideLink(raw: string): string | OpenTarget {
  const target = parseGuguLink(raw, { supabaseUrl: readMobileShell() ? getSupabaseUrl() : undefined })
  return (target?.kind === 'chat' && !target.messageId) || target?.kind === 'session' ? { ...target, beside: true } : raw
}

let followed = 0
/**
 * DOM callers claim synchronously; the one promise reports a failure through the existing notice host. A link followed
 * since took its place (a second tap supersedes the first): only the latest one speaks.
 */
export function followLink(raw: string | OpenTarget, source?: Pick<LinkSource, 'message'>): boolean {
  const opened = source ? openLink(raw, undefined, source) : openLink(raw)
  if (!opened) return false
  const asked = ++followed
  void opened.catch((error: unknown) => { if (asked === followed) notify({ tier: 'error', title: error instanceof Error ? error.message : String(error) }) })
  return true
}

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
    notify(result.missing
      ? { tier: 'error', title: i18n.t('links:fileNotOnThisComputer'), description: path }
      : { tier: 'error', title: i18n.t('links:fileShowFailed'), description: result.error })
  })().catch((error: unknown) => notify({ tier: 'error', title: error instanceof Error ? error.message : String(error) }))
}
