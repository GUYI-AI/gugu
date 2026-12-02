import { memo, useEffect, useMemo, useRef, useSyncExternalStore } from 'react'
import { ChatAreaPanel } from '../ChatAreaPanel'
import type { ChatSlotHandlers } from '@/components/chat/chatSlotHandlers'
import { useReportChatOnScreen } from '../../lib/onScreenChat'
import { installShellSlots, readShellSlots } from '../../lib/shellSlots'
import { APP_CONVERSATION_SLOT_PREFIX, installAppConversationSurfaceBridge, noteAppConversationDrawn, publishAppConversationSurfaces } from '../../lib/appConversationSurfaceBridge'
import { useAuth } from '../../store/auth'
import { portalToPaneSlot } from './paneSlotPortal'
import { useStoreValueBy } from '../../store/chatContext'
import { LOCAL_HOST, useInstalledApps } from '@/session/renderer/features/extensions/installed-extensions'
import { useReplica } from '../../lib/replica'
import { appSurfaceBindings, installedAs } from './appBindingReplicas'

installShellSlots()
installAppConversationSurfaceBridge()

const EMPTY: ReadonlyMap<string, HTMLElement> = new Map()

/**
 * Draw the native chat beside an installed App only under its current account, verified surface grant and membership.
 * Each grant has its own authority key, so changes to another App leave this chat's scroll and draft in place.
 */
export function AppConversationSurfaceHost({ visible, ...handlers }: {
  /** 会话页那一屏此刻摆在眼前(MainLayout 的 tab 在「任务」):与「助理」App 的聊天同一条判据。 */
  visible: boolean
} & ChatSlotHandlers) {
  const { user } = useAuth()
  const ownerId = user?.id ?? null
  const installedReading = useInstalledApps(LOCAL_HOST)
  const installed = installedReading.state === 'value' ? installedReading.value : null
  const inventory = installed?.manifests
  // Unknown: no column is placed yet (it comes with the list), and `lapsed` below keeps what was verified meanwhile.
  const placing = installed?.manifests.filter(manifest => manifest.contributes.conversationSurface && installed.isEnabled(manifest.id))
  // main's verified bindings (`appSurfaceBindings`), followed for the account even while no App places a column, so an App
  // reinstalled is drawn only after a new read; asked of main only while one does.
  const reading = useReplica(appSurfaceBindings, ownerId ? [] : null, { read: Boolean(placing?.length) })
  // Not read yet, or unreadable: no column (an authority not verified draws nothing).
  const current = reading.state === 'value' ? reading.value : null
  const lapsed = current && installed && placing
    ? Object.keys(current.bindings).filter(id => !placing.some(manifest => manifest.id === id && current.installed[id] === installedAs(installed, manifest)))
    : []
  // What is installed changed and a column lapsed for it: read again, once per list.
  const lapsedOn = useRef<object | null>(null)
  useEffect(() => {
    if (lapsed.length === 0 || !inventory || lapsedOn.current === inventory) return
    lapsedOn.current = inventory
    void appSurfaceBindings.refresh()
  }, [lapsed.length, inventory])
  const candidates = placing ? placing.flatMap(manifest => {
    const binding = current?.bindings[manifest.id]
    if (!binding || lapsed.includes(manifest.id)) return []
    return binding.ownerId === ownerId && binding.name === manifest.contributes.conversationSurface?.binding
      ? [[manifest.id, binding.chatId, binding.authority] as const] : []
  }) : []
  // Still in it: the chat list is the account's own membership, as the rail's unread source reads it.
  const wantedChats = new Set(candidates.map(([, chatId]) => chatId))
  const presentChats = (store: { chats: readonly { id: string }[] }) => store.chats.filter(chat => wantedChats.has(chat.id)).map(chat => chat.id)
  const present = useStoreValueBy(presentChats, presentChats)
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

/**
 * The native conversation in the column: seen only while the slot is up and the session page is on screen — the one rule
 * read confirmation follows there. Opening the App does not confirm anything.
 */
const AppConversationColumn = memo(function AppConversationColumn({ chatId, viewportKey, visible, ...handlers }: {
  chatId: string; viewportKey: string; visible: boolean
} & ChatSlotHandlers) {
  useReportChatOnScreen(visible ? chatId : null)
  // A draft for this chat (`gugu.dispatch`) lands in this composer while it is drawn: the chat need not come up (MainLayout).
  useEffect(() => noteAppConversationDrawn(chatId), [chatId])
  return <ChatAreaPanel chatId={chatId} viewportKey={viewportKey} hidden={!visible} {...handlers} />
})
