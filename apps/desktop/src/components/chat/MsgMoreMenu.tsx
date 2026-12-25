import { useRef, useState, type RefObject } from 'react'
import { DesktopFileMenu } from './DesktopFileMenu'
import { MoreHorizontal } from '@/lib/icons'
import { useTranslation } from 'react-i18next'
import { messageMenuModel, type MessageMenuCapabilities } from '@gugu/core/shared/ui/messageMenuModel'
import { DropdownMenu, Menu, MenuFold, MenuItem, MenuSeparator } from '../ui/Menu'
import { ReactionCatalog, ReactionStrip } from './EmojiQuickPicker'
import { messageActionItems, type MessageActionItem, type MessageActionTarget } from './messageActionItems'
import { PhoneMessageMenu } from './PhoneMessageMenu'
import { useMessageStarActions } from './useMessageStarActions'
import type { StarMessage } from '@/lib/messages/messageStar'
import { menuLayout } from '../../session/shared/menu-table'
import { useAuth } from '@/store/auth'
import { messageStickerAction, type MessageStickerSource } from './sticker-library/messageStickerAction'
/**
 * The hover menu, bubble context menu and phone long-press menu share message actions and quick reactions.
 * 桌面:指针处(`x/y`)/ 工具条 ⋯ 的菜单(不给 x/y:画成 `DropdownMenu.Content`,放在 ⋯ 那颗 Trigger 的 Root 里)。
 * 手机长按(`lift`):同一份动作,换成「气泡浮起 + 下面一格格图标」那一层(PhoneMessageMenu)。
 */
export function MsgMoreMenu({ hasHoverBar, onReact, onClose, lift, stickerSource, star, x, y, ...actions }: { x?: number; y?: number } & Omit<MessageActionTarget, 'onSaveSticker'> & MessageMenuCapabilities & {
  star?: StarMessage
  stickerSource?: MessageStickerSource
  onReact: (emoji: string) => void
  onClose: () => void
  /** 手机长按:被按的气泡、手指按下的高度;open=false 时播收起动画。 */
  lift?: { open: boolean; bubble: RefObject<HTMLElement | null>; touchY: number; mine: boolean }
}) {
  const { t } = useTranslation('messaging')
  const { user } = useAuth()
  const onSaveSticker = messageStickerAction(user?.id, stickerSource)
  const [expanded, setExpanded] = useState(false)
  // The catalog is at least as tall as the rows it replaces: opened upward, a shorter menu would drop the strip from under the pointer.
  const rowsRef = useRef<HTMLDivElement>(null)
  const [rowsHeight, setRowsHeight] = useState(0)
  const { showReactions } = messageMenuModel({ hasHoverBar })
  const { starred, onStar } = useMessageStarActions(star)
  const items = messageActionItems({ ...actions, onSaveSticker, starred, onStar }, t)
  const { isRetracted } = actions
  // The message table's layout, the same rule as every object menu (menu-table.ts @@@menu-order): the phone draws it as cells.
  const { top, more } = menuLayout(items)
  if (lift) {
    return <PhoneMessageMenu open={lift.open} bubble={lift.bubble} touchY={lift.touchY} mine={lift.mine} top={top} more={more}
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
      <div className="min-w-40" data-testid="message-action-menu">
        {showReactions && !isRetracted && <>
          <div className="gg-reaction-menu"><ReactionStrip menu onPick={onReact} onClose={onClose} expanded={expanded} onExpandedChange={(open) => { if (open) setRowsHeight(rowsRef.current?.offsetHeight ?? 0); setExpanded(open) }} /></div>
          <MenuSeparator />
        </>}
        {/* ＋ swaps the rows under the strip for the catalog, and back. */}
        {expanded ? <div className="gg-reaction-menu box-border" style={{ minHeight: rowsHeight }}><ReactionCatalog menu onPick={onReact} onClose={onClose} /></div> : <div ref={rowsRef}>
          <DesktopFileMenu source={isRetracted ? undefined : actions.fileSource} close={onClose} items={top}>{items => <>
            {items.map(row)}
            {more.length > 0 && <MenuFold icon={<MoreHorizontal size={15} />} label={t('message.actions.more')} data-testid="message-action-more">{more.map(row)}</MenuFold>}
          </>}</DesktopFileMenu>
        </div>}
      </div>
  )
  return x !== undefined && y !== undefined
    ? <Menu x={x} y={y} ariaLabel={t('message.actions.more')} onClose={onClose}>{body}</Menu>
    : <DropdownMenu.Content aria-label={t('message.actions.more')}>{body}</DropdownMenu.Content>
}
