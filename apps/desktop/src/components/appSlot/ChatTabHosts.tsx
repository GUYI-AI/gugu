import { observer } from 'mobx-react-lite'
import { Fragment, useEffect, useSyncExternalStore, type ComponentProps, type ReactNode } from 'react'
import { chatTabSlotKey, readShellSlots } from '../../lib/shellSlots'
import { portalToPaneSlot } from './paneSlotPortal'
import { chatLayoutOf, chatPaneOf, chatTabOf, focusedChatTab, infoTabOf, panelTabOf, panelTabsOf, type ChatPanelTab } from '../../session/renderer/features/chats/chat-tabs/chat-layouts'
import { PaneValueProvider } from '@renderer/features/tabs/pane-context'
import { makesPaneCurrent } from '@renderer/features/tabs/pane-activation'

const EMPTY: ReadonlyMap<string, HTMLElement> = new Map()

/** Input belongs to the React tree that draws it, including content portaled into a pane's empty DOM slot. */
export const ChatPaneContent = observer(function ChatPaneContent({ chatId, tabId, inPane = false, ...props }: ComponentProps<'div'> & { chatId: string; tabId?: string; inPane?: boolean }) {
  const focus = (event: { target: EventTarget }) => {
    if (!makesPaneCurrent(event.target)) return
    const layout = chatLayoutOf(chatId)
    const id = tabId ?? chatTabOf(layout)
    if (layout.focusedPane.resolvedActiveTabId === id) return
    if (id) chatPaneOf(chatId, id)?.setActiveTab(id)
  }
  const content = <div {...props} onPointerDownCapture={focus} onFocusCapture={focus} />
  if (!inPane) return content
  // The conversation is portaled from the shell too: its Markdown needs the pane of that conversation,
  // just as the file/App panels below do. The DOM slot around it cannot pass React context through a portal.
  const layout = chatLayoutOf(chatId)
  const id = tabId ?? chatTabOf(layout)
  const owner = [...layout.groups, ...layout.windowPanes.values()].find(({ pane }) => id && pane.entries.has(id))
  return owner ? <PaneValueProvider pane={owner.pane} paneId={owner.paneId} isFocusedPane={layout.activePaneId === owner.paneId}>{content}</PaneValueProvider> : content
})


/**
 * Chat panels draw into the slots left by ShellTabSlots. An inline panel lives with the conversation;
 * a panel in its own window lives with that window, even when the conversation leaves the screen.
 */
export const ChatTabPortals = observer(function ChatTabPortals({ chatId, panel, info, windowPaneId }: {
  windowPaneId?: string
  chatId: string
  panel: (tab: ChatPanelTab) => ReactNode
  info?: () => ReactNode
}) {
  const slots = readShellSlots()
  const entries = useSyncExternalStore(
    (listener) => slots?.subscribeSlots(listener) ?? (() => undefined),
    () => slots?.getSlots() ?? EMPTY,
  )
  const infoTab = info ? infoTabOf(chatId) : null
  const infoSlot = infoTab ? entries.get(chatTabSlotKey(chatId, infoTab.tabId)) : undefined
  return (
    <>
      {panelTabsOf(chatId).map((tab) => {
        if (tab.inWindow !== (windowPaneId !== undefined)) return null
        const element = entries.get(chatTabSlotKey(chatId, tab.tabId))
        const layout = chatLayoutOf(chatId)
        const owner = windowPaneId === undefined
          ? layout.groups.find(({ pane }) => pane.entries.has(tab.tabId))
          : layout.windowPanes.get(windowPaneId)
        if (!owner?.pane.entries.has(tab.tabId)) return null
        // A portal inherits the shell's React context, not the pane around its DOM slot.
        return element ? portalToPaneSlot(<PaneValueProvider pane={owner.pane} paneId={owner.paneId} isFocusedPane={tab.focused && tab.shown}><ChatPaneContent chatId={chatId} tabId={tab.tabId} className="contents">{panel(tab)}</ChatPaneContent></PaneValueProvider>, element, tab.tabId) : null
      })}
      {info && infoTab && infoSlot ? portalToPaneSlot(<ChatPaneContent chatId={chatId} tabId={infoTab.tabId} className="contents">{info()}</ChatPaneContent>, infoSlot, infoTab.tabId) : null}
    </>
  )
})

/**
 * Where there is no strip (the phone, the assistant's window): the tab in front, a whole page over the chat — its way out
 * is its back. A tab and the 上一页 it goes back to are one page here (`key`: the first of them), so going back finds that
 * page as it was (G2: a phone frame is not kept anywhere else).
 */
export const ChatTabPage = observer(function ChatTabPage({ chatId, panel, info }: {
  chatId: string
  panel: (tab: ChatPanelTab) => ReactNode
  info: () => ReactNode
}) {
  useEffect(() => {
    const layout = chatLayoutOf(chatId)
    layout.setSinglePaneHost(true)
    return () => layout.setSinglePaneHost(false)
  }, [chatId])
  const focused = focusedChatTab(chatId)
  if (focused?.kind === 'info') return <>{info()}</>
  const tab = focused?.kind === 'panel' ? panelTabOf(chatId, focused.tabId) : null
  if (!tab) return null
  return <Fragment key={tab.tabId}>{panel(tab)}</Fragment>
})
