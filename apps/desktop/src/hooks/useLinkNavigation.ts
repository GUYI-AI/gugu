import { useEffect, useRef } from 'react'
import { useTranslation } from 'react-i18next'
import '../i18n/registerLinksCatalog'
import type { ChatItem } from '@gugu/core/shared/types/chat'
import type { ContactUser } from '@gugu/core/shared/types/contacts'
import { chatShowingFile, folderChatOf, OPEN_LINK_TARGET, OpenOffline, OpenSuperseded, type LinkNavigation } from '../lib/guguLinks'
import { link } from '../lib/connection/link'
import { privateChatFolderChat } from '../lib/sessionConversation'
import { askedSince, asksSoFar, beginWait, endWait, revealChatWorkspaceMessage } from '../session/renderer/features/chats/chat-tabs/chat-layouts'
import type { ExtensionAppDetailLink, GuguLinkTarget, LinkPlace } from '@gugu/core/shared/ui/guguLink'
import type { AppOpenWithDetail } from '../session/shared/extensions/app-runtime-protocol'
import { readMobileShell } from './useMobileShell'
import { opensInImageViewer } from '../lib/imageViewer'
import { chatFileMetadata } from '../lib/fileMetadataReplica'
import { SERVER_LOGIN_APPROVE_EVENT } from '../lib/inAppLinks'
import type { QrScanRoute } from '../lib/qrScanRoute'
import { teamInvitation } from '../features/team/invitation'
import { UI_EVENTS } from '../lib/uiEvents'
import { readableTopic } from '../lib/readableTopic'
import { chatService } from '../lib/chat'
import { askReveal } from './useSourceMessageReveal'
import { resolveChatId } from '../lib/chatSummariesBridge'
import { personProfile } from '../lib/contactsReplicas'
import { readIdentityDirectoryBridge } from '../lib/identityDirectoryBridge'
import { openOwnedAgentFile } from '../lib/ownedAgentConversation'

interface LinkNavigationState {
  ownerId: string
  /** Read when a link opens: the shell does not subscribe to the chat list for this. */
  chats: () => readonly ChatItem[]
  /** A conversation the list does not hold yet (just made, just joined): its row, read now. */
  readChat: (chatId: string) => Promise<ChatItem | undefined>
  /** `beside`: a Ctrl/Cmd-click, beside what the screen view shows. */
  openChat: (chatId: string, beside?: boolean) => string | void
  /** A phone's topic is closed onto the private chat with an agent of mine it came from. False: `chatId` is no such chat. */
  closeTopicOntoAgent?: (chatId: string, topic: string) => boolean
  openSender?: (sender: ContactUser, sourceChatId?: string, beside?: boolean) => Promise<void> | void
  openFile: (chatId: string, target: Extract<GuguLinkTarget, { kind: 'file' }>, source: Pick<LinkNavigation, 'message' | 'restore' | 'from'>, opener: AppOpenWithDetail) => void | Promise<void>
  openApp: (chatId: string, appId: string, tab: string) => void
  openAppDetail?: (target: ExtensionAppDetailLink) => void | Promise<void>
  openOwnApp: (appId: string, tab: string) => void
  /** A share link's route: where a scan of the same code goes (the group's join confirm, the add-friend search). */
  openShareRoute: (route: QrScanRoute) => void
}

type LinkTarget = LinkNavigation['target']
type LinkFileTarget = Extract<LinkTarget, { kind: 'file' }>
type LinkTranslate = ReturnType<typeof useTranslation<'links'>>['t']
type LinkOpenResult = LinkPlace | 'own' | undefined

/** The navigation belongs to the chat shell, not a Markdown renderer or an agent. */
export function useLinkNavigation(input: LinkNavigationState) {
  const current = useRef(input)
  current.current = input
  const { t } = useTranslation('links')
  const messages = useRef({ t })
  messages.current = { t }
  useEffect(() => listenForLinkNavigation(() => current.current, () => messages.current.t), [])
}

function listenForLinkNavigation(readState: () => LinkNavigationState, readTranslate: () => LinkTranslate): () => void {
  let generation = 0
  // The file being opened now: asked for again before it is up (a second click), the ask joins it — one open, one answer.
  let opening: { file: string; done: Promise<LinkOpenResult> } | null = null
  const receive = (event: Event) => {
    const request = (event as CustomEvent<LinkNavigation>).detail
    if (!request) return
    event.preventDefault()
    const file = request.target.kind === 'file' ? JSON.stringify(request.target) : null
    if (file && opening?.file === file) { void opening.done.then(request.resolve, request.reject); return }
    ++generation
    const asked = generation
    const owner = readState().ownerId
    const state = readState()
    const isCurrent = () => asked === generation && readState().ownerId === state.ownerId
    const done: Promise<LinkOpenResult> = routeLinkRequest(request, state, isCurrent, readTranslate).catch((error: unknown) => {
      if ((asked !== generation || owner !== readState().ownerId) && request.target.kind !== 'file') return undefined
      // A file asked for since superseded says nothing, its failure (offline or other) included: the newer one is shown.
      if (!isCurrent()) throw new OpenSuperseded()
      // A file that did not open is not a deleted message: say so plainly (its cause stays on the error for App pages).
      if (error instanceof OpenOffline) throw error
      throw error instanceof OpenSuperseded ? error : targetError(request.target, error, readTranslate())
    }).finally(() => { if (opening?.done === done) opening = null })
    opening = file ? { file, done } : null
    void done.then(request.resolve, request.reject)
  }
  window.addEventListener(OPEN_LINK_TARGET, receive)
  return () => { generation++; window.removeEventListener(OPEN_LINK_TARGET, receive) }
}

function routeLinkRequest(
  request: LinkNavigation, state: LinkNavigationState, isCurrent: () => boolean, readTranslate: () => LinkTranslate,
): Promise<LinkOpenResult> {
  const { target } = request
  switch (target.kind) {
    case 'sender': return openSenderTarget(target, state, readTranslate)
    case 'file': return openFileTarget(request, target, state, isCurrent)
    case 'app': return openAppTarget(target, state)
    case 'app-detail':
    case 'agent-app-detail': return openAppDetailTarget(target, state, isCurrent)
    // The host's task list brings up sessions (openLinkWith → its sessionProject / bringUp).
    case 'session': return Promise.resolve(undefined)
    case 'server-login': return openServerLoginTarget(target)
    case 'share': state.openShareRoute(target.route); return Promise.resolve(undefined)
    case 'team-invitation': teamInvitation.receive(target.link); return Promise.resolve(undefined)
    case 'chat': return openChatTarget(target, state, isCurrent, request.closes)
    default: return Promise.reject(new Error('This target is not available in the chat shell'))
  }
}

async function openSenderTarget(
  target: Extract<LinkTarget, { kind: 'sender' }>, state: LinkNavigationState, readTranslate: () => LinkTranslate,
): Promise<'own'> {
  const held = () => readIdentityDirectoryBridge()?.getSnapshot()?.[target.userId]
  // Somebody never met in a conversation may not be held yet. A read that fails has logged why; they stay unavailable.
  if (!held() && !target.file) await personProfile.prefetch(target.userId)
  const sender = held()
  if (!target.file && (!sender || !state.openSender)) throw new Error(readTranslate()('unavailable'))
  let sourceChatId: string | undefined
  if (target.sourceChatId && !readMobileShell()) {
    const source = state.chats().find(chat => chat.id === target.sourceChatId)
    if (!source || (source.kind !== 'group' && source.kind !== 'topic')) throw new Error(readTranslate()('unavailable'))
    sourceChatId = (source.kind === 'topic' ? source.source_chat_id : source.id) ?? undefined
    if (!sourceChatId) throw new Error(readTranslate()('unavailable'))
  }
  // Only an agent of this person's has a task here to read its path in.
  if (target.file) {
    if (!openOwnedAgentFile(target.userId, sourceChatId, target.file)) throw new Error(readTranslate()('fileOnSenderMachine'))
  // Beside: their 1:1 of its own, next to what the screen shows (❌ a participant inside the group it was clicked in).
  } else if (target.beside) await state.openSender!(sender!, undefined, true)
  else if (sourceChatId) await state.openSender!(sender!, sourceChatId)
  else await state.openSender!(sender!)
  return 'own' as const
}

async function openFileTarget(
  request: LinkNavigation, target: LinkFileTarget, state: LinkNavigationState, isCurrent: () => boolean,
): Promise<undefined> {
  const { here, from, intent } = linkFileContext(request)
  const wait = waitForLinkFile(request, target, { here, from, intent })
  const mark = asksSoFar()
  try {
    // One answer from the host: the file's chat, what it is and who opens it. The chat opens what was answered.
    const opener = await askFileOpener(request, target, isCurrent)
    // Access is resolved against the file's own chat; it shows where it was asked when that conversation shows the same
    // folder (`folderChatOf`) — a conversation not listed here yet is read first, never taken for another group's.
    const { folderOf, holderOf } = await folderLookup([here, opener.chatId], state)
    if (!isCurrent()) throw new OpenSuperseded()
    // The chat that holds the file: a topic's file is its source's (asked nowhere, the source comes up, ❌ the topic).
    const resourceChat = holderOf(opener.chatId)
    const chatId = chatShowingFile(here, resourceChat, folderOf)
    // Something else was asked of that chat while the host answered (a file from an App's list, another link): it is
    // the one the chat opens.
    if (askedSince(chatId, mark)) throw new OpenSuperseded()
    // Another chat's file (a forwarded one): nothing waits here; that chat comes up with it.
    if (wait && chatId !== here) endWait(here!, wait)
    await state.openFile(chatId, target, request, {
      ...opener,
      ...linkFilePlacement(request, chatId, resourceChat, { here, from, intent, wait }),
    })
    window.dispatchEvent(new CustomEvent(UI_EVENTS.chatAsked, { detail: { chatId } }))
    return
  } finally {
    // Not turned into the file (failed, superseded, picked, another chat's): its waiting page goes.
    if (wait) endWait(here!, wait)
  }
}

/**
 * Asked in a chat (an App page naming it): the file must be in that chat's folder — the host reads a topic as its source.
 * @@@open-offline - the opener is the backend's answer: one that could not be had offline is said as that, and only that.
 * The system offline already, it is not asked (a request there hangs until its deadline: 30 s on a phone).
 */
async function askFileOpener(request: LinkNavigation, target: LinkFileTarget, isCurrent: () => boolean): Promise<AppOpenWithDetail> {
  const { appsHere } = await import('../components/appSlot/appsHere')
  if (!appsHere) throw new Error('The file opener is unavailable')
  // Not asked only when the system itself says offline: a link down on one unanswered request may still be answered.
  if (!link.online()) throw new OpenOffline(new Error('offline'))
  const found = await appsHere.groupFileOpener(linkFileLookupArgs(request, target, request.chatId)).catch((error: unknown) => {
    throw isCurrent() && link.state() === 'down' ? new OpenOffline(error) : error
  })
  if (!isCurrent()) throw new OpenSuperseded()
  if (found.success && found.data) return found.data
  throw openerFailure(found)
}

/** A definite answer (not there, not yours, …) is that answer even if the line dropped as it came: only a failure that
 * names nothing (`failed`, `unavailable`, no code) is the line's. */
function openerFailure(found: { error?: string; code?: unknown }): Error {
  const code = typeof found.code === 'string' ? found.code : undefined
  if ((code === undefined || code === 'failed' || code === 'unavailable') && link.state() === 'down') return new OpenOffline(found)
  return Object.assign(new Error(found.error || 'File reference is unavailable'), code ? { code } : {})
}

function linkFileContext(request: LinkNavigation) {
  // Where it was asked: the page that asked (its chat), or the chat of the message it was clicked in. A session page is
  // no chat: nothing waits in a chat for it, the file's own chat is the one it shows (MainLayout hosts it on the page).
  const { intent } = request
  const from = request.from && !('kind' in request.from) ? request.from : undefined
  const here = from?.chatId ?? request.message?.chat_id
  return { here, from, intent }
}

/**
 * The folder each of these conversations shows (`folderChatOf`). One not in the list yet (a topic just opened, a chat
 * just joined) is read now; one that cannot be read fails the open, said — ❌ taken for another group's and jumped to.
 */
async function folderLookup(chatIds: ReadonlyArray<string | null | undefined>, state: LinkNavigationState): Promise<{
  folderOf: (chatId: string) => string | null
  holderOf: (chatId: string) => string
}> {
  const rows = new Map<string, ChatItem>()
  for (const chatId of new Set(chatIds.filter((id): id is string => !!id))) {
    const row = state.chats().find((chat) => chat.id === chatId) ?? await readUnlistedChat(chatId, state)
    if (!row) throw new Error('This conversation could not be read here, so where the file shows is not known')
    rows.set(chatId, row)
  }
  return {
    folderOf: (chatId) => folderChatOf(rows.get(chatId), privateChatFolderChat),
    // The chat a file of this chat is kept in: a topic's, its source; any other chat, itself (no agent's folder: a file
    // already in a private chat stays there).
    holderOf: (chatId) => folderChatOf(rows.get(chatId), () => null) ?? chatId,
  }
}

type LinkFileContext = ReturnType<typeof linkFileContext>

function waitForLinkFile(
  request: LinkNavigation, target: LinkFileTarget, { here, from, intent }: Pick<LinkFileContext, 'here' | 'from' | 'intent'>,
): ReturnType<typeof beginWait> | null {
  // A picture opens over the chat in the image viewer, so only a file known not to be one gets a waiting page in the
  // chat where it was requested — ❌ a page put up before the answer says it is a picture, then taken down (a flash).
  // A click that does not name its file (a link in a message) is named by what its pill already read.
  if (!here) return null
  const read = chatFileMetadata.peekValue(target.itemId)
  const known = read?.status === 'ready' ? read.revision : null
  const fileName = request.fileName ?? known?.file_name
  if (!fileName || opensInImageViewer(fileName, known?.content_type)) return null
  return beginWait(here, {
    itemId: target.itemId,
    fileName,
    ...(request.message ? { message: request.message } : {}),
    ...(from?.tabId ? { from: from.tabId } : {}),
    ...(intent ? { intent } : {}),
  })
}

function linkFileLookupArgs(request: LinkNavigation, target: LinkFileTarget, fileChat: string | undefined) {
  return {
    itemId: target.itemId,
    ...(fileChat ? { chatId: fileChat } : {}),
    ...(target.at ? { at: target.at } : {}),
    ...(request.among ? { among: request.among } : {}),
  }
}

function linkFilePlacement(
  request: LinkNavigation, chatId: string, resourceChat: string,
  { here, from, intent, wait }: Pick<LinkFileContext, 'here' | 'from' | 'intent'> & { wait: ReturnType<typeof waitForLinkFile> },
): Partial<AppOpenWithDetail> {
  return {
    ...(chatId !== resourceChat ? { chatId } : {}),
    ...(wait && chatId === here ? { wait } : {}),
    ...(intent ? { intent } : {}),
    ...(from?.tabId && from.chatId === chatId ? { from: from.tabId } : {}),
    ...(request.origin ? { origin: request.origin } : {}),
  }
}

async function openAppTarget(target: Extract<LinkTarget, { kind: 'app' }>, state: LinkNavigationState): Promise<LinkOpenResult> {
  if (!target.place) { state.openOwnApp(target.extensionId, target.tab); return 'own' as const }
  if (target.place && 'chat' in target.place) {
    const chatId = target.place.chat
    if (!state.chats().some((row) => row.id === chatId)) throw new Error('App chat is unavailable')
    state.openApp(chatId, target.extensionId, target.tab)
    window.dispatchEvent(new CustomEvent(UI_EVENTS.chatAsked, { detail: { chatId } }))
    return { chat: chatId }
  }
  throw new Error('This target is not available in the chat shell')
}

async function openAppDetailTarget(
  target: Extract<LinkTarget, { kind: 'app-detail' | 'agent-app-detail' }>, state: LinkNavigationState, isCurrent: () => boolean,
): Promise<undefined> {
  if (readMobileShell()) {
    if (target.kind === 'agent-app-detail' || !state.openAppDetail) {
      const { translateSessionMessage } = await import('../session/renderer/localization/locale-store')
      throw new Error(translateSessionMessage('apps.appLinkOnPhone'))
    }
    await state.openAppDetail(target)
  } else {
    const { openAppDetailLink } = await import('../session/renderer/features/apps/app-detail-link')
    await openAppDetailLink(target, state.ownerId, isCurrent)
  }
  return
}

async function openServerLoginTarget(target: Extract<LinkTarget, { kind: 'server-login' }>): Promise<undefined> {
  if (window.dispatchEvent(new CustomEvent(SERVER_LOGIN_APPROVE_EVENT, { detail: { code: target.code }, cancelable: true }))) throw new Error('No login approval page in this shell')
}

class UnavailableChatReference extends Error {}

async function readUnlistedChat(chatId: string, state: LinkNavigationState): Promise<ChatItem | undefined> {
  // A topic's identity and a joined conversation's inbox row are independent reads. Either can identify the target.
  let topicReadError: unknown
  const topic = await readableTopic.reread(chatId).catch((error: unknown) => { topicReadError = error })
  const chat = topic ?? await state.readChat(chatId)
  if (!chat && topicReadError) throw topicReadError
  return chat
}

async function openChatTarget(
  target: Extract<LinkTarget, { kind: 'chat' }>, state: LinkNavigationState, isCurrent: () => boolean, closes?: string,
): Promise<undefined> {
  const chatId = resolveChatId(target.chatId) ?? target.chatId
  const chat = state.chats().find((row) => row.id === chatId) ?? await readUnlistedChat(chatId, state)
  if (!chat) throw new UnavailableChatReference('Conversation reference is unavailable')
  if (target.messageId) {
    const message = await chatService.getMessageById(target.messageId, state.ownerId)
    if (!message || message.chat_id !== chat.id || message.retracted_at) throw new UnavailableChatReference('Message reference is unavailable')
  }
  if (!isCurrent()) return
  const viewportKey = closes && state.closeTopicOntoAgent?.(chat.id, closes) ? 'tasks' : state.openChat(chat.id, target.beside === true)
  if (target.messageId) {
    revealChatWorkspaceMessage(chat.id)
    askReveal(chat.id, target.messageId, viewportKey || undefined)
  }
  window.dispatchEvent(new CustomEvent(UI_EVENTS.chatAsked, { detail: { chatId: chat.id } }))
}

function targetError(target: LinkNavigation['target'], error: unknown, t: LinkTranslate) {
  if (target.kind === 'chat' && !(error instanceof UnavailableChatReference)) {
    return new Error(t('main:shell.toast.openChatFailed'), { cause: error })
  }
  // A file this account reads no row of (`not-found`): its chat is not one of this account's, or it is gone. Trying
  // again changes neither, so it is never told to.
  const notFound = (error as { code?: unknown } | null)?.code === 'not-found'
  const fallback = t(target.kind === 'file' ? (notFound ? 'fileNotInYourChats' : 'fileOpenFailed') : 'unavailable')
  return new Error((target.kind === 'app-detail' || target.kind === 'agent-app-detail' || (target.kind === 'sender' && target.file)) && error instanceof Error ? error.message : fallback, { cause: error })
}
