import { composeChatDraft } from '@/lib/composeDraft'
import { widgetContext } from '../../session/shared/extensions/widget-context'
import { showRendererContentMenu } from '../../lib/contentContextMenu'
import { appContextMenuOf, appFileMenuItems, appMenuEntries, type AppFileMenu } from '../../session/shared/extensions/app-context-menu'
import { findContentMenuItem } from '../../session/shared/content-context-menu'
import { hostCatalog } from '../../../shared/host-localization'
import { FALLBACK_LOCALE, matchSupportedLocale } from '../../../shared/locale'
import { fileBlob } from '@gugu/core/shared/fileResolver'
import { readCachedDevices } from '../../store/devicesCache'
import { guguLink, linkTargetOf } from '@gugu/core/shared/ui/guguLink'
import type { ExtensionHostAction } from '../../session/shared/extensions/host-actions'
import { platform } from '../../platform'
import { AppFileError, rosterMoved, type ChatFileRef, type FileSurface, type MemberChange } from '../../session/shared/extensions/app-files-core'
import { chatSelectionPills, dispatchFromApp } from '../../session/shared/extensions/app-send-core'
import { answerAgentPick, pickAgentAsk } from '../../session/shared/extensions/app-dispatch-core'
import { pickDispatchTarget } from '@/lib/dispatchAsk'
import { chatOf } from '../../session/shared/extensions/app-messages-core'
import {
  APP_FRAME_MARKER,
  SYNC_PORT_WINDOW_MESSAGE,
  boxOnWindow, fileRefOf, isWorkspace, openingNameOf, openingViewOf, opensAsLink,
  openWithIntentOf, openWithTabOf, placeOf, workspaceSession,
  fileSearchOf,
  sessionWorkspace,
  workspaceFolder,
  workspaceAppFileChunk,
  chatListOptionsOf,
  sessionIdOf,
  type AppFileUpload,
  type AppOpenWithDetail,
  type AppShowMessageDetail,
  type FrameToHost,
  type HostToFrame,
  type PeekTarget,
} from '../../session/shared/extensions/app-runtime-protocol'
import {
  chatForCapabilities,
  bridgeFailure,
  callRefusal,
  EXTENSION_API_VERSION,
  pageArgument,
  verbFacts,
  type ExtensionChat,
  type ExtensionHostContext,
  type ExtensionHostEvent,
  type ExtensionMember,
} from '../../session/shared/extensions/bridge-protocol'
import { coalescedReads } from '../../session/shared/extensions/coalesced-reads'
import { openerChoice, placeFor, requireOwnTabChoice } from '../../session/shared/extensions/file-openers'
import { localizedManifestText } from '../../session/shared/extensions/catalog'
import { opensInChats, withCoveredCapabilities, type ExtensionManifest } from '../../session/shared/extensions/manifest'
import { appFrameChannel } from './appOrigin'
import { PHONE_CAPABILITIES, phoneApps } from './phoneApps'
import { cachedPhoneAgents, phoneDispatch } from './phoneDispatch'
import { onPhoneAppState, phoneAppState } from './phoneAppState'
import { listedSession, liveDeviceSessions, subscribeDeviceSessions } from '../../session/shared/remote-sessions/session-directory'
import { callOnComputer } from './phoneProgramCall'
import { isImplicitSessionHomeProjectId } from '../../session/shared/core/projects/session-home-project'
import { accountProjectsStore } from '../../session/renderer/features/projects/stores/account-projects-store'
import { openPhoneWorkingCopyFile, type ReadWorkingCopyChunk } from './phone-working-copy-file'
import { appDeviceId, folderElsewhereRefusal, followsSessionMachine, notOnSessionMachine } from '../../session/shared/extensions/machine-call'
import { type AppModalFocus } from '../../session/shared/extensions/app-modal'
import { focusAppModalClose, showAppModal } from '../appModal/appModal'
import { APP_FORWARD_FILES_EVENT, APP_SESSION_FRAME_NAME } from '../../session/shared/extensions/app-runtime-protocol'
import { appToast } from '../../session/shared/extensions/app-toast'
import { parseSelectionAction, selectionConversationOf, selectionMenu, type FileReference } from '../../session/shared/extensions/file-selection'
import { toast } from '../../session/renderer/lib/hooks/use-toast'
import { log, frames, phoneModals, relay, installedNow, appsHereNow, sendPlatform, messagesForApp, cloudForApp, files, type HostedFrame, type PhoneAppBinding } from './phoneHostState'
export type { PhoneAppBinding } from './phoneHostState'
import { holdPlaceForOpeningPage, pickFiles, takeOpeningLinks } from './phoneChatFiles'
export { chatDocumentPlace, besideChatDocument, saveFilesToChatFolder, groupFileOpener, appInChat } from './phoneChatFiles'
import { phoneLinkScheme, openPhoneLink } from './phoneLinks'
export { phoneLinkScheme, openPhoneLink } from './phoneLinks'

// Like the desktop host, this page checks capabilities and keeps credentials outside the App iframe.
/** Each frame's chat files named for a press on its selection menu (`filesSelectionAction`), read once per file. */
const selectionNames = new WeakMap<object, Map<string, FileReference | null>>()

/**
 * This phone can use the App (app-redesign §5): it has something to open here — a page of its own, which opens in any
 * group, or a tab for group files. Never hidden for what it asks (真源 §2.6): what the phone cannot do is not on the
 * page's `gugu`, and its context's `capabilities` hold only what the phone has.
 */
export function phoneRuns(manifest: ExtensionManifest): boolean {
  return opensInChats(manifest)
}

let nextPageId = 1
/** How long the browser keeps a transient activation (Chromium's `kActivationLifespan`): a command's gesture, the same. */
const ACTIVATION_LIFETIME_MS = 5000

/** Map the session machine's local project to its account project or task home. */
function phoneSessionProjectFacts(localId: string | null | undefined, deviceId: string): { projectId?: string; taskHome?: true } {
  if (!localId) return {}
  if (isImplicitSessionHomeProjectId(localId)) return { taskHome: true }
  const projectId = accountProjectsStore.projectOfLocal(localId, deviceId)?.chatId
  return projectId ? { projectId } : {}
}

const granted = (binding: PhoneAppBinding): PhoneAppBinding => ({ ...binding, capabilities: withCoveredCapabilities(binding.capabilities) })

function refused(code: string, message: string): never {
  throw Object.assign(new Error(message), { code })
}

type PhoneAppDataMethod = 'callProgram' | 'readData' | 'listData' | 'writeData'

/** In a chat, the App's data folder is the phone's own. Session calls are routed by the frame host. */
function answerPhoneAppData(method: PhoneAppDataMethod, extensionId: string, args: Record<string, unknown>) {
  const path = typeof args.path === 'string' ? args.path : undefined
  switch (method) {
    case 'callProgram':
      return refused('invalid', 'Not available on the phone: callProgram (a phone runs no program; a page in a session calls its computer\'s)')
    case 'readData':
      return phoneApps.data.read(extensionId, path ?? '')
    case 'listData':
      return phoneApps.data.list(extensionId, path ?? '.')
    case 'writeData':
      if (typeof args.content !== 'string') refused('invalid', 'content must be a string')
      return phoneApps.data.write(extensionId, path ?? '', args.content)
  }
}

function chatOnly<T extends object>(place: T): Exclude<T, { workspace: string }> {
  if (isWorkspace(place)) refused('not-found', 'A phone has no folders of a computer (session working copies, projects): only chat files')
  return place as Exclude<T, { workspace: string }>
}

const chatRef = (value: unknown): ChatFileRef => chatOnly(fileRefOf(value)) as ChatFileRef
const chatPlace = (value: unknown) => chatOnly(placeOf(value)).chat

/** A project folder's machine as the phone knows it: its name for what a refusal says, and whether it is there. */
function folderMachine(deviceId: string) {
  const device = readCachedDevices().find((known) => known.device_id === deviceId)
  return { deviceId, deviceLabel: device?.label || device?.hostname || null, online: device?.is_online }
}

/** Hosts a sandboxed phone App and exposes the frame's binding and lifetime to its slot. */
export function hostAppFrame(
  frame: HTMLIFrameElement,
  initial: PhoneAppBinding,
  hooks: {
    showMessage(detail: AppShowMessageDetail): void | Promise<void>
    /** Open the session or report which devices have no directory reading. */
    showSession(sessionId: string, peek: boolean): { shown: true } | { unread: string[] }
    /** 「用 X 打开」 resolved: the slot opens that App on the file, or asks when several claim it. */
    openWith(detail: AppOpenWithDetail): void
    navigate?(delta: -1 | 1): Promise<boolean>
    /** `navigation.onBack`: the page holds a Back step of its own (a folder), or lets go of it. A host without it has no Back to give. */
    claimBack?(claimed: boolean): void
    openWorkingCopy?(path: string, read: ReadWorkingCopyChunk): void
    /** G1 Beside the page, over its frame: the frame stays as it was, for the way back. A host without it refuses a peek. */
    peek?(target: PeekTarget): void
    /** `setTabTitle` / `setTabBadge`: drawn on the header of the slot the App is in (摩擦单 F13). */
    chrome(detail: { title?: string | null; badge?: string | number | null; error?: string | null }): void
    /** The document has painted its first content. */
    painted?(): void
  },
): { pageId: number; update(binding: PhoneAppBinding): void; filesChanged(changes: readonly { chatId: string; itemIds: readonly string[] }[]): Promise<void>; membersChanged(changes: readonly MemberChange[]): void; command(commandId: string): void; back(): void; programNotified(notification: { server: string; method: string; params?: unknown }): void; dispose(): void } {
  const pageId = nextPageId++
  const modalHosts = new Map<ReturnType<typeof hostAppFrame>, PhoneAppBinding>()
  // Only ever the App's own document, both ways (appOrigin.ts).
  const channel = appFrameChannel(frame)
  // The sync port waits here until the frame's runtime says it listens ('sync-port'), in either
  // order: posted earlier it would be lost and `files.open(…)` would never settle (摩擦单 F28).
  let heldPort: MessagePort | null = null
  let portWanted = false
  const handOverPort = () => {
    if (!heldPort || !portWanted) return
    if (channel.post(SYNC_PORT_WINDOW_MESSAGE, [heldPort])) heldPort = null
  }

  const hosted: HostedFrame = {
    frame,
    binding: granted(initial),
    deliver: (event) => { channel.post({ m: APP_FRAME_MARKER, t: 'event', event }) },
    syncPage() {
      const existing = relay.page(pageId)
      if (existing) return existing
      const target = frame.contentWindow
      if (!target) throw new AppFileError('failed', 'This surface is gone')
      const { port1, port2 } = new MessageChannel()
      const page = relay.attachPage(pageId, hosted.binding.extensionId, {
        post: (message) => port1.postMessage(message),
        close: () => port1.close(),
      })
      port1.onmessage = (event: MessageEvent<unknown>) => relay.fromPage(page, event.data)
      port1.start()
      heldPort = port2
      handOverPort()
      return page
    },
  }
  frames.set(pageId, hosted)

  const send = (message: HostToFrame) => channel.post(message)
  /** This page's cloud subscriptions (`gugu.cloud.on`), by topic and event: gone with the page. */
  const cloudWatches = new Map<string, () => void>()
  const cloudApp = () => ({ id: hosted.binding.extensionId, origin: installedNow().origins[hosted.binding.extensionId] })
  const event = (hostEvent: ExtensionHostEvent) => send({ m: APP_FRAME_MARKER, t: 'event', event: hostEvent })
  /** The page, and the one chat file the host handed it (`ctx.file`): every call names its own target (真源原则 13). */
  const surface = (): FileSurface => ({
    pageId,
    extensionId: hosted.binding.extensionId,
    itemId: hosted.binding.itemId ?? null,
  })
  /**
   * 60 An opened file carries the menu its selections have in this frame (file-selection.ts): Cite and Send for a chat's file
   * in a chat page (into that chat here); none for a session's page, whose composer is on another machine.
   */
  const withSelectionMenu = <T extends { entry: unknown }>(opened: T): T & { selectionMenu: ReturnType<typeof selectionMenu> } => {
    const conversation = selectionConversationOf({ session: hosted.binding.session?.id, chat: hosted.binding.chatId })
    return { ...opened, selectionMenu: selectionMenu(conversation, conversation?.kind === 'chat', true, hosted.binding.locale) }
  }
  /** Who is in the chat the page is drawn for (摩擦单 F36): read when the frame first asks, again when the members change. */
  let members: ExtensionMember[] | null = null
  const contextHasMembers = () => !((installedNow().manifestFor(hosted.binding.extensionId)?.apiVersion ?? 25) >= 27)
  /** And the chat itself (`getContext().chat`), read with them; undefined until read — `files.chat()` throws when it cannot be. */
  let chat: ExtensionChat | null | undefined
  const readMembers = async () => {
    // The chat whose files and members the page reads (a topic's group); `binding.chatId` stays where it is drawn.
    const chatId = hosted.binding.chatId ? await files.resourceChat(hosted.binding.chatId) : null
    // A page in no conversation: its context says so (no `chat`), never a chat read for nothing.
    if (!chatId) {
      members = []
      chat = null
      return
    }
    if (contextHasMembers()) {
      try {
        members = await files.members(chatId)
      } catch (error) {
        log.warn({ error: error instanceof Error ? error.message : String(error) }, 'chat members could not be read')
      }
    }
    chat = await files.chat(chatId)
  }
  /** The chats this page asked to hear about (`files.onChanged({ chat }, fn)`): a phone has no working copies. */
  let watched = new Map<string, { named: string; source: string }>()
  /** A chat's files read for the page (#7257), one read at a time per chat; a failed one's ids go with the next. */
  const readFiles = coalescedReads((chatId, error) =>
    log.error({ error: error instanceof Error ? error.message : String(error), chatId }, 'reading the files a revision named failed twice; they go with its next read'),
  )
  const readChanged = (chatId: string, ids: readonly string[]): Promise<void> =>
    readFiles.want(chatId, ids, async (wanted) => {
      const change = await files.groupChange(chatId, wanted)
      if (hosted.binding.capabilities.includes('files:read') && (change.entries.length > 0 || change.gone.length > 0)) {
        for (const [watchId, { named, source }] of watched) if (source === chatId) event({ type: 'filesChanged', watchId, place: { chat: named }, change: { kind: 'entries', ...change } })
      }
    })
  const peek = (target: PeekTarget) => {
    if (!hooks.peek) refused('invalid', 'Nothing opens beside this page here')
    hooks.peek(target)
  }
  const unread = (error: unknown) => log.warn({ error: error instanceof Error ? error.message : String(error) }, 'the chat could not be read')
  const contextOf = (): ExtensionHostContext => ({
    apiVersion: EXTENSION_API_VERSION,
    ...(hosted.binding.navigation ? { navigation: hosted.binding.navigation } : {}),
    ...(hosted.binding.viewState ? { viewState: hosted.binding.viewState } : {}),
    tabId: hosted.binding.tabId,
    ...(hosted.binding.modal ? { modal: { data: hosted.binding.modal.data } } : {}),
    ...(hosted.binding.widget ? { widget: widgetContext(hosted.binding.widget, installedNow().manifestFor(hosted.binding.extensionId)?.apiVersion ?? 25) } : {}),
    ...(chat ? { chat: { ...chatForCapabilities(chat, hosted.binding.capabilities), ...(contextHasMembers() ? { members: members ?? [] } : {}) } } : {}),
    ...(hosted.binding.itemId && chat ? { file: { chat: chat.id, id: hosted.binding.itemId } } : {}),
    ...(hosted.binding.session
      ? {
          workspace: {
            id: sessionWorkspace(hosted.binding.session.id),
            sessionId: hosted.binding.session.id,
            deviceId: hosted.binding.session.deviceId,
            ...(hosted.binding.session.deviceLabel ? { deviceLabel: hosted.binding.session.deviceLabel } : {}),
            ...phoneSessionProjectFacts(hosted.binding.session.projectId, hosted.binding.session.deviceId),
          },
        }
      : {}),
    // A page on the phone is the person's to work: no agent opens one there (owner 10-14).
    operator: hosted.binding.guguNumber !== undefined ? { kind: 'person', guguNumber: hosted.binding.guguNumber } : { kind: 'person' },
    locale: hosted.binding.locale,
    themeMode: hosted.binding.themeMode,
    capabilities: hosted.binding.capabilities.filter((capability) => PHONE_CAPABILITIES.includes(capability)),
    layout: { visible: true, fullscreen: Boolean(hosted.binding.modal), width: frame.clientWidth, height: frame.clientHeight },
  })

  function installedApp(message = 'This App is not installed') {
    const manifest = installedNow().manifestFor(hosted.binding.extensionId)
    if (!manifest) refused('not-installed', message)
    return manifest
  }
  const applyPageAction = (action: ExtensionHostAction) => import('../../session/renderer/features/extensions/host-action-handlers')
    .then(({ applyExtensionHostAction }) => applyExtensionHostAction({ origin: { pageId: null, extensionId: hosted.binding.extensionId, sessionId: null, tabId: hosted.binding.tabId, chatId: hosted.binding.chatId }, action }))

  function openPhoneChatFile(ref: ChatFileRef, args: Record<string, unknown>, tab: string | undefined, intent: ReturnType<typeof openWithIntentOf>) {
    // A plain open uses the waiting tab and the clicked image's box in window coordinates.
    if (opensAsLink(ref, { ask: args.ask === true, peek: args.peek === true, tab })) {
      files.mayName(surface(), ref.id, 'opening')
      const named = openingNameOf(args)
      const { among, origin } = openingViewOf(ref, args)
      const onWindow = origin ? boxOnWindow(origin, hosted.frame.getBoundingClientRect()) : undefined
      const action = { kind: 'openChatFile' as const, ...(among ? { among } : {}), ...(onWindow ? { origin: onWindow } : {}), itemId: ref.id, ...(ref.chat ? { chatId: ref.chat } : {}), intent, ...(named ? { fileName: named } : {}),
        ...(args.at && typeof args.at === 'object' ? { at: args.at as Record<string, string> } : {}),
        ...(args.viewState && typeof args.viewState === 'object' && !Array.isArray(args.viewState) ? { viewState: args.viewState as Record<string, unknown> } : {}) }
      return applyPageAction(action).then(() => undefined)
    }
    return files.openTarget(surface(), { ref: chatRef(args.ref) }).then((target) => {
      const choice = tab === undefined
        ? openerChoice(target.typedName, appsHereNow(), 'chat', phoneApps.remembered, args.ask === true)
        : requireOwnTabChoice(target.typedName, appsHereNow(), 'chat', hosted.binding.extensionId, tab)
      const place = placeFor(choice, args.at)
      if (place) holdPlaceForOpeningPage(target.chatId, target.itemId, place.candidate, place.at)
      if (args.peek === true) return peek({ kind: 'chat', detail: { ...target, choice, intent } })
      hooks.openWith({ ...target, choice, intent, ...(args.viewState && typeof args.viewState === 'object' && !Array.isArray(args.viewState) ? { viewState: args.viewState as Record<string, unknown> } : {}) })
    })
  }

  function openWith(args: Record<string, unknown>) {
    const tab = openWithTabOf(args)
    const intent = openWithIntentOf(args)
    const ref = fileRefOf(args.ref)
    if (isWorkspace(ref)) {
      if (tab !== undefined) refused('invalid', 'openWith tab is only available for chat files')
      if (!hooks.openWorkingCopy) refused('invalid', 'No file preview in this surface')
      const folder = workspaceFolder(ref)
      if (folder) {
        // Read in pieces on its machine (`filesRead`, gated above) into the phone's own file preview.
        const refusal = folderElsewhereRefusal('filesRead', (capability) => hosted.binding.capabilities.includes(capability))
        if (refusal) throw refusal
        const manifest = installedApp()
        return openPhoneWorkingCopyFile({ extensionId: manifest.id, extensionName: manifest.name, version: manifest.version }, folderMachine(folder.deviceId), ref, hooks.openWorkingCopy)
      }
      const id = workspaceSession(ref)
      const listed = id ? listedSession(readCachedDevices(), liveDeviceSessions(), id) : null
      if (!listed || !('row' in listed)) refused('not-found', 'This session is not in your task list')
      const manifest = installedApp()
      const device = readCachedDevices().find((device) => device.device_id === listed.row.deviceId)
      // The phone has no host for an App's session-file tab yet: its existing file preview is the available opener.
      return openPhoneWorkingCopyFile(
        { extensionId: manifest.id, extensionName: manifest.name, version: manifest.version },
        { id: id!, deviceId: listed.row.deviceId, deviceLabel: device?.label ?? null, online: device?.is_online },
        ref, hooks.openWorkingCopy,
      )
    }
    return openPhoneChatFile(ref, args, tab, intent)
  }

  async function download(args: Record<string, unknown>) {
    // One file uses save; several share together through the OS.
    if (Array.isArray(args.refs)) {
      if (args.refs.length === 0) refused('invalid', 'files.download(files): give one file or more')
      if (!platform.capabilities.shareToApps) refused('invalid', 'Not available on this phone: sharing several files')
      const sources = await Promise.all(args.refs.map((ref) => files.downloadSource(surface(), { ref: chatRef(ref) })))
      await platform.shareToApps({
        files: sources.flatMap((source) => (source.kind === 'file' ? [{ file: source.file, name: source.name }] : [])),
        blobs: sources.flatMap((source) => (source.kind === 'text' ? [{ blob: new Blob([source.text], { type: 'text/plain;charset=utf-8' }), name: source.name }] : [])),
      })
      return sources.length
    }
    return files.downloadSource(surface(), { ref: chatRef(args.ref) }).then(async (source) => {
      // The system picker receives the file's displayed name.
      const blob = source.kind === 'file' ? await fileBlob(source.file) : new Blob([source.text], { type: 'text/plain;charset=utf-8' })
      return (await platform.saveFile(blob, source.name)).saved
    })
  }

  async function watch(args: Record<string, unknown>): Promise<void> {
    if (typeof args.watchId !== 'string' || !args.watchId) refused('invalid', 'A file watch needs its subscription id')
    const named = chatPlace(args.place)
    const documentWatches = watched
    if (args.on === false) {
      const existing = documentWatches.get(args.watchId)
      documentWatches.delete(args.watchId)
      if (existing && ![...documentWatches.values()].some(({ source }) => source === existing.source)) readFiles.forget(existing.source)
    } else {
      const source = await files.resourceChat(named)
      if (watched !== documentWatches) return
      if (documentWatches.has(args.watchId)) refused('invalid', 'This file watch is already registered')
      documentWatches.set(args.watchId, { named, source })
    }
    return Promise.resolve(undefined)
  }

  /** `gesture`: whether the person's input landed in this App (its gate's reading, or its command just tapped). */
  const answer = async (method: string, args: Record<string, unknown>, gesture: boolean): Promise<unknown> => {
    // Once, from the verb's row (BRIDGE_VERBS), in the words every host says it — a phone frame is a page.
    const refusal = callRefusal(method, args, { kind: 'page', has: (capability) => hosted.binding.capabilities.includes(capability), gesture, widget: Boolean(hosted.binding.widget) })
    if (refusal) refused(refusal.code, refusal.message)
    const session = hosted.binding.session
    // Only the workspace's cross-machine wire is base64. The App gets the same binary reply as a chat read.
    const computerReply = (value: unknown) => method === 'filesRead'
      ? workspaceAppFileChunk(value as { size: number; offset: number; data: string }) : value
    if ((session || args.device !== undefined) && verbFacts(method)?.machine) {
      const manifest = installedApp(`${hosted.binding.extensionId} is not installed on this phone`)
      if (args.device !== undefined) {
        const invalid = notOnSessionMachine(method, args)
        if (invalid) throw invalid
        const { device, ...callArgs } = args
        return callOnComputer({ extensionId: manifest.id, extensionName: manifest.name, version: manifest.version }, { deviceId: appDeviceId(device), deviceLabel: null }, method, callArgs).then(computerReply)
      }
      if (session && followsSessionMachine(method, args)) {
        return callOnComputer({ extensionId: manifest.id, extensionName: manifest.name, version: manifest.version }, session, method, args).then(computerReply)
      }
    }
    // A project's folder names its own machine, wherever this page is.
    const folder = verbFacts(method)?.machine === 'place' ? workspaceFolder((args.place ?? args.ref) as { workspace?: string } | null) : null
    if (folder) {
      const refusal = folderElsewhereRefusal(method, (capability) => hosted.binding.capabilities.includes(capability))
      if (refusal) throw refusal
      const manifest = installedApp(`${hosted.binding.extensionId} is not installed on this phone`)
      return callOnComputer({ extensionId: manifest.id, extensionName: manifest.name, version: manifest.version }, folderMachine(folder.deviceId), method, args).then(computerReply)
    }
    // The conversation binding is the desktop's: a phone binds no App to a conversation (app-platforms.ts).
    if (method.startsWith('bindings') || (method === 'dispatch' && args.to && typeof args.to === 'object' && Object.hasOwn(args.to, 'binding'))) {
      refused('unsupported', 'A phone binds no App to a conversation')
    }
    // A chat folder's file of this frame as its pill names it, read once per file; a computer's file is not this phone's.
    const chatFileName = async (ref: AppFileMenu['ref'], version?: number): Promise<FileReference | null> => {
      const filesChat = 'workspace' in ref ? null : ref.chat ?? chat?.id
      if (!filesChat) return null
      const named = selectionNames.get(hosted) ?? new Map<string, FileReference | null>()
      selectionNames.set(hosted, named)
      const key = JSON.stringify([ref, version ?? null])
      if (!named.has(key)) {
        const pill = (await chatSelectionPills(sendPlatform, filesChat, [{ file: ref, ...(version === undefined ? {} : { version }) }])).at(0)
        named.set(key, pill ? { name: pill.label, target: pill.target } : null)
      }
      return named.get(key) ?? null
    }
    switch (method) {
      // 64 A phone keeps no picture of a widget: its placeholder gives way at the page's first paint (`painted`), as before.
      case 'ready':
        return undefined
      case 'toast':
        // #1925 (44) The host's own toast, by the desktop's rule (app-toast.ts): a page on a phone is the person's; on screen =
        // this frame laid out, focused = the app in front.
        return appToast({
          extensionId: hosted.binding.extensionId,
          person: true,
          onScreen: frame.isConnected && frame.offsetParent !== null && frame.clientWidth > 0,
          focused: () => document.visibilityState === 'visible' && document.hasFocus(),
        }, args, async (action) => { if (action.kind === 'toast') toast({ title: action.text }) })
      case 'linkTo': {
        const manifest = installedApp()
        const target = linkTargetOf(args, manifest)
        return guguLink(target, args.external === true || (target.kind !== 'chat' && target.kind !== 'file') ? phoneLinkScheme() : undefined)
      }
      case 'openLink': {
        const result = await openPhoneLink(typeof args.url === 'string' ? args.url : '', undefined, applyPageAction)
        if (result.kind !== 'opened') refused(result.kind === 'failed' ? 'failed' : 'invalid', result.kind === 'failed' ? result.detail ?? result.reason : 'Only gugu resource links open here')
        return undefined
      }
      case 'modalOpen': {
        const modal = phoneModals.open(pageId, { ...hosted.binding }, args)
        try {
          const manifest = installedApp('This App is no longer installed')
          const focus = (edge: AppModalFocus) => {
            const child = modal.child === null ? undefined : frames.get(modal.child)
            child?.frame.focus()
            if (child) appFrameChannel(child.frame).post({ m: APP_FRAME_MARKER, t: 'event', event: { type: 'modalFocus', edge } } satisfies HostToFrame)
          }
          showAppModal({
            id: modal.id, title: modal.options.title, appName: localizedManifestText(manifest, hosted.binding.locale).name,
            size: modal.options.size, url: phoneApps.pageUrl(hosted.binding.extensionId, modal.options.entry),
            ...(modal.binding.session ? { frameName: APP_SESSION_FRAME_NAME } : {}),
            opener: frame, focus, dismiss: (error) => phoneModals.close(modal.id, null, error),
            attach(element) {
              const childFrame = element as HTMLIFrameElement
              const childBinding = { ...modal.binding, modal: { id: modal.id, data: modal.options.data } }
              const childHost = hostAppFrame(childFrame, childBinding, {
                ...hooks,
                // Its opener's Back is not the modal's to hold or let go (its hello would release the opener's claim).
                claimBack: undefined,
                // The content page's initial hello must not clear its opener's title, badge or error.
                chrome(detail) { if (detail.error) hooks.chrome({ error: detail.error }) },
              })
              modalHosts.set(childHost, childBinding)
              phoneModals.bind(modal.id, childHost.pageId)
              const ready = () => focus('first')
              childFrame.addEventListener('load', ready)
              return () => { childFrame.removeEventListener('load', ready); modalHosts.delete(childHost); childHost.dispose() }
            },
          })
        } catch (error) {
          await phoneModals.close(modal.id, null, error instanceof Error ? error.message : String(error))
        }
        return phoneModals.result(modal)
      }
      case 'modalClose':
        return phoneModals.close(phoneModals.forPage(pageId).id, args.result ?? null)
      case 'modalKey': {
        const modal = phoneModals.forPage(pageId)
        if (args.key !== 'tab') refused('invalid', 'Unknown modal keyboard action')
        focusAppModalClose(modal.id)
        return undefined
      }
      case 'getAppState':
        return phoneAppState(hosted.binding.capabilities)
      case 'navigationGo':
        if (args.delta !== -1 && args.delta !== 1) return refused('invalid', 'Navigation delta must be -1 or 1')
        if (!hosted.binding.navigation?.[args.delta === -1 ? 'canBack' : 'canForward']) return false
        return hooks.navigate?.(args.delta) ?? false
      case 'navigationClaimBack':
        // Only the page that is the slot's page holds Back: a modal's Back closes the modal (its sheet), a card in a
        // message has no Back of its own.
        if (!hooks.claimBack || hosted.binding.modal || hosted.binding.widget) return false
        hooks.claimBack(args.claimed === true)
        return true
      case 'getContext':
        // A pill's place waiting for this page goes first, whatever the answer: the frame holds it until `onLink`.
        for (const link of takeOpeningLinks(hosted.binding)) event(link)
        // Through API 26, members come with the first answer. Newer Apps ask for them explicitly. An unread chat is said (the files
        // API's own error), never left out: no `chat` would tell the App it is not in one.
        return (chat !== undefined ? Promise.resolve() : readMembers()).then(contextOf)
      case 'reportError': {
        const message = String(args.message ?? '').slice(0, 500)
        const hint = args.level === 'hint'
        log.error({ extensionId: hosted.binding.extensionId, message, level: hint ? 'hint' : 'error' }, 'App reported an error')
        // The slot says the App has an error, as on the desktop (摩擦单 F63) — not for a hint (F62).
        if (!hint) hooks.chrome({ error: message })
        return Promise.resolve(undefined)
      }
      case 'setTabTitle':
        hooks.chrome({ title: pageArgument('setTabTitle', args) })
        return Promise.resolve(undefined)
      case 'setTabBadge':
        hooks.chrome({ badge: pageArgument('setTabBadge', args) })
        return Promise.resolve(undefined)
      // A page's unsaved edits, with no tab to mark here: nothing to draw.
      case 'setTabDirty':
        return Promise.resolve(undefined)
      case 'openBrowserTab': {
        const url = String(args.url ?? '')
        if (!/^https?:\/\//i.test(url)) refused('invalid', 'openBrowserTab takes an http(s) URL')
        window.open(url, '_blank', 'noopener,noreferrer')
        return Promise.resolve(undefined)
      }
      case 'clipboardWriteText':
        return platform.writeClipboardText(pageArgument('clipboardWriteText', args))
      case 'filesSelectionAction': {
        // 60 Cite or Send pressed on the menu the runtime drew in this frame (file-selection.ts): a draft, or the host's box.
        // A chat folder's file is named by its pill, into that chat here; a computer's path, or a session's composer on
        // another machine, is not this phone's to reach — its menu has no Cite or Send (`selectionMenuHere`).
        const pressed = parseSelectionAction(args)
        const conversation = selectionConversationOf({ session: session?.id, chat: hosted.binding.chatId })
        if (conversation?.kind !== 'chat' || !('workspace' in pressed.file ? null : pressed.file.chat ?? chat?.id)) refused('denied', 'This page\'s selection has no chat to go to')
        const file = await chatFileName(pressed.file, pressed.version)
        if (!file) refused('not-found', 'This file is not in this chat')
        const { runFileSelection } = await import('../../session/renderer/features/sessions/annotations/file-selection-overlay')
        runFileSelection(hosted.frame, null, { webContentsId: 0, action: pressed.action, conversation, file, pick: pressed.pick, rect: pressed.rect, viewport: pressed.viewport })
        return undefined
      }
      case 'listAgents': {
        const manifest = installedApp()
        const dispatch = phoneDispatch({ extensionId: manifest.id, extensionName: manifest.name }, hosted.binding.capabilities, {})
        return args.report === true ? dispatch.listAgents(true) : dispatch.listAgents()
      }
      case 'dispatch': {
        const manifest = installedApp()
        const { agents, local, spawnOn } = phoneDispatch({ extensionId: manifest.id, extensionName: manifest.name }, hosted.binding.capabilities,
          { deviceId: hosted.binding.session?.deviceId, chatId: chat?.id ?? null, agents: members?.filter((member) => member.kind === 'agent').map((member) => member.id) })
        return dispatchFromApp(
          {
            ...sendPlatform,
            agents,
            pick: pickDispatchTarget,
            // Use the same capture-before-append ordering as the desktop host.
            draftInChat: async (detail) => composeChatDraft(detail),
          },
          hosted.binding.extensionId,
          args,
          { chat: chat ? { id: chat.id, name: chat.name, members: members ?? [] } : null,
            ...(chat && hosted.binding.chatId ? { conversation: { chat: hosted.binding.chatId, files: chat.id } } : {}),
            ...(!contextHasMembers() && chat ? { readMembers: () => files.members(chat!.id) } : {}), preselect: null, local, spawnOn },
        )
      }
      case 'messagesHistory':
        return messagesForApp.history(args)
      case 'messagesSearch':
        return messagesForApp.search(args)
      // The chats this person is in, and who is in one: the desktop's answer (`app-files-core.ts`).
      case 'chatsList':
        return files.chats().then((chats) => ({ chats }))
      case 'chatsMembers':
        return Promise.resolve().then(() => files.members(chatOf(args))).then((members) => ({ members }))
      // `gugu.cloud` (31), as the person.
      case 'cloudRead':
        return cloudForApp.read(cloudApp(), args.name, (args.args ?? {}) as Record<string, unknown>)
      case 'cloudWrite':
        return cloudForApp.write(cloudApp(), args.name, (args.args ?? {}) as Record<string, unknown>)
      case 'cloudSubscribe':
        return Promise.resolve().then(() => {
          const topic = String(args.topic ?? '')
          const heardEvent = String(args.event ?? '')
          const key = `${topic}\n${heardEvent}`
          if (!cloudWatches.has(key)) cloudWatches.set(key, cloudForApp.watch(cloudApp(), args.topic, args.event, (heard) => event({ type: 'cloudHeard', topic, event: heardEvent, heard })))
        })
      case 'cloudUnsubscribe': {
        const key = `${String(args.topic ?? '')}\n${String(args.event ?? '')}`
        cloudWatches.get(key)?.()
        cloudWatches.delete(key)
        return Promise.resolve(undefined)
      }
      case 'pickAgent':
        return Promise.resolve().then(() => pickDispatchTarget(pickAgentAsk(args))).then((picked) => answerAgentPick(args, picked, (name, given) => cloudForApp.write(cloudApp(), name, given)))
      case 'showMessage':
        return files.messageToShow(args as never).then((detail) => hooks.showMessage(detail))
      case 'showSession': {
        if (args.peek === true && !hooks.peek) refused('invalid', 'Nothing opens beside this page here')
        // The session as the task tab lists it, on any of the person's computers (the phone has none of its own); listed
        // nowhere is the answer only when every computer's list was read.
        const sessionId = sessionIdOf(args.id)
        const shown = hooks.showSession(sessionId, args.peek === true)
        if ('unread' in shown) {
          const tail = shown.unread.length ? ` (not read: ${shown.unread.join(', ')})` : ''
          refused(shown.unread.length ? 'failed' : 'not-found', `Session ${sessionId} is not in your task list${tail}`)
        }
        return Promise.resolve(undefined)
      }
      case 'filesOpenWith':
        return openWith(args)
      case 'filesOpen':
        return files.open(surface(), { ref: chatRef(args.ref), ...(args.readOnly === true ? { readOnly: true } : {}), deferDetails: args.deferDetails === true }).then(withSelectionMenu)
      case 'filesReopen': {
        const ref = chatRef(args.ref)
        if (!('id' in ref)) refused('invalid', 'reopen takes a file by its id')
        return files.reopen(surface(), { ref: ref as Extract<ChatFileRef, { id: string }>, ...(args.readOnly === true ? { readOnly: true } : {}) }).then(withSelectionMenu)
      }
      case 'filesClose':
        return Promise.resolve(files.close(surface(), args as never))
      case 'filesRead':
        return files.read(surface(), { ref: { ...chatRef(args.ref), version: (args.ref as { version?: number }).version }, offset: Number(args.offset), length: Number(args.length) })
      case 'filesList':
        return files.groupFiles(chatPlace(args.place), chatListOptionsOf(args, true))
      case 'filesSearch':
        return Promise.resolve().then(() => files.search(fileSearchOf(args)))
      case 'filesRecent':
        return Promise.resolve().then(() => {
          const { limit } = fileSearchOf(args)
          return files.recent(limit === undefined ? {} : { limit })
        })
      case 'showContextMenu': {
        const menu = appContextMenuOf(args)
        const rect = frame.getBoundingClientRect()
        const selected: { id: string | null } = { id: null }
        const appItems = appMenuEntries(menu.items, (id) => { selected.id = id })
        // API 68 (@@@file-content-menu): the host's file menu for the frame's file, the App's rows after it, as on a computer.
        const conversation = selectionConversationOf({ session: session?.id, chat: hosted.binding.chatId })
        const items = menu.file ? appFileMenuItems(menu.file, { conversation: conversation?.kind === 'chat' ? conversation : null, file: await chatFileName(menu.file.ref, menu.file.version) },
          hostCatalog(matchSupportedLocale(hosted.binding.locale) ?? FALLBACK_LOCALE), {
            copy: (text) => platform.writeClipboardText(text),
            ask: async (ask) => (await import('../../session/renderer/features/sessions/annotations/file-selection-overlay')).runAppFileMenu(ask, { guest: frame, container: null, x: menu.x, y: menu.y }),
          }, appItems) : appItems
        const picked = await showRendererContentMenu(items, { x: rect.x + menu.x, y: rect.y + menu.y })
        const item = picked === null ? undefined : findContentMenuItem(items, picked)
        if (item?.enabled !== false) await item?.click?.()
        // A pick is the person's input in this App, as a tap on one of its commands is (@@@command-gesture).
        if (selected.id !== null) commandGestureUntil = performance.now() + ACTIVATION_LIFETIME_MS
        return selected.id
      }
      case 'filesViewPreferences':
        return files.viewPreferences(chatPlace(args.place), args.showAppData as boolean | undefined)
      case 'filesCreate':
        return files.create(chatPlace(args.place), args as never, { extensionId: hosted.binding.extensionId })
      case 'filesRename':
        return files.rename(surface(), { ref: chatRef(args.ref), name: String(args.name ?? '') })
      case 'filesKeep':
        return files.keep(surface(), { refs: (Array.isArray(args.refs) ? args.refs : []).map(chatRef), how: args.how })
      case 'filesMkdir':
        return files.mkdir(chatPlace(args.place), { path: args.path })
      case 'filesMove':
        return files.move(surface(), { ref: chatRef(args.ref), folder: args.folder, name: args.name })
      case 'filesRemove':
        return files.remove(surface(), { ref: chatRef(args.ref) })
      case 'filesReplace':
        return files.replace(surface(), { ref: chatRef(args.ref), file: args.file as AppFileUpload,
          expectedUpdatedAt: (args.expectedUpdatedAt ?? null) as string | null, expectedVersion: (args.expectedVersion ?? null) as number | null })
      case 'filesCanDelete':
        return files.canDelete(surface(), { refs: (Array.isArray(args.refs) ? args.refs : []).map(chatRef) })
      case 'filesVersions':
        return files.versions(surface(), { ref: chatRef(args.ref) })
      case 'filesReadVersion':
        return files.readVersion(surface(), { ref: chatRef(args.ref), n: Number(args.n) })
      case 'filesWatch':
        return watch(args)
      case 'filesUpload': {
        const chatId = chatPlace(args.place)
        if (args.pick === true) {
          // Opened now, in this very turn: the picker needs the person's activation.
          return pickFiles().then((picked) => (picked.length === 0 ? [] : files.upload(chatId, picked, { sourceMessageIds: args.sourceMessageIds, folder: args.folder, keep: args.keep })))
        }
        if (!Array.isArray(args.files)) refused('invalid', 'files.upload takes files, or none to pick')
        return files.upload(chatId, args.files as AppFileUpload[], { sourceMessageIds: args.sourceMessageIds, folder: args.folder, keep: args.keep })
      }
      case 'filesForward':
        // The shell's forward page (ChatFileForwardHost), as main's relay brings it up on the desktop.
        if (!Array.isArray(args.refs)) refused('invalid', 'files.forward(files): give one file or more')
        return files.forwardTargets(surface(), { refs: args.refs.map(chatRef) }).then((detail) => {
          window.dispatchEvent(new CustomEvent(APP_FORWARD_FILES_EVENT, { detail }))
        })
      case 'filesDownload':
        return download(args)
      // The App's own data folder and program: in a session they are its computer's (owner 10-16「程序跟着数据」), done
      // THERE; in a chat the data folder is the phone's own, and a phone runs no program.
      case 'callProgram':
      case 'readData':
      case 'listData':
      case 'writeData':
        return answerPhoneAppData(method, hosted.binding.extensionId, args)
      default:
        return refused('invalid', `Not available on the phone: ${method}`)
    }
  }

  // A slot command confers a browser-length gesture on its own frame.
  let commandGestureUntil = 0
  let documentStarted = false
  const onMessage = (messageEvent: MessageEvent<unknown>) => {
    if (!channel.accepts(messageEvent)) return
    const envelope = messageEvent.data as { m?: unknown } | null | undefined
    if (envelope?.m !== APP_FRAME_MARKER) return
    const message = envelope as FrameToHost
    // The new runtime's hello arrives before its first call. Retire the previous document's port,
    // file grants, modal pages and chrome here, before load would fire.
    if (message.t === 'hello') {
      if (documentStarted) void phoneModals.pageGone(pageId)
      documentStarted = true
      for (const { source } of watched.values()) readFiles.forget(source)
      watched = new Map()
      relay.pageGone(pageId)
      heldPort = null
      portWanted = false
      hooks.chrome({ title: null, badge: null, error: null })
      hooks.claimBack?.(false)
      return
    }
    if (message.t === 'painted') {
      hooks.painted?.()
      return
    }
    if (message.t === 'sync-port') {
      portWanted = true
      handOverPort()
      return
    }
    if (message.t !== 'call') return
    // The App's gate read it as the call left the App (gate.ts) — never this page's own activation, which any tap
    // anywhere on the screen gives. Or the person tapped one of the App's commands in its header just now (`command`).
    const gesture = message.gesture === true || performance.now() < commandGestureUntil
    let result: Promise<unknown>
    try {
      result = answer(message.method, (message.args ?? {}) as Record<string, unknown>, gesture)
    } catch (error) {
      result = Promise.reject(error)
    }
    result.then(
      (value) => send({ m: APP_FRAME_MARKER, t: 'result', id: message.id, ok: true, value }),
      (error: unknown) => send({ m: APP_FRAME_MARKER, t: 'result', id: message.id, ok: false, ...bridgeFailure(error) }),
    )
  }
  window.addEventListener('message', onMessage)
  let lastState = JSON.stringify(phoneAppState(hosted.binding.capabilities))
  const stateChanged = () => {
    const state = phoneAppState(hosted.binding.capabilities)
    const next = JSON.stringify(state)
    if (next !== lastState) { lastState = next; event({ type: 'appState', state }) }
  }
  const snapshot = () => new Map(cachedPhoneAgents(hosted.binding.extensionId, hosted.binding.capabilities).map((agent) => [agent.agentId, JSON.stringify(agent)]))
  let previous = snapshot()
  const stopState = onPhoneAppState(stateChanged)
  const stopAgents = subscribeDeviceSessions(() => {
    stateChanged()
    const next = snapshot()
    const changed = [...new Set([...previous.keys(), ...next.keys()])].filter((id) => previous.get(id) !== next.get(id))
    previous = next
    if (hosted.binding.capabilities.includes('agents:read') && changed.length) event({ type: 'agentsChanged', agentIds: changed })
  })

  return {
    pageId,
    update(binding) {
      const moved = binding.chatId !== hosted.binding.chatId || (binding.itemId ?? null) !== (hosted.binding.itemId ?? null)
      // Another group, or another handed-over file: the open files it could enter were the old ones'.
      if (moved) relay.revoke(pageId, 'unbound')
      hosted.binding = granted(binding)
      previous = snapshot()
      stateChanged()
      // Reuse the parent's existing subscriptions and host events for its sandboxed modal pages too.
      for (const [childHost, childBinding] of modalHosts) childHost.update({ ...childBinding, locale: binding.locale, themeMode: binding.themeMode, capabilities: binding.capabilities, guguNumber: binding.guguNumber })
      // Moved to a file a pill is waiting to open: its place is this page's now (after the context that names the file).
      const placed = () => { if (moved) for (const link of takeOpeningLinks(hosted.binding)) event(link) }
      // The theme is part of it: the page's ui.js picks its palette from context.themeMode.
      if (!moved) return event({ type: 'context', context: contextOf() })
      // Another chat: its members and the chat itself are read again before the page is told.
      members = null
      chat = undefined
      // The place goes whether or not the members could be read (the page is on that file either way).
      void readMembers().then(() => event({ type: 'context', context: contextOf() }), unread).then(placed)
    },
    /** These chats' files changed (the account revision bus names them): the ones the page asked about are told how those files are now. */
    filesChanged(changes) {
      const children = [...modalHosts.keys()].map((childHost) => childHost.filesChanged(changes))
      if (!hosted.binding.capabilities.includes('files:read')) return Promise.all(children).then(() => undefined)
      return Promise.all([...children, ...changes.filter(({ chatId }) => [...watched.values()].some(({ source }) => source === chatId)).map(({ chatId, itemIds }) => readChanged(chatId, itemIds))]).then(() => undefined)
    },
    /** Rows of the chat's members changed (the account revision bus): when that moved who is there, the frame is told. */
    membersChanged(changes) {
      for (const childHost of modalHosts.keys()) childHost.membersChanged(changes)
      if (!contextHasMembers()) return
      if (!rosterMoved(members ?? null, changes)) return
      void readMembers().then(() => event({ type: 'context', context: contextOf() }), unread)
    },
    /** One of the tab's declared toolbar / menu entries, picked on the slot's header (摩擦单 F13). */
    command(commandId) {
      commandGestureUntil = performance.now() + ACTIVATION_LIFETIME_MS
      event({ type: 'command', commandId })
    },
    /** The host's Back, to the page holding a Back step of its own (`claimBack`). */
    back() {
      event({ type: 'back' })
    },
    /** owner 10-16 The App's program on the session's computer sent a notification (`onProgramNotification`). */
    programNotified(notification) {
      for (const childHost of modalHosts.keys()) childHost.programNotified(notification)
      event({ type: 'programNotification', server: notification.server, method: notification.method, ...(notification.params === undefined ? {} : { params: notification.params }) })
    },
    dispose() {
      stopState()
      stopAgents()
      void phoneModals.pageGone(pageId)
      for (const { source } of watched.values()) readFiles.forget(source)
      watched = new Map()
      for (const stop of cloudWatches.values()) stop()
      cloudWatches.clear()
      window.removeEventListener('message', onMessage)
      relay.pageGone(pageId)
      frames.delete(pageId)
    },
  }
}
