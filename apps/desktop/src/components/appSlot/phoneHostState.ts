import { rendererLogger } from '../../lib/log'
import { getRendererAccessToken } from '../../lib/sessionPublication'
import { AppFileError, createAppFiles } from '../../session/shared/extensions/app-files-core'
import { AppSendError, type AppSendPlatform } from '../../session/shared/extensions/app-send-core'
import { createAppMessages } from '../../session/shared/extensions/app-messages-core'
import { createAppCloud, type CloudChannel } from '../../session/shared/extensions/app-cloud-core'
import { listenTo } from '../../lib/connection'
import { FileSyncRelay, fileServiceUrl, webSocketUrl, type PageSync } from '../../session/shared/extensions/file-sync-core'
import { userIdFromSupabaseAccessToken } from '@gugu/core/cloud/runtimeAuthProvider'
import { type ExtensionHostEvent } from '../../session/shared/extensions/bridge-protocol'
import { localizedManifestText } from '../../session/shared/extensions/catalog'
import { claimantOf } from '../../session/shared/extensions/file-openers'
import { type ExtensionCapability, type ExtensionManifest } from '../../session/shared/extensions/manifest'
import { readDisplayIdentities } from '../../lib/identityReadAdapter'
import { memberFaces } from '../../lib/memberFaces'
import { agentCardOf } from '../../session/shared/extensions/agent-card'
import type { ExtensionAgentCard } from '../../session/shared/extensions/bridge-protocol'
import { readCachedDevices } from '../../store/devicesCache'
import { peekInstalledApps, PHONE_HOST, type InstalledApps } from '../../session/renderer/features/apps/installed-apps'
import { fileIconKey } from '../../session/shared/extensions/app-icon'
import { phoneApps } from './phoneApps'
import { AppModalSessions } from '../../session/shared/extensions/app-modal'
import { closeAppModal } from '../appModal/appModal'

/**
 * The phone App host's services (phoneAppHost.ts): the frames it hosts, the one file-sync relay, and the dispatch,
 * messages, cloud and files answers. Created once, when the host first loads; the host imports this module last,
 * so they are made after every other import, as before.
 */
export const log = rendererLogger('app-slot/phone-host')

export interface PhoneAppBinding {
  widget?: import('../../session/shared/extensions/app-runtime-protocol').AppWidget
  modal?: { id: string; data?: unknown }
  extensionId: string
  /** The slot drawing it. */
  tabId: string
  viewState?: Record<string, unknown>
  navigation?: { canBack: boolean; canForward: boolean; backToConversation?: boolean }
  tabName: string
  /** The conversation it is in (`AppWhere`): the chat it is drawn for; in a session's tab, the person's private chat with its agent. */
  chatId: string | null
  /**
   * owner 10-16 The session it is drawn in, on one of the person's computers (the phone has none of its own): what its
   * context says, and where its `callProgram` runs.
   */
  session?: { id: string; deviceId: string; deviceLabel: string | null; projectId?: string; chatId?: string; online?: boolean }
  itemId?: string
  /** What the App's manifest declares (preinstalled: reviewed with gugu, no consent asked). */
  capabilities: readonly ExtensionCapability[]
  locale: string
  themeMode: 'light' | 'dark'
  /** The signed-in person's own 咕咕号 (`operator.guguNumber`): absent before their profile is read. */
  guguNumber?: number | null
}


export interface HostedFrame {
  frame: HTMLIFrameElement
  binding: PhoneAppBinding
  /** Its open files with the relay, once it opened a file: the port went to its document. */
  syncPage(): PageSync
  deliver(event: ExtensionHostEvent): void
}

export const frames = new Map<number, HostedFrame>()
export const phoneModals = new AppModalSessions<PhoneAppBinding>((modal) => { closeAppModal(modal.id) })

export const relay = new FileSyncRelay({
  serviceUrl: () => webSocketUrl(fileServiceUrl()),
  connect(url, protocols, events) {
    const ws = new WebSocket(url, protocols)
    ws.binaryType = 'arraybuffer'
    ws.onopen = () => events.open()
    ws.onmessage = (event) => {
      if (event.data instanceof ArrayBuffer) events.message(new Uint8Array(event.data))
    }
    ws.onclose = (event) => events.close(event.code, event.reason)
    ws.onerror = () => events.error('connection error')
    return {
      send: (frame) => ws.send(frame as Uint8Array<ArrayBuffer>),
      close: (code, reason) => ws.close(code, reason),
      // A browser WebSocket has no ping of its own; the service pings (Hocuspocus Ping) and the
      // relay answers. A dead network closes the socket, and the providers retry.
      ping: () => false,
      terminate: () => ws.close(),
    }
  },
  token: async () => getRendererAccessToken(),
  hasCapability: (appId, capability) =>
    [...frames.values()].some((hosted) => hosted.binding.extensionId === appId && hosted.binding.capabilities.includes(capability)),
  warn: (message, data) => log.warn(data ?? {}, message),
})

/** What is installed, as an App's call is answered (one moment): a call meeting it unread is refused loudly. */
export function installedNow(): InstalledApps {
  const installed = peekInstalledApps(PHONE_HOST)
  if (!installed) throw new Error('The Apps on this phone are not read yet')
  return installed
}

export function appsHereNow(): ExtensionManifest[] {
  const installed = installedNow()
  return installed.manifests.filter((manifest) => installed.isEnabled(manifest.id))
}

/** `gugu.dispatch` (15): the desktop's answer (`app-send-core.ts`), as the person signed in to this page. */
export const sendPlatform: AppSendPlatform = {
  async account() {
    const token = getRendererAccessToken()
    const userId = token ? userIdFromSupabaseAccessToken(token) : null
    if (!token || !userId) throw new AppSendError('failed', 'Not signed in')
    return { token, userId }
  },
}
/** `gugu.messages`: the desktop's answer (`app-messages-core.ts`), as the person signed in to this page. */
export const messagesForApp = createAppMessages(sendPlatform)
/** A cloud channel on this page's connection, signed in as the person. */
const cloudChannel: CloudChannel = (topic, event, onPayload, onSubscribed) =>
  listenTo(topic, event, payload => onPayload((payload ?? {}) as Record<string, unknown>), onSubscribed)
/** `gugu.cloud`: the desktop's answer (`app-cloud-core.ts`), as the person signed in to this page. */
export const cloudForApp = createAppCloud({ account: () => sendPlatform.account(), channel: cloudChannel })

/** `<gugu-agent-picker>` (87) on a phone: one of the person's agents as its button shows it; null: not theirs or gone. */
export async function phoneAgentCard(agentId: string): Promise<ExtensionAgentCard | null> {
  const token = getRendererAccessToken()
  const userId = token ? userIdFromSupabaseAccessToken(token) : null
  if (!userId) throw new AppFileError('failed', 'Not signed in')
  const [identity] = await readDisplayIdentities([agentId.replace(/^user:/, '')])
  if (!identity || identity.owner_user_id !== userId) return null
  const faces = await memberFaces([{ id: identity.id, avatar: identity.avatar }])
  return agentCardOf(identity, userId, readCachedDevices(), faces[identity.id] ?? null)
}

export const files = createAppFiles({
  async resolveFile(ref, actorId, options) {
    if (options.localOnly) return null;
    if (!('id' in ref)) throw new AppFileError('invalid', 'A stored file must be resolved by its id');
    const { resolveFile, fileReader, fileReadSignal } = await import('../../lib/fileAccess');
    return resolveFile({ item_id: ref.id }, fileReader(actorId), { signal: fileReadSignal() });
  },
  async uploadKept(itemId, actorId) {
    const { resolveFile, fileReader, fileReadSignal } = await import('../../lib/fileAccess');
    await resolveFile.uploadKept({ item_id: itemId }, fileReader(actorId), fileReadSignal());
  },
  // Who opens a group file of this kind here — the same choice a tap makes (摩擦单 F39).
  async claimant(typedName) {
    const candidate = claimantOf(typedName, appsHereNow(), 'chat', phoneApps.remembered)
    if (!candidate) return null
    // The icon it declared for this kind of file (`fileIcons`), as this page re-encoded it (app-icon.ts) — as main does on the desktop.
    const installed = installedNow()
    const icon = installed.icons[fileIconKey(candidate.tabKind, candidate.suffix)] ?? null
    return { suffix: candidate.suffix, state: candidate.state, app: { id: candidate.extensionId, name: localizedManifestText(candidate.app, installed.locale).name, icon } }
  },
  async account() {
    const token = getRendererAccessToken()
    const userId = token ? userIdFromSupabaseAccessToken(token) : null
    if (!token || !userId) throw new AppFileError('failed', 'Not signed in')
    return { token, userId }
  },
  hasCapability: (appId, capability) =>
    [...frames.values()].some((hosted) => hosted.binding.extensionId === appId && hosted.binding.capabilities.includes(capability)),
  // Who people are, read the way the rest of this page reads them (the IM's one identity reader).
  identities: async (_token, ids) =>
    (await readDisplayIdentities(ids)).map((identity) => ({ id: identity.id, name: identity.display_name, avatar: identity.avatar, kind: identity.type })),
  // Drawn here, as this page draws every face.
  faces: memberFaces,
  warn: (message, data) => log.warn(data ?? {}, message),
  sync: {
    onPageRelease: (listener) => relay.onPageRelease(listener),
    ensureFor: (asAgent) => { relay.ensureFor(asAgent) },
    pageFor: (pageId) => {
      const hosted = frames.get(pageId)
      if (!hosted) throw new AppFileError('failed', 'This surface is gone')
      return hosted.syncPage()
    },
    grant: (page, grant) => relay.grant(page, grant),
    ungrant: (pageId, docName) => relay.ungrant(pageId, docName),
    revoke: (pageId, reason, docNames) => relay.revoke(pageId, reason, docNames),
  },
})
