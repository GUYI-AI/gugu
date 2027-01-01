import { IdentityDetail } from '@/components/IdentityDetail'
import { Button as ButtonPrimitive } from '@base-ui/react/button'
import { useEffect, useRef, useState } from 'react'
import { createPortal } from 'react-dom'
import type { ChatItem } from '@gugu/core/shared/types/chat'
import { isRoomChat } from '@gugu/core/shared/ui/chatModels'
import { Avatar, TopicMark } from '../Avatar'
import { TAB_ICON_PX } from '@/lib/session/tabIcon'
import { Popover } from '../ui/Popover'
import { ChatConversationCard } from './ChatConversationCard'
import { useGroupDetailsEntryHint } from '@/lib/messages/groupDetailsEntryHint'
import { toggleRoomDetails } from '@renderer/features/chats/chat-tabs/chat-layouts'
import './group-details-entry-hint.css'

/**
 * gugu-dev#181 聊天画在会话页一块里(对话块,见 ChatSlotHost)时的头:对话的头像和名字画进第一枚页签
 * (`title`)。格子还没挂上 = 不画。
 * 群和话题的居中标题直接开关详情。单聊名片和完整页签的右键入口照旧。
 */
const tabbed = (trigger: Element | null) => !trigger?.closest('[data-chat-workspace-title]') && !!trigger?.closest('[data-chat-workspace-conversation-tab]')

export function ChatBlockHead({ host, chat, name, avatar, isAgent }: {
  host: { icon: HTMLElement | null; title: HTMLElement | null }
  chat: ChatItem
  name: string
  avatar: string | null
  isAgent: boolean
}) {
  const room = isRoomChat(chat.kind)
  const showDetailsHint = useGroupDetailsEntryHint() && chat.kind === 'group'
  const [open, setOpen] = useState(false)
  const trigger = useRef<HTMLButtonElement>(null)
  // Focus goes back to the name only when the card is closed with Escape. Its rows close it on their way somewhere else
  // (search's input takes focus in the same render): handing focus back to the name there stole it from the search prompt.
  const escaped = useRef(false)
  // The card on the conversation's tab: a right click anywhere on the tab (its icon, its name, the blank after it), ❌ only on
  // the name — the tab is where the hand goes. The tab moves with the head's host (full view ⇄ split), so this follows it.
  useEffect(() => {
    const tab = tabbed(trigger.current) ? trigger.current?.closest<HTMLElement>('[data-chat-workspace-conversation-tab]') : null
    if (!tab) return
    const card = (event: MouseEvent) => { event.preventDefault(); setOpen(true) }
    tab.addEventListener('contextmenu', card)
    return () => tab.removeEventListener('contextmenu', card)
  }, [host.title])
  const label = <>
    <span className="min-w-0 truncate">{name}</span>
    {!room && <IdentityDetail id={chat.peer_user_id} placement="heading" />}
    {showDetailsHint && <span aria-hidden="true" data-testid="group-details-entry-dot" className="group-details-entry-dot" />}
  </>
  return host.title ? createPortal(
    <>{room && host.title.closest('[data-chat-workspace-title]') ?
      <ButtonPrimitive type="button" className="relative flex h-full min-w-0 cursor-pointer items-center" data-chat-block-title=""
        data-testid="conversation-capsule" onClick={() => toggleRoomDetails(chat.id)}>{label}</ButtonPrimitive> :
    <Popover.Root open={open} modal={false} onOpenChange={(next, details) => {
      // On the conversation's tab a press is the tab's (back to the conversation) and the card is its right click: one
      // gesture, one meaning (owner 12-02). ❌ the first press switching and a second opening the card.
      if (next && details.reason === 'trigger-press' && tabbed(trigger.current)) return
      escaped.current = details.reason === 'escape-key'; setOpen(next)
    }}>
      <Popover.Trigger ref={trigger} nativeButton={false} data-testid="conversation-capsule"
        render={<span className="relative flex h-full min-w-0 items-center" data-chat-block-title="" />}>
        {label}
      </Popover.Trigger>
      {/* Under the capsule, centred; under the conversation's tab (one shared strip), from the tab's left edge like any tab's
          menu, ❌ centred on its name (it spilled left over the column, owner 12-02). */}
      <Popover.Portal><Popover.Positioner side="bottom" align={tabbed(trigger.current) ? 'start' : 'center'} sideOffset={3} collisionPadding={8}
        anchor={() => trigger.current?.closest<HTMLElement>('[data-chat-workspace-title], [data-chat-workspace-conversation-tab]') ?? trigger.current}>
        <Popover.Popup aria-label={name} finalFocus={() => escaped.current}>
          <ChatConversationCard chat={chat} name={name} avatar={avatar} isAgent={isAgent} onClose={() => setOpen(false)} />
        </Popover.Popup>
      </Popover.Positioner></Popover.Portal>
    </Popover.Root>}
    {/* The face goes in a slot of its own: where the conversation is a tab, the tab draws it as its icon (TabChip preSlot),
        so its size and gap are the tab's like any other tab's, ❌ a size of this head's. */}
    {/* A topic names its source itself: one not joined has no summary for its chat id to be looked up in. */}
    {host.icon ? createPortal(<span className="flex" data-chat-block-avatar="">{chat.kind === 'topic'
      ? <TopicMark sourceId={chat.source_chat_id} size={TAB_ICON_PX} />
      : <Avatar
        name={name}
        avatarUrl={avatar}
        seed={room ? chat.id : chat.peer_user_id ?? undefined}
        isAgent={isAgent}
        variant={room ? 'group' : 'default'}
        size={TAB_ICON_PX}
      />}</span>, host.icon) : null}</>,
    host.title,
  ) : null
}
