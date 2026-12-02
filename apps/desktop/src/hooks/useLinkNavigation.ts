import { useEffect, useRef } from 'react'
import { useTranslation } from 'react-i18next'
import '../i18n/registerLinksCatalog'
import type { ChatItem } from '@gugu/core/shared/types/chat'
import type { ContactUser } from '@gugu/core/shared/types/contacts'
import { chatShowingFile, OPEN_LINK_TARGET, OpenSuperseded, type LinkNavigation } from '../lib/guguLinks'
import { askedSince, asksSoFar, beginWait, endWait, revealChatWorkspaceMessage } from '../session/renderer/features/chats/chat-tabs/chat-layouts'
import type { ExtensionAppDetailLink, GuguLinkTarget, LinkPlace } from '@gugu/core/shared/ui/guguLink'
import type { AppOpenWithDetail } from '../session/shared/extensions/app-runtime-protocol'
import { readMobileShell } from './useMobileShell'
import { opensInImageViewer } from '../lib/imageViewer'
import { SERVER_LOGIN_APPROVE_EVENT } from '../lib/inAppLinks'
import { UI_EVENTS } from '../lib/uiEvents'
import { readableTopic } from '../lib/readableTopic'
import { chatService } from '../lib/chat'
import { askReveal } from './useSourceMessageReveal'
import { resolveChatId } from '../lib/chatSummariesBridge'
import { readIdentityDirectoryBridge } from '../lib/identityDirectoryBridge'
import { openOwnedAgentFile } from '../lib/ownedAgentConversation'

interface LinkNavigationState {
  ownerId: string
  /** Read when a link opens: the shell does not subscribe to the chat list or contacts for this. */
  chats: () => readonly ChatItem[]
  /** A conversation the list does not hold yet (just made, just joined): its row, read now. */
  readChat: (chatId: string) => Promise<ChatItem | undefined>
  contacts: () => readonly ContactUser[]
  /** `beside`: a Ctrl/Cmd-click, beside what the screen view shows. */
  openChat: (chatId: string, beside?: boolean) => string | void
  openSender?: (sender: ContactUser, sourceChatId?: string, beside?: boolean) => Promise<void> | void
  openFile: (chatId: string, target: Extract<GuguLinkTarget, { kind: 'file' }>, source: Pick<LinkNavigation, 'message' | 'restore'>, opener: AppOpenWithDetail) => void | Promise<void>
  openApp: (chatId: string, extensionId: string, tab: string) => void
  openProject: (projectId: string) => void
  openAppDetail?: (target: ExtensionAppDetailLink) => void | Promise<void>
  openOwnApp: (extensionId: string, tab: string) => void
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
      // A file that did not open is not a deleted message: say so plainly (its cause stays on the error for App pages).
      throw error instanceof OpenSuperseded ? error : targetError(request.target, error, readTranslate())
    }).finally(() => { if (opening?.done === done) opening = null })
    if (file) opening = { file, done }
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
    case 'project': return openProjectTarget(target, state)
    case 'server-login': return openServerLoginTarget(target)
    case 'chat': return openChatTarget(target, state, isCurrent)
    default: return Promise.reject(new Error('This target is not available in the chat shell'))
  }
}

async function openSenderTarget(
  target: Extract<LinkTarget, { kind: 'sender' }>, state: LinkNavigationState, readTranslate: () => LinkTranslate,
): Promise<'own'> {
  const sender = state.contacts().find(contact => contact.id === target.userId)
    ?? readIdentityDirectoryBridge()?.getSnapshot()?.[target.userId]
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
  const { panelChat, here, from, intent, version } = linkFileContext(request, target, state)
  const wait = waitForLinkFile(request, target, { here, from, intent, version })
  const mark = asksSoFar()
  try {
    // One answer from the host: the file's chat, what it is and who opens it. The chat opens what was answered.
    const { appsHere } = await import('../components/appSlot/appsHere')
    if (!appsHere) throw new Error('The file opener is unavailable')
    // A topic's files are its source's: asked from a topic, the file is looked up in the chat it is in.
    const fileChat = request.chatId ? panelChat(request.chatId) ?? request.chatId : undefined
    const found = await appsHere.groupFileOpener(linkFileLookupArgs(request, target, fileChat, version))
    if (!isCurrent()) throw new OpenSuperseded()
    if (!found.success || !found.data) throw Object.assign(new Error(found.error || 'File reference is unavailable'), 'code' in found && found.code ? { code: found.code } : {})
    const resourceChat = panelChat(found.data.chatId)
    if (!resourceChat) throw new Error('File reference is unavailable')
    // Access is resolved against the file's own chat; it shows where it was asked when that chat shows its folder.
    const chatId = chatShowingFile(here, resourceChat, panelChat)
    // Something else was asked of that chat while the host answered (a file from an App's list, another link): it is
    // the one the chat opens.
    if (askedSince(chatId, mark)) throw new OpenSuperseded()
    // Another chat's file (a forwarded one): nothing waits here; that chat comes up with it.
    if (wait && chatId !== here) endWait(here!, wait)
    await state.openFile(chatId, target, request, {
      ...found.data,
      ...linkFilePlacement(request, chatId, resourceChat, { here, from, intent, wait }),
    })
    window.dispatchEvent(new CustomEvent(UI_EVENTS.chatAsked, { detail: { chatId } }))
    return
  } finally {
    // Not turned into the file (failed, superseded, picked, another chat's): its waiting page goes.
    if (wait) endWait(here!, wait)
  }
}

function linkFileContext(request: LinkNavigation, target: LinkFileTarget, state: LinkNavigationState) {
  // The chat whose panel shows a chat's files (a topic's: its source's).
  const rowOf = (id: string | null | undefined) => id ? state.chats().find((chat) => chat.id === id) : undefined
  const panelChat = (id: string | null | undefined) => {
    const row = rowOf(id)
    return row ? (row.kind === 'topic' ? row.source_chat_id ?? null : row.id) : null
  }
  // Where it was asked: the page that asked (its chat), or the chat of the message it was clicked in.
  const { from, intent } = request
  const messageChat = request.message?.chat_id
  const here = from?.chatId ?? (rowOf(messageChat) ? messageChat : undefined)
  // The version the link or its message names: that snapshot is what opens (a message's attachment stays what was sent,
  // gugu-dev#1865), from this machine's bytes too if the server cannot be asked.
  const version = target.version ?? (request.message?.file_item_id === target.itemId ? request.message.file_version ?? undefined : undefined)
  return { panelChat, here, from, intent, version }
}

type LinkFileContext = ReturnType<typeof linkFileContext>

function waitForLinkFile(
  request: LinkNavigation, target: LinkFileTarget, { here, from, intent, version }: Pick<LinkFileContext, 'here' | 'from' | 'intent' | 'version'>,
): ReturnType<typeof beginWait> | null {
  // An image viewer opens over the chat. Other files get a waiting page in the chat where they were requested.
  if (!here || (request.fileName && opensInImageViewer(request.fileName, null, intent))) return null
  return beginWait(here, {
    itemId: target.itemId,
    ...(version !== undefined ? { snapshot: version } : {}),
    ...(request.fileName ? { fileName: request.fileName } : {}),
    ...(request.message ? { message: request.message } : {}),
    ...(from?.tabId ? { from: from.tabId } : {}),
    ...(intent ? { intent } : {}),
  })
}

function linkFileLookupArgs(request: LinkNavigation, target: LinkFileTarget, fileChat: string | undefined, version: number | undefined) {
  return {
    itemId: target.itemId,
    ...(fileChat ? { chatId: fileChat } : {}),
    ...(target.at ? { at: target.at } : {}),
    ...(request.among ? { among: request.among } : {}),
    ...(version ? { version } : {}),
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
      throw new Error(translateSessionMessage('extensions.appLinkOnPhone'))
    }
    await state.openAppDetail(target)
  } else {
    const { openAppDetailLink } = await import('../session/renderer/features/apps/app-detail-link')
    await openAppDetailLink(target, state.ownerId, isCurrent)
  }
  return
}

async function openProjectTarget(target: Extract<LinkTarget, { kind: 'project' }>, state: LinkNavigationState): Promise<undefined> {
  if (!readMobileShell()) state.openProject(target.projectId)
  else {
    const [{ deviceSessionsOf, liveDeviceSessions }, { readCachedDevices }, { APP_SHOW_SESSION_EVENT }] = await Promise.all([
      import('../session/shared/remote-sessions/session-directory'), import('../store/devicesCache'), import('../session/shared/extensions/app-runtime-protocol'),
    ])
    if (!readCachedDevices().some((device) => deviceSessionsOf(device, liveDeviceSessions()).projects.some((project) => project.id === target.projectId))) throw new Error('Project is not in your task list')
    window.dispatchEvent(new CustomEvent(APP_SHOW_SESSION_EVENT, { detail: { projectId: target.projectId } }))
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
  target: Extract<LinkTarget, { kind: 'chat' }>, state: LinkNavigationState, isCurrent: () => boolean,
): Promise<undefined> {
  const chatId = resolveChatId(target.chatId) ?? target.chatId
  const chat = state.chats().find((row) => row.id === chatId) ?? await readUnlistedChat(chatId, state)
  if (!chat) throw new UnavailableChatReference('Conversation reference is unavailable')
  if (target.messageId) {
    const message = await chatService.getMessageById(target.messageId, state.ownerId)
    if (!message || message.chat_id !== chat.id || message.retracted_at) throw new UnavailableChatReference('Message reference is unavailable')
  }
  if (!isCurrent()) return
  const viewportKey = state.openChat(chat.id, target.beside === true)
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
  const fallback = t(target.kind === 'file' ? 'fileOpenFailed' : 'unavailable')
  return new Error((target.kind === 'app-detail' || target.kind === 'agent-app-detail' || (target.kind === 'sender' && target.file)) && error instanceof Error ? error.message : fallback, { cause: error })
}
