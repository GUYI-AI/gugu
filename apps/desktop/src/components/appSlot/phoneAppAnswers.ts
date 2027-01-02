import { fileBlob } from '@gugu/core/shared/fileResolver'
import { platform } from '../../platform'
import { withHandoverNotice } from '../../lib/handover'
import { keepFile } from '../../lib/files/keepFile'
import { saveWithFeedback } from '../../lib/files/saveFeedback'
import { notify } from '../../lib/notices'
import { messageForUser } from '../../lib/userFacingError'
import { i18n } from '../../i18n'
import { readCachedDevices } from '../../store/devicesCache'
import { listedSession, liveDeviceSessions } from '../../session/renderer/lib/remote-sessions/session-directory'
import type { ChatFileRef, FileSurface } from '../../session/shared/extensions/app-files-core'
import {
  boxOnWindow,
  fileRefOf,
  isWorkspace,
  openingNameOf,
  openingViewOf,
  opensAsLink,
  openWithIntentOf,
  openWithTabOf,
  placeOf,
  workspaceFolder,
  workspaceSession,
  type AppOpenWithDetail,
  type PeekTarget,
} from '../../session/shared/extensions/app-runtime-protocol'
import type { CoalescedReads } from '../../session/shared/extensions/coalesced-reads'
import { openerChoice, placeFor, requireOwnTabChoice } from '../../session/shared/extensions/file-openers'
import { folderElsewhereRefusal } from '../../session/shared/extensions/machine-call'
import { holdPlaceForOpeningPage } from './phoneChatFiles'
import { appsHereNow, files, installedNow, type HostedFrame } from './phoneHostState'
import { openPhoneWorkingCopyFile, type ReadWorkingCopyChunk } from './phone-working-copy-file'
import { phoneApps } from './phoneApps'

export function refused(code: string, message: string): never {
  throw Object.assign(new Error(message), { code })
}

type PhoneAppDataMethod = 'callProgram' | 'readData' | 'listData' | 'writeData'

/** In a chat, the App's data folder is the phone's own. Session calls are routed by the frame host. */
export function answerPhoneAppData(method: PhoneAppDataMethod, appId: string, args: Record<string, unknown>) {
  switch (method) {
    case 'callProgram':
      return refused('invalid', 'Not available on the phone: callProgram (a phone runs no program; a page in a session calls its computer\'s)')
    case 'readData':
      return phoneApps.data.read(appId, typeof args.path === 'string' ? args.path : '')
    case 'listData':
      return phoneApps.data.list(appId, typeof args.path === 'string' ? args.path : '.')
    case 'writeData':
      if (typeof args.content !== 'string') refused('invalid', 'content must be a string')
      return phoneApps.data.write(appId, typeof args.path === 'string' ? args.path : '', args.content)
  }
}

/** A chat file a call names: a phone has no session's working copy to reach. */
export function chatRef(value: unknown): ChatFileRef {
  const ref = fileRefOf(value)
  if (isWorkspace(ref)) refused('not-found', 'A phone has no folders of a computer (session working copies, projects): only chat files')
  return ref as ChatFileRef
}

export function chatPlace(value: unknown): string {
  const place = placeOf(value)
  if (isWorkspace(place)) refused('not-found', 'A phone has no folders of a computer (session working copies, projects): only chat files')
  return (place as { chat: string }).chat
}

/** A project folder's machine as the phone knows it: its name for what a refusal says, and whether it is there. */
export function folderMachine(deviceId: string) {
  const device = readCachedDevices().find((known) => known.device_id === deviceId)
  return { deviceId, deviceLabel: device?.label || device?.hostname || null, online: device?.is_online }
}

interface PhoneAppOpenContext {
  hosted: HostedFrame
  surface(): FileSurface
  hooks: {
    openWith(detail: AppOpenWithDetail): void
    openWorkingCopy?(path: string, read: ReadWorkingCopyChunk): void
  }
  peek(target: PeekTarget): void
}

function openPhoneChatFile(
  ref: ChatFileRef,
  args: Record<string, unknown>,
  tab: string | undefined,
  intent: ReturnType<typeof openWithIntentOf>,
  { hosted, surface, hooks, peek }: PhoneAppOpenContext,
) {
  // A plain open of a chat file: a link to it, opened as main has the desktop window open it (its tab waiting meanwhile).
  if (opensAsLink(ref, { ask: args.ask === true, peek: args.peek === true, tab })) {
    files.mayName(surface(), ref.id, 'opening')
    const named = openingNameOf(args)
    // The clicked picture's box, from the page's to the window's: this host draws the page's frame.
    const { among, origin } = openingViewOf(ref, args)
    const onWindow = origin ? boxOnWindow(origin, hosted.frame.getBoundingClientRect()) : undefined
    const action = { kind: 'openChatFile' as const, ...(among ? { among } : {}), ...(onWindow ? { origin: onWindow } : {}), itemId: ref.id, ...(ref.chat ? { chatId: ref.chat } : {}), ...(intent ? { intent } : {}), ...(named ? { fileName: named } : {}),
      ...(args.at && typeof args.at === 'object' ? { at: args.at as Record<string, string> } : {}),
      ...(args.viewState && typeof args.viewState === 'object' && !Array.isArray(args.viewState) ? { viewState: args.viewState as Record<string, unknown> } : {}) }
    return import('../../session/renderer/features/apps/host-action-handlers')
      .then(({ applyAppHostAction }) => applyAppHostAction({ origin: { pageId: null, extensionId: hosted.binding.extensionId, sessionId: null, tabId: hosted.binding.tabId, chatId: hosted.binding.chatId }, action }))
      .then(() => undefined)
  }
  return files.openTarget(surface(), { ref: chatRef(args.ref) }).then((target) => {
    const choice = tab === undefined
      ? openerChoice(target.typedName, appsHereNow(), 'chat', phoneApps.remembered, args.ask === true)
      : requireOwnTabChoice(target.typedName, appsHereNow(), 'chat', hosted.binding.extensionId, tab)
    // A pill in the page: its place, for the page about to open the file — as a file link in the chat (`groupFileOpener`).
    const place = placeFor(choice, args.at)
    if (place) holdPlaceForOpeningPage(target.chatId, target.itemId, place.candidate, place.at)
    // Beside the page: a file nobody here opens shows in the host's preview there.
    if (args.peek === true) return peek({ kind: 'chat', detail: { ...target, choice, intent } })
    hooks.openWith({ ...target, choice, intent, ...(args.viewState && typeof args.viewState === 'object' && !Array.isArray(args.viewState) ? { viewState: args.viewState as Record<string, unknown> } : {}) })
  })
}

export function answerPhoneAppOpenWith(args: Record<string, unknown>, context: PhoneAppOpenContext) {
  const { hosted, hooks } = context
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
      const manifest = installedNow().manifestFor(hosted.binding.extensionId)
      if (!manifest) refused('not-installed', 'This App is not installed')
      return openPhoneWorkingCopyFile({ extensionId: manifest.id, extensionName: manifest.name, version: manifest.version }, folderMachine(folder.deviceId), ref, hooks.openWorkingCopy)
    }
    const id = workspaceSession(ref)
    const listed = id ? listedSession(readCachedDevices(), liveDeviceSessions(), id) : null
    if (!listed || !('row' in listed)) refused('not-found', 'This session is not in your task list')
    const manifest = installedNow().manifestFor(hosted.binding.extensionId)
    if (!manifest) refused('not-installed', 'This App is not installed')
    const device = readCachedDevices().find((device) => device.device_id === listed.row.deviceId)
    // The phone has no host for an App's session-file tab yet: its existing file preview is the available opener.
    return openPhoneWorkingCopyFile(
      { extensionId: manifest.id, extensionName: manifest.name, version: manifest.version },
      { id: id!, deviceId: listed.row.deviceId, deviceLabel: device?.label ?? null, online: device?.is_online },
      ref, hooks.openWorkingCopy,
    )
  }
  return openPhoneChatFile(ref, args, tab, intent, context)
}

export async function answerPhoneAppDownload(args: Record<string, unknown>, surface: () => FileSurface) {
  // API 20: several files go out through the share sheet at once (a phone has no folder to pick) — how many were handed.
  if (Array.isArray(args.refs)) {
    if (args.refs.length === 0) refused('invalid', 'files.download(files): give one file or more')
    if (!platform.capabilities.shareToApps) refused('invalid', 'Not available on this phone: sharing several files')
    const refs = args.refs
    let handed = 0
    const shared = await withHandoverNotice(i18n.t('forward.preparingShare', { ns: 'messaging' }), async (signal) => {
      const sources = await Promise.all(refs.map((ref) => files.downloadSource(surface(), { ref: chatRef(ref) })))
      handed = sources.length
      const { saved } = await keepFile(sources.map((source) => ({ ref: { item_id: source.id }, name: source.name, actor: source.kind === 'file' ? source.file.reader : undefined })), async (leave) => {
        await platform.shareToApps({
          files: sources.flatMap((source) => (source.kind === 'file' ? [{ file: source.file, name: source.name }] : [])),
          blobs: sources.flatMap((source) => (source.kind === 'text' ? [{ blob: new Blob([source.text], { type: 'text/plain;charset=utf-8' }), name: source.name }] : [])),
          signal, leave,
        })
        return { saved: true }
      })
      if (!saved) {
        handed = 0
        await Promise.all(sources.map((source) => (source.kind === 'file' ? source.file.dispose() : undefined)))
      }
    })
    return shared ? handed : 0
  }
  return files.downloadSource(surface(), { ref: chatRef(args.ref) }).then(async (source) => {
    // The one save every 「保存」 takes (platform.saveFile: the system's 「保存到…」 on the phone), under the file's
    // own name — a file in OSS has a link named by its hash (#7290). Cancelled in the system picker = false.
    try {
      let ran = false
      const { saved } = await keepFile([{ ref: { item_id: source.id }, name: source.name, actor: source.kind === 'file' ? source.file.reader : undefined }], (leave) => { ran = true; return saveWithFeedback(`app:${JSON.stringify(args.ref)}`, source.name, leave, async (task) => task.save(
        source.kind === 'file' ? await fileBlob(source.file) : new Blob([source.text], { type: 'text/plain;charset=utf-8' }), source.name,
      )) })
      // Refused: nothing else gives the handle back.
      if (!ran && source.kind === 'file') await source.file.dispose()
      return saved
    } catch (error) {
      // The App hears the refusal; the person who tapped is told too.
      notify({ title: i18n.t('chatArea.downloadFailed', { ns: 'messaging' }), description: messageForUser(error), tier: 'error' })
      throw error
    }
  })
}

export type PhoneFileWatches = Map<string, { named: string; source: string }>

export async function answerPhoneAppFileWatch(
  args: Record<string, unknown>,
  currentWatches: () => PhoneFileWatches,
  readFiles: CoalescedReads,
): Promise<void> {
  if (typeof args.watchId !== 'string' || !args.watchId) refused('invalid', 'A file watch needs its subscription id')
  const named = chatPlace(args.place)
  const watched = currentWatches()
  if (args.on === false) {
    const existing = watched.get(args.watchId)
    watched.delete(args.watchId)
    if (existing && ![...watched.values()].some(({ source }) => source === existing.source)) readFiles.forget(existing.source)
  } else {
    const source = await files.resourceChat(named)
    if (currentWatches() !== watched) return
    if (watched.has(args.watchId)) refused('invalid', 'This file watch is already registered')
    watched.set(args.watchId, { named, source })
  }
  return Promise.resolve(undefined)
}
