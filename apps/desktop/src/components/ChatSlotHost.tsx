import { readableTopic } from '../lib/readableTopic'
import { useSidebarChatView } from '../lib/sidebarChatsBridge'
import { memo, useSyncExternalStore } from 'react'
import { createPortal } from 'react-dom'
import { CHAT_SLOT_PREFIX, InChatSlot, chatPartSlotKey, installShellSlots, readShellSlots } from '../lib/shellSlots'
import { ChatAreaPanel } from './ChatAreaPanel'
import { ChatSlotScope } from './chat/ChatSlotScope'
import type { ChatSlotHandlers } from '@/components/chat/chatSlotHandlers'
import { useChatStore, useStoreValueBy } from '../store/chatContext'
import { useTheme } from '../store/theme'
import { SessionUiTheme } from './sessionpage/SessionUiTheme'
import { UiPortalContainerProvider } from '@gugu/session-ui/react/primitives'
import { auxLayerOf } from '@renderer/app/aux-layers'

installShellSlots()

const EMPTY: ReadonlyMap<string, HTMLElement> = new Map()

/**
 * 把对话画进会话页留的格子(gugu-dev#181:对话是会话页的一块)。和对话页同一个群聊组件,
 * 话题、置顶、悄悄话、回应都是现成的;每个格子各是一条活的线(ChatSlotScope),和对话页正开着的那条互不挤占。
 * 块里没有群聊头:头上那排图标、对话的头像和名字、开着的话题画进这一块页签条上留的几格(chatPartSlotKey)。
 */
// memo: the shell re-renders on every tab switch; the chat blocks it portals must not (@@@shell-tab-store).
export const ChatSlotHost = memo(function ChatSlotHost(handlers: ChatSlotHandlers) {
  const { identitiesById, chatsRead, chatsLoadFailed } = useChatStore('identitiesById', 'chatsRead', 'chatsLoadFailed')
  const { theme } = useTheme()
  const sidebarView = useSidebarChatView()
  const slots = readShellSlots()
  const entries = useSyncExternalStore(
    (listener) => slots?.subscribeSlots(listener) ?? (() => undefined),
    () => slots?.getSlots() ?? EMPTY,
  )
  // Only what the slots below read: each re-render here redraws the whole chat block.
  const slotChatIds = [...entries.keys()].filter(key => key.startsWith(CHAT_SLOT_PREFIX)).map(key => key.slice(CHAT_SLOT_PREFIX.length))
  const chats = useStoreValueBy(store => store.chats, store => slotChatIds.map(id => {
    const chat = store.chats.find(chat => chat.id === id)
    return chat ? [id, chat.kind, chat.peer_user_id, chat.name] : null
  }))
  return (
    <>
      {[...entries].flatMap(([key, element]) => {
        if (!key.startsWith(CHAT_SLOT_PREFIX)) return []
        const chatId = key.slice(CHAT_SLOT_PREFIX.length)
        const chat = chats.find(chat => chat.id === chatId) ?? readableTopic.peekValue(chatId)
        if (!chat) return []
        const privateChat = chat.kind === 'dm'
        // Wait only while the initial directory read is unfinished. Missing identities can be permanent for human DMs.
        if (privateChat && !chatsRead && !chatsLoadFailed && (!chat.peer_user_id || !identitiesById[chat.peer_user_id])) return []
        // A slot in a window of its own (aux-window-host): its popups open in that window's layer, not behind it (aux-layers).
        const layer = auxLayerOf(element.ownerDocument)
        return [createPortal(
          // A block is session-page content the shell draws, in this React tree: its popups portal out of the mount, so they need
          // the session page's theme layer (the +, a file's ⋯, an App's menus).
          <UiPortalContainerProvider value={layer ?? undefined}><SessionUiTheme theme={theme}>
            <InChatSlot.Provider value={true}>
              <ChatSlotScope chatId={chatId}>
                <ChatAreaPanel
                  viewportKey={key}
                  navigationTarget={sidebarView.focusedChatId === chatId}
                  blockHost={{
                    actions: entries.get(chatPartSlotKey('actions', chatId)) ?? null,
                    icon: entries.get(chatPartSlotKey('icon', chatId)) ?? null,
                    title: entries.get(chatPartSlotKey('title', chatId)) ?? null,
                    tabs: entries.get(chatPartSlotKey('tabs', chatId)) ?? null,
                    composer: entries.get(chatPartSlotKey('composer', chatId)) ?? null,
                  }}
                  {...handlers}
                />
              </ChatSlotScope>
            </InChatSlot.Provider>
          </SessionUiTheme></UiPortalContainerProvider>,
          element,
          key,
        )]
      })}
    </>
  )
})
