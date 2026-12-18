import { useState, type KeyboardEvent, type ReactNode } from 'react'
import { Menu as MenuPrimitive } from '@base-ui/react/menu'
import { useTranslation } from 'react-i18next'
import { QUICK_REACTIONS, REACTIONS, reactionLabel } from '@gugu/core/shared/ui/reactionCatalog'
import { Plus } from '@/lib/icons'
import { Popover } from '../ui/Popover'
import { Button } from '../ui/Button'
import { menuSurfaceClassName } from '../ui/Menu'
import { FluentEmoji } from './FluentEmoji'

const FREQUENCY_KEY = 'gugu.reaction-frequency'

/** 常用回应次数。这一格可能被外部工具或旧版本写坏:解析失败、或解出来不是对象,都按「还没攒过」读 —— ❌ 别让回应面板整页崩。 */
function readFrequency(): Record<string, number> {
  try {
    const value: unknown = JSON.parse(localStorage.getItem(FREQUENCY_KEY) ?? '{}')
    return value && typeof value === 'object' && !Array.isArray(value) ? (value as Record<string, number>) : {}
  } catch {
    return {}
  }
}

/**
 * 桌面回应浮层与手机长按面板共用:一行常用 + 目录里的精选回应,在原面板内切换。
 * `popover`:画成浮层,放在一个带 `Popover.Trigger`(工具条的 🙂)的 `Popover.Root` 里 —— 开关归那颗 Trigger。
 */
export function EmojiQuickPicker({ popover = false, onPick, onClose, onExpand, children, disabled = false, menu = false, nativeQuickEmoji = false }: {
  popover?: boolean
  onPick: (emoji: string) => void
  onClose: () => void
  onExpand?: () => void
  children?: ReactNode
  disabled?: boolean
  menu?: boolean
  nativeQuickEmoji?: boolean
}) {
  const { t, i18n } = useTranslation('messaging')
  const [expanded, setExpanded] = useState(false)
  const frequency = readFrequency()
  const emojis = [...new Set([...REACTIONS.filter(({ emoji }) => frequency[emoji] > 0).sort((a, b) => frequency[b.emoji] - frequency[a.emoji]).map(({ emoji }) => emoji), ...QUICK_REACTIONS.map(({ emoji }) => emoji)])].slice(0, 6)
  const pick = (emoji: string) => {
    localStorage.setItem(FREQUENCY_KEY, JSON.stringify({ ...frequency, [emoji]: (frequency[emoji] ?? 0) + 1 }))
    localStorage.removeItem('emoji-mart.frequently')
    localStorage.removeItem('emoji-mart.last')
    onPick(emoji); onClose()
  }
  const handleToolbarKeyDown = (event: KeyboardEvent<HTMLDivElement>) => {
    if (!['ArrowLeft', 'ArrowRight', 'Home', 'End'].includes(event.key)) return
    const buttons = Array.from(event.currentTarget.querySelectorAll<HTMLButtonElement>('button'))
    const current = Math.max(0, buttons.indexOf(event.currentTarget.ownerDocument.activeElement as HTMLButtonElement))
    const next = event.key === 'Home' ? 0 : event.key === 'End' ? buttons.length - 1 : (current + (event.key === 'ArrowRight' ? 1 : -1) + buttons.length) % buttons.length
    event.preventDefault()
    event.stopPropagation()
    buttons[next]?.focus()
  }
  const body = disabled ? children : expanded ? (
    <>
      <section aria-label={t('emoji.workStatus')} className="pb-2">
        <div className="pb-1 text-[length:var(--font-caption)] text-[var(--text-secondary)]">{t('emoji.workStatus')}</div>
        <div className="grid grid-cols-3">
          {REACTIONS.filter(({ kind }) => kind === 'status').map(({ emoji }) => <Button key={emoji} variant="ghost" className="px-1" onClick={() => pick(emoji)}><span className="text-[length:var(--font-size-xl)]"><FluentEmoji unicode={emoji} /></span>{reactionLabel(emoji, i18n.language)}</Button>)}
        </div>
      </section>
      <section aria-label={t('emoji.reactions')}>
        <div className="pb-1 text-[length:var(--font-caption)] text-[var(--text-secondary)]">{t('emoji.reactions')}</div>
        <div className="grid grid-cols-6 justify-items-center">
          {REACTIONS.filter(({ kind }) => kind === 'mood').map(({ emoji }) => <QuickReactionButton key={emoji} menu={menu} title={reactionLabel(emoji, i18n.language) ?? emoji} label={t('emoji.reactWith', { emoji: `${emoji} ${reactionLabel(emoji, i18n.language) ?? ''}`.trim() })} onClick={() => pick(emoji)}><FluentEmoji unicode={emoji} /></QuickReactionButton>)}
        </div>
      </section>
    </>
  ) : (
    <>
      <div role={menu ? 'group' : 'toolbar'} aria-label={t('emoji.quickReactions')} onKeyDown={handleToolbarKeyDown} className="grid grid-cols-7 justify-items-center pb-2">
        {emojis.map((emoji) => <QuickReactionButton key={emoji} menu={menu} title={reactionLabel(emoji, i18n.language) ?? emoji} label={t('emoji.reactWith', { emoji: `${emoji} ${reactionLabel(emoji, i18n.language) ?? ''}`.trim() })} onClick={() => pick(emoji)}>{nativeQuickEmoji
          ? <span aria-hidden="true" className="gg-phone-menu-native-emoji">{emoji}</span>
          : <FluentEmoji unicode={emoji} />}</QuickReactionButton>)}
        <QuickReactionButton menu={menu} label={t('emoji.moreReactions')} onClick={() => { setExpanded(true); onExpand?.() }}><Plus size={20} /></QuickReactionButton>
      </div>
      {children}
    </>
  )
  return popover ? (
    <Popover.Portal>
      <Popover.Positioner positionMethod="fixed" side="bottom" align="start" sideOffset={6} collisionPadding={8} collisionAvoidance={{ side: 'flip', align: 'shift', fallbackAxisSide: 'none' }}>
        <Popover.Popup className={`${menuSurfaceClassName} w-[min(366px,calc(100vw-16px))] p-2`}>{body}</Popover.Popup>
      </Popover.Positioner>
    </Popover.Portal>
  ) : body
}

function QuickReactionButton({ menu, label, title, onClick, children }: {
  menu: boolean; label: string; title?: string; onClick: () => void; children: ReactNode
}) {
  // A cell shows keyboard focus as a menu row does, with the highlight: ❌ the global focus ring around one emoji.
  const props = { 'aria-label': label, title, onClick, className: 'text-[length:var(--font-size-xl)] outline-none data-[highlighted]:bg-[var(--menu-item-hover)] focus-visible:bg-[var(--menu-item-hover)]' }
  return menu
    ? <MenuPrimitive.Item {...props} nativeButton closeOnClick={false} render={<Button variant="ghost" size="icon">{children}</Button>}>{children}</MenuPrimitive.Item>
    : <Button {...props} variant="ghost" size="icon">{children}</Button>
}
