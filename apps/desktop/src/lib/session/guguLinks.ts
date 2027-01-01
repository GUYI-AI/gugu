import { getSupabaseUrl } from '@gugu/core/cloud/config'
import { parseGuguLink, type FilePlace, type GuguLinkTarget, type LinkPlace, type OpenTarget } from '@gugu/core/shared/ui/guguLink'
import type { ChatItem, MessageItem } from '@gugu/core/shared/types/chat'
import type { TabOpenIntent } from '@shared/view-state'
import type { ViewBox } from '@shared/extensions/app-runtime-protocol'
import type { SessionClickPlace } from '@shared/extensions/host-actions'
import { platform } from '../../platform'
import { notify } from '../notices'
import { loadPhoneHost } from '../phoneHost'
import { handlesServerLogin } from './inAppLinks'
import { resolveShareLinkRoute, type QrScanRoute } from './qrScanRoute'
import { isOwnLink } from '@gugu/core/shared/siteOrigin'
import { edition } from '@gugu/edition/shared'
import type { LinkOpenOutcome } from '../../session/shared/extensions/open-link'
import { readMobileShell } from '../../hooks/useMobileShell'

/** One shell request for a resolved target, shared by the main and session renderer roots. */
export const OPEN_LINK_TARGET = 'gugu:open-link-target'
export type SenderFile = { path: string; at?: FilePlace }
/** `beside`: a Ctrl/Cmd-click (a message's avatar): the sender's 1:1 opens beside what the screen view shows, as a row's does. */
type SenderChatTarget = { kind: 'sender'; userId: string; sourceChatId?: string; file?: SenderFile; beside?: true }
/** A share link (a group invite, a contact): it opens where a scan of its code does. */
type ShareLinkTarget = { kind: 'share'; route: QrScanRoute }
/** A sign-in link the edition takes (`isAccountLink`), whether the system opens it or a message carries it. */
type AccountLinkTarget = { kind: 'account-link'; link: string }
export type LinkNavigation = {
  target: GuguLinkTarget | SenderChatTarget | ShareLinkTarget | AccountLinkTarget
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
  /** The topic a phone closes onto this chat, the one it came from. */
  closes?: string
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

export type LinkSource = Pick<LinkNavigation, 'message' | 'restore' | 'fileName' | 'from' | 'intent' | 'chatId' | 'closes' | 'among' | 'origin'>
export function openLinkTarget(target: LinkNavigation['target'], source: LinkSource = {}): Promise<LinkPlace | 'own' | void> {
  return new Promise((resolve, reject) => {
    const detail: LinkNavigation = { target, ...source, resolve, reject }
    if (window.dispatchEvent(new CustomEvent(OPEN_LINK_TARGET, { detail, cancelable: true }))) reject(new Error('The chat shell is not ready to open this link'))
  })
}

// A malformed App-scheme one is still taken (`isAccountLink`): the edition says it is invalid.
const ownAccountLink = (raw: string) => edition.isAccountLink(raw) && (!URL.canParse(raw) || isOwnLink(new URL(raw)))

/** A click is parsed once here; main receives the target, not a URL to parse a second time. */
export function openLink(raw: string | OpenTarget, groupParticipantRequestId?: string, source?: Pick<LinkSource, 'message'>): Promise<boolean> | null {
  const route = typeof raw === 'string' ? resolveShareLinkRoute(raw) : null
  if (route) return openLinkTarget({ kind: 'share', route }).then(() => true)
  if (typeof raw === 'string' && ownAccountLink(raw)) return openLinkTarget({ kind: 'account-link', link: raw }).then(() => true)
  const target = typeof raw === 'string' ? parseGuguLink(raw, { supabaseUrl: handlesServerLogin(readMobileShell()) ? getSupabaseUrl() : undefined }) : raw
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
      throw new Error(await openFailureMessage(outcome))
    }
    return true
  } catch (error) {
    if (target.kind === 'file') throw new Error(await fileFailureMessage(target), { cause: error })
    throw error
  }
}

const OPEN_FAILURE = {
  'not-installed': 'appNotInstalled', disabled: 'appDisabled', 'no-such-tab': 'appNoSuchTab', 'no-session': 'appNoSession',
} as const

async function openFailureMessage({ reason, name, detail }: Extract<LinkOpenOutcome, { kind: 'failed' }>): Promise<string> {
  if (reason === 'open-failed') return `${name}: ${detail ?? reason}`
  const [{ i18n }] = await Promise.all([import('../../i18n'), import('../../i18n/registerLinksCatalog')])
  return i18n.t(`links:${OPEN_FAILURE[reason]}`, { name })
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
  const target = parseGuguLink(raw)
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
 * A link the OS handed the app: any web page can, so only what names a place in this app, or a share link (it only
 * opens where a scan of its code does, and the person confirms there), is opened; nothing is said of any other.
 * Sign-in answers and the edition's account links never come here (opened-link-mailbox.ts).
 */
export function followOpenedLink(raw: string): void {
  const target = resolveShareLinkRoute(raw) ? raw : parseGuguLink(raw)
  if (target) followLink(target)
}
