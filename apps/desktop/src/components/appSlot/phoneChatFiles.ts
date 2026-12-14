import { contentTypeOf, tooLargeError, viewedAmongOf, type PreviewFolders } from '../../session/shared/extensions/app-files-core'
import { APP_FILE_MAX_BYTES, type AppFileUpload, type AppInChat, type AppOpenWithDetail } from '../../session/shared/extensions/app-runtime-protocol'
import { bridgeFailure, type BridgeErrorCode, type ErrorDetail, type ExtensionHostEvent } from '../../session/shared/extensions/bridge-protocol'
import { openerChoice, placeFor, placeLink, type FileOpenerCandidate } from '../../session/shared/extensions/file-openers'
import { phoneApps } from './phoneApps'
import { frames, appsHereNow, files, type PhoneAppBinding } from './phoneHostState'

/**
 * The phone App host's chat-folder helpers (phoneAppHost.ts): a chat document's place, saving and picking files, who
 * opens a group file, and the queue of opening links a page about to open a file is handed.
 */
/** A chat document's place and the files its page names beside it, for its preview (chat-folder-preview-registration.ts). */
export function chatDocumentPlace(itemId: string) {
  return files.documentPlace(itemId)
}
export function besideChatDocument(chatId: string, path: string, folders: PreviewFolders) {
  return files.besideDocument(chatId, path, folders)
}

/** Human tools save with the renderer's same workspace publisher and membership contract. */
export function saveFilesToChatFolder(chatId: string, picked: readonly AppFileUpload[], sourceMessageIds?: string[]) {
  return files.upload(chatId, picked, { sourceMessageIds })
}

/** The phone's own picker, inside the person's gesture. Cancelled is an empty list. */
export function pickFiles(): Promise<AppFileUpload[]> {
  return new Promise((resolve, reject) => {
    const input = document.createElement('input')
    input.type = 'file'
    input.multiple = true
    input.addEventListener('cancel', () => resolve([]), { once: true })
    input.addEventListener(
      'change',
      () => {
        const picked = [...(input.files ?? [])]
        const tooLarge = picked.filter((file) => file.size > APP_FILE_MAX_BYTES).map((file) => file.name)
        if (tooLarge.length > 0) return reject(tooLargeError(tooLarge))
        Promise.all(
          picked.map(async (file) => ({ name: file.name, contentType: file.type || contentTypeOf(file.name), bytes: await file.arrayBuffer() })),
        ).then(resolve, reject)
      },
      { once: true },
    )
    input.click()
  })
}

type Result<T> = { success: true; data: T } | { success: false; error: string; code?: BridgeErrorCode; detail?: ErrorDetail }
// Its code and detail go along, as main's answer carries them and an App is told them (a folder rule's line and words):
// a definite answer (`not-found`) stays that answer, ❌ read as a line that dropped.
const failure = (error: unknown): { success: false; error: string; code?: BridgeErrorCode; detail?: ErrorDetail } => {
  const { code, message, detail } = bridgeFailure(error)
  return { success: false, error: message, ...(code !== 'failed' ? { code } : {}), ...(detail ? { detail } : {}) }
}

/**
 * App 引用 pill: places pills point at, each for the page about to open its file in that chat (`groupFileOpener`), handed
 * over when a page of that file first asks for its context — the runtime is up then; the frame holds it until `onLink`
 * (framed-host) — or when a page is moved to that file (`update`). In the order they came: the page keeps the last.
 * Never to a page of another file of the chat (复核 71c15165 要改 1). Bounded in time, as the desktop's.
 */
export const OPENING_LINK_TTL_MS = 30_000
export const openingLinks: { extensionId: string; chatId: string | null; itemId: string | null; sessionId?: string; event: ExtensionHostEvent; expiresAt: number }[] = []
export function holdPlaceForOpeningPage(chatId: string, itemId: string, candidate: FileOpenerCandidate, at: Record<string, string>): void {
  const event = placeLink(candidate, at, itemId)
  // A page of that file already open is told now: its tab is brought forward, not opened again.
  const open = [...frames.values()].filter(({ binding }) => binding.extensionId === candidate.extensionId && binding.chatId === chatId
    && binding.itemId === itemId && (event.type !== 'link' || event.tab === binding.tabName))
  for (const hosted of open) hosted.deliver(event)
  if (open.length === 0) openingLinks.push({ extensionId: candidate.extensionId, chatId, itemId, event, expiresAt: Date.now() + OPENING_LINK_TTL_MS })
}
export function takeOpeningLinks(binding: PhoneAppBinding): ExtensionHostEvent[] {
  const now = Date.now()
  const taken: ExtensionHostEvent[] = []
  for (let i = 0; i < openingLinks.length; ) {
    const opening = openingLinks[i]!
    // Told every page where it opened: a session's tab is at its working copy and in its agent's chat both (`AppWhere`).
    const mine = opening.extensionId === binding.extensionId
      && (opening.sessionId ? opening.sessionId === binding.session?.id : opening.chatId ? opening.chatId === binding.chatId : !binding.chatId && !binding.session)
      && (opening.event.type !== 'link' || opening.event.tab === binding.tabName)
      && (opening.itemId === null ? !binding.itemId : opening.itemId === binding.itemId)
    if (opening.expiresAt < now || mine) {
      openingLinks.splice(i, 1)
      if (opening.expiresAt >= now) taken.push(opening.event)
    } else {
      i += 1
    }
  }
  return taken
}

/**
 * A file of this group opened from the shell — a link (摩擦单 F10), an App card's 「Open」 (F51): which App opens it, as
 * a tap in an App decides it (`openerChoice`; `none`: the panel offers an App that would) — main's `groupFileOpener` on
 * the desktop, this page's on the phone.
 */
export async function groupFileOpener(args: { chatId?: string; itemId: string; at?: Record<string, string>; among?: string[] }): Promise<Result<AppOpenWithDetail>> {
  try {
    // API 57: the images an App page showed with it, read while the file is — main's `groupFileOpener` too.
    const among = viewedAmongOf(files.viewedAmong, args)
    const target = await files.groupFile(args.chatId, args.itemId)
    const choice = openerChoice(target.typedName, appsHereNow(), 'chat', phoneApps.remembered)
    // App 引用 pill: the place, for the page about to open the file — main's `deliverToOpeningPage` on the desktop.
    const place = placeFor(choice, args.at)
    if (place) holdPlaceForOpeningPage(target.chatId, target.itemId, place.candidate, place.at)
    const images = await among(target, choice)
    return { success: true, data: { ...target, choice, ...(images.length ? { among: images } : {}) } }
  } catch (error) {
    return failure(error)
  }
}

/** An App opened in a chat other than as a page of its own: the file it names there, or its files there — main's answer too. */
export async function appInChat(args: { chatId: string; extensionId: string; existingOnly?: boolean }): Promise<Result<AppInChat>> {
  try {
    return { success: true, data: await files.appInChat(args.chatId, appsHereNow().find((manifest) => manifest.id === args.extensionId), args.existingOnly) }
  } catch (error) {
    return failure(error)
  }
}
