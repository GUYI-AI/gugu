import { memo, useEffect, useMemo, useRef, useSyncExternalStore } from 'react'
import { ChatAreaPanel } from '../ChatAreaPanel'
import type { AssistantChatHandlers } from '../assistant/AssistantChatSlot'
import { useReportChatOnScreen } from '../../lib/onScreenChat'
import { installShellSlots, readShellSlots } from '../../lib/shellSlots'
import { APP_CONVERSATION_SLOT_PREFIX, installAppConversationSurfaceBridge, noteAppConversationDrawn, publishAppConversationSurfaces } from '../../lib/appConversationSurfaceBridge'
import { useAuth } from '../../store/auth'
import { portalToPaneSlot } from './paneSlotPortal'
import { useStoreValueBy } from '../../store/chatContext'
import { LOCAL_HOST, useInstalledApps, type InstalledApps } from '@/session/renderer/features/extensions/installed-extensions'
import { useReplica } from '../../lib/replica'
import { appSurfaceBindings, installedAs } from './appBindingReplicas'
import type { ExtensionManifest } from '@/session/shared/extensions/manifest'
import type { GrantedSurfaceBinding } from '@/session/shared/extensions/unread-binding'

installShellSlots()
installAppConversationSurfaceBridge()

const EMPTY: ReadonlyMap<string, HTMLElement> = new Map()

/**
 * #1925 An App's main page beside the conversation its binding is bound to: the shell's half. Which conversation may be
 * drawn is the host's — the signed-in account's own selection for that installed App, `chat:surface` granted, still a member
 * (main's `grantedSurfaceBindings`), with a stamp of that authority. Each App's column is kept or dropped by its own
 * authority alone: when another App is installed, updated, switched or removed, a column stays mounted with all it holds
 * (scroll, draft, voice input, a reply streaming in). It is dropped at once when its own authority changes — the account
 * switched; this App switched off, uninstalled or updated; main naming this App's grant, choice or switch as changed — and
 * drawn again only when a new read says so; a read whose stamp for it is new draws it anew. A conversation that left the
 * chat list is not drawn. Published to the session page (lib/appConversationSurfaceBridge.ts), which lays out the frame and
 * leaves the column's slot; the conversation itself is the ordinary native one (ChatAreaPanel), in this tree. Nothing of it
 * reaches the App.
 */
export function AppConversationSurfaceHost({ visible, ...handlers }: {
  /** 会话页那一屏此刻摆在眼前(MainLayout 的 tab 在「任务」):与「助理」App 的聊天同一条判据。 */
  visible: boolean
} & AssistantChatHandlers) {
  const { user } = useAuth()
  const ownerId = user?.id ?? null
  const installedReading = useInstalledApps(LOCAL_HOST)
  const installed = installedReading.state === 'value' ? installedReading.value : null
  const inventory = installed?.manifests
  // Unknown: no column is placed yet (it comes with the list), and `lapsed` below keeps what was verified meanwhile.
  const placing = placeableAppSurfaces(installed)
  const wanted = placing.length > 0
  // main's verified bindings (`appSurfaceBindings`), followed for the account even while no App places a column, so an App
  // reinstalled is drawn only after a new read; asked of main only while one does.
  const reading = useReplica(appSurfaceBindings, ownerId ? [] : null, { read: wanted })
  // Not read yet, or unreadable: no column (an authority not verified draws nothing).
  const current = reading.state === 'value' ? reading.value : null
  const lapsed = lapsedAppSurfaces(current, installed, placing)
  // What is installed changed and a column lapsed for it: read again, once per list.
  const lapsedOn = useRef<object | null>(null)
  useEffect(() => {
    if (lapsed.length === 0 || !inventory || lapsedOn.current === inventory) return
    lapsedOn.current = inventory
    void appSurfaceBindings.refresh()
  }, [lapsed.length, inventory])
  const candidates = appSurfaceCandidates(ownerId, placing, current?.bindings, lapsed)
  // Still in it: the chat list is the account's own membership, as the rail's unread source reads it.
  const wantedChats = candidates.map(([, chatId]) => chatId)
  const present = useStoreValueBy((store) => store.chats.filter((chat) => wantedChats.includes(chat.id)).map((chat) => chat.id),
    (store) => store.chats.filter((chat) => wantedChats.includes(chat.id)).map((chat) => chat.id))
  const signature = JSON.stringify(candidates.filter(([, chatId]) => present.includes(chatId)))
  // The signature is the dependency: a new object only when what may be drawn, or its authority, changed.
  const drawable = useMemo(() => new Map((JSON.parse(signature) as [string, string, string][]).map(([id, chatId, authority]) => [id, { chatId, authority }])), [signature])
  useEffect(() => {
    publishAppConversationSurfaces(Object.fromEntries([...drawable].map(([id, { chatId }]) => [id, chatId])))
  }, [drawable])
  useEffect(() => () => publishAppConversationSurfaces({}), [])

  const slots = readShellSlots()
  const entries = useSyncExternalStore(
    (listener) => slots?.subscribeSlots(listener) ?? (() => undefined),
    () => slots?.getSlots() ?? EMPTY,
  )
  return (
    <>
      {[...entries].flatMap(([key, element]) => {
        if (!key.startsWith(APP_CONVERSATION_SLOT_PREFIX)) return []
        const surface = drawable.get(key.slice(APP_CONVERSATION_SLOT_PREFIX.length))
        // Keyed by its authority too: the same conversation under a new grant, choice or installation is drawn anew.
        return surface && ownerId ? [portalToPaneSlot(<AppConversationColumn chatId={surface.chatId} viewportKey={key} visible={visible} {...handlers} />, element, `${key}#${surface.authority}`)] : []
      })}
    </>
  )
}

function placeableAppSurfaces(installed: InstalledApps | null) {
  return installed ? installed.manifests.filter((manifest) => manifest.contributes.conversationSurface && installed.isEnabled(manifest.id)) : []
}

function lapsedAppSurfaces(
  current: { bindings: Record<string, GrantedSurfaceBinding>; installed: Record<string, string> } | null,
  installed: InstalledApps | null,
  placing: ExtensionManifest[],
) {
  // An App switched off, uninstalled, or not as it was installed when read: not drawn — only a new read brings it back.
  return current && installed ? Object.keys(current.bindings).filter((id) => !placing.some((manifest) => manifest.id === id && current.installed[id] === installedAs(installed, manifest))) : []
}

function appSurfaceCandidates(
  ownerId: string | null,
  placing: ExtensionManifest[],
  bindings: Record<string, GrantedSurfaceBinding> | undefined,
  lapsed: string[],
) {
  return placing.flatMap((manifest) => {
    const binding = bindings?.[manifest.id]
    if (!binding || lapsed.includes(manifest.id)) return []
    return binding.ownerId === ownerId && binding.name === manifest.contributes.conversationSurface?.binding ? [[manifest.id, binding.chatId, binding.authority] as const] : []
  })
}

/**
 * The native conversation in the column: seen only while the slot is up and the session page is on screen — the one rule
 * read confirmation follows there. Opening the App does not confirm anything.
 */
const AppConversationColumn = memo(function AppConversationColumn({ chatId, viewportKey, visible, ...handlers }: {
  chatId: string; viewportKey: string; visible: boolean
} & AssistantChatHandlers) {
  useReportChatOnScreen(visible ? chatId : null)
  // A draft for this chat (`gugu.dispatch`) lands in this composer while it is drawn: the chat need not come up (MainLayout).
  useEffect(() => noteAppConversationDrawn(chatId), [chatId])
  return <ChatAreaPanel chatId={chatId} viewportKey={viewportKey} hidden={!visible} {...handlers} />
})
