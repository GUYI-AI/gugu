import { readableTopic } from '../lib/readableTopic'
import { useSidebarChatView } from '../lib/sidebarChatsBridge'
import { memo, useState, useSyncExternalStore } from 'react'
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
import { observer } from 'mobx-react-lite'
import type { MessageItem } from '@gugu/core/shared/types/chat'
import { auxWindows } from '@renderer/app/aux-windows'
import type { ChatPanelTab } from '@renderer/features/chats/chat-tabs/chat-layouts'
import { readChatSummary } from '@/lib/chatSummariesBridge'
import { ChatTabPortals } from './appSlot/ChatTabHosts'
import { GroupTabContent } from './appSlot/GroupTabContent'
import { useChatOpener } from './appSlot/useChatOpener'
import { LiveForwardMessageDialog } from './chat/ForwardMessageDialog'
import { useForwardToChats } from './chat/forwardToChats'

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
      <WindowPanels />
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

// The conversation's slot goes away on navigation. Its detached tabs still have slots of their own.
// Keep the file viewer mounted without keeping a hidden message list or marking that chat as read.
const WindowPanels = observer(function WindowPanels() {
  const { theme } = useTheme()
  return <>{[...auxWindows.windows.values()].map(({ id, content }) => content.kind === 'chat-tab' && (
    <ChatTabPortals key={id} chatId={content.chatId} windowPaneId={content.paneId}
      panel={tab => <SessionUiTheme theme={theme}><WindowPanel chatId={content.chatId} tab={tab} /></SessionUiTheme>} />
  ))}</>
})

function WindowPanel({ chatId, tab }: { chatId: string; tab: ChatPanelTab }) {
  const source = readChatSummary(chatId)?.sourceChatId ?? readableTopic.peekValue(chatId)?.source_chat_id ?? chatId
  // Direct Open With actions belong to this window. Only the conversation takes new global file requests.
  const opener = useChatOpener(chatId, undefined, () => false, source)
  const [forward, setForward] = useState<MessageItem | null>(null)
  const send = useForwardToChats()
  return <>
    <GroupTabContent chatId={chatId} tabId={tab.tabId} item={tab.item} tabbed inWindow mobile={false}
      visible={tab.shown} onOpenWith={opener.openWith} onForward={setForward} />
    {opener.overlay}
    {forward && <LiveForwardMessageDialog messages={[forward]} sourceChatId={forward.chat_id}
      onForward={(targets, note, sent) => send([{ kind: 'message', message: forward }], targets, note, sent)}
      onClose={() => setForward(null)} />}
  </>
}
