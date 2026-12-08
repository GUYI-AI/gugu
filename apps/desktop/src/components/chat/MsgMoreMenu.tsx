import { useState, type RefObject } from 'react'
import { MoreHorizontal } from '@/lib/icons'
import { useTranslation } from 'react-i18next'
import { messageMenuModel, type MessageMenuCapabilities } from '@gugu/core/shared/ui/messageMenuModel'
import { DropdownMenu, Menu, MenuFold, MenuItem, MenuSeparator } from '../ui/Menu'
import { DeferredEmojiQuickPicker } from './messageActionModules'
import { messageActionItems, type MessageActionItem, type MessageActionTarget } from './messageActionItems'
import { PhoneMessageMenu } from './PhoneMessageMenu'
import { menuLayout } from '../../session/shared/menu-table'
import { useReplica } from '@/lib/replica'
import { messageStarred, setMessageStar } from '@/lib/messages/messageStar'

type StarTarget = { message: { chat_id: string; seq: number; id: string }; onError: (error: Error) => void }

/**
 * The hover menu, bubble context menu and phone long-press menu share message actions and quick reactions.
 * 桌面:指针处(`x/y`)/ 工具条 ⋯ 的菜单(不给 x/y:画成 `DropdownMenu.Content`,放在 ⋯ 那颗 Trigger 的 Root 里)。
 * 手机长按(`lift`):同一份动作,换成「气泡浮起 + 旁边窄列表」那一层(PhoneMessageMenu)。
 */
export function MsgMoreMenu({ hasHoverBar, onReact, onClose, lift, isRetracted, content, hasSelection, onReply, onQuoteSelection, onCommentSelection, onCopy, onSelectText, onCopyLink, onOpenLink, onOpenLinkSystem, onForward, onDownload, onDelete, onSelect, onOpenTopic, onQuoteToComposer, onOpenFile, onEditMessage, onForkSession, star, x, y }: { x?: number; y?: number } & MessageActionTarget & MessageMenuCapabilities & {
  /** A chat message: the menu reads whether it is starred and offers 收藏 / 取消收藏. */
  star?: StarTarget
  onReact: (emoji: string) => void
  onClose: () => void
  /** 手机长按:被按的气泡、手指按下的高度;open=false 时播收起动画。 */
  lift?: { open: boolean; bubble: RefObject<HTMLElement | null>; touchY: number; mine: boolean }
}) {
  const { t } = useTranslation('messaging')
  const [expanded, setExpanded] = useState(false)
  const { showReactions } = messageMenuModel({ hasHoverBar })
  const starring = useReplica(messageStarred, star ? [star.message.chat_id, star.message.seq, star.message.id] : null)
  const items = messageActionItems({ isRetracted, content, hasSelection, onReply, onQuoteSelection, onCommentSelection, onCopy, onSelectText, onCopyLink, onOpenLink, onOpenLinkSystem, onForward, onDownload, onDelete, onSelect, onOpenTopic, onQuoteToComposer, onOpenFile, onEditMessage, onForkSession,
    ...(star ? { starred: starring.state === 'value' ? starring.value : null, onStar: (on: boolean) => { void setMessageStar(star.message, on).catch(star.onError) } } : {}) }, t)
  // The message table's layout, the same rule as every object menu (menu-table.ts @@@menu-order): the phone draws it flat.
  const { top, more } = menuLayout(items)
  if (lift) {
    return <PhoneMessageMenu open={lift.open} bubble={lift.bubble} touchY={lift.touchY} mine={lift.mine} items={[...top, ...more]}
      reactionsDisabled={isRetracted || !showReactions} onReact={onReact} onClose={onClose} />
  }
  const row = (item: MessageActionItem) => (
    <MenuItem key={item.key} icon={<item.icon size={15} />} disabled={item.disabled} danger={item.danger}
      data-testid={`message-action-${item.key}`}
      onClick={item.onSelect ? () => { item.onSelect?.(); onClose() } : undefined}>
      {item.label}
    </MenuItem>
  )
  const body = (
      <div className={showReactions ? 'w-[min(358px,calc(100vw-24px))]' : 'min-w-40'} data-testid="message-action-menu">
        {showReactions && <DeferredEmojiQuickPicker menu disabled={isRetracted} onPick={onReact} onClose={onClose} onExpand={() => setExpanded(true)} />}
        {!expanded && <>
          {showReactions && <MenuSeparator />}
          {top.map(row)}
          {more.length > 0 && <MenuFold icon={<MoreHorizontal size={15} />} label={t('message.actions.more')} data-testid="message-action-more">{more.map(row)}</MenuFold>}
        </>}
      </div>
  )
  return x !== undefined && y !== undefined
    ? <Menu x={x} y={y} minWidth={0} ariaLabel={t('message.actions.more')} onClose={onClose}>{body}</Menu>
    : <DropdownMenu.Content aria-label={t('message.actions.more')}>{body}</DropdownMenu.Content>
}
