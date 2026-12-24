import { useState, type KeyboardEvent, type ReactNode } from 'react'
import { Menu as MenuPrimitive } from '@base-ui/react/menu'
import { useTranslation } from 'react-i18next'
import { QUICK_REACTIONS, REACTIONS, reactionLabel } from '@gugu/core/shared/ui/reactionCatalog'
import { Plus } from '@/lib/icons'
import { Popover } from '../ui/Popover'
import { Button } from '../ui/Button'
import { menuSurfaceClassName } from '../ui/Menu'
import { FluentEmoji } from './FluentEmoji'
import { cn } from '@/lib/cn'
import './reactionPicker.css'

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

type PickProps = { onPick: (emoji: string) => void; onClose: () => void; /** Cells of an open menu, reached by its arrow keys. */ menu?: boolean }

function usePick({ onPick, onClose }: PickProps) {
  return (emoji: string) => {
    const frequency = readFrequency()
    localStorage.setItem(FREQUENCY_KEY, JSON.stringify({ ...frequency, [emoji]: (frequency[emoji] ?? 0) + 1 }))
    localStorage.removeItem('emoji-mart.frequently')
    localStorage.removeItem('emoji-mart.last')
    onPick(emoji); onClose()
  }
}

/**
 * @@@reaction-strip — 一行常用 + ＋。这一行打开后不再动:＋ 只切换旁边那块(`ReactionCatalog`)显不显示,再点一次收回,
 * ❌ 用目录替换掉这一行 —— 刚看准的那几个会从手指底下消失,菜单也没有回去的路。
 */
export function ReactionStrip({ menu = false, expanded, onExpandedChange, ...pickProps }: PickProps & {
  expanded: boolean
  onExpandedChange: (expanded: boolean) => void
}) {
  const { t, i18n } = useTranslation('messaging')
  const pick = usePick(pickProps)
  const frequency = readFrequency()
  const emojis = [...new Set([...REACTIONS.filter(({ emoji }) => frequency[emoji] > 0).sort((a, b) => frequency[b.emoji] - frequency[a.emoji]).map(({ emoji }) => emoji), ...QUICK_REACTIONS.map(({ emoji }) => emoji)])].slice(0, 6)
  const handleToolbarKeyDown = (event: KeyboardEvent<HTMLDivElement>) => {
    if (!['ArrowLeft', 'ArrowRight', 'Home', 'End'].includes(event.key)) return
    const buttons = Array.from(event.currentTarget.querySelectorAll<HTMLButtonElement>('button'))
    const current = Math.max(0, buttons.indexOf(event.currentTarget.ownerDocument.activeElement as HTMLButtonElement))
    const next = event.key === 'Home' ? 0 : event.key === 'End' ? buttons.length - 1 : (current + (event.key === 'ArrowRight' ? 1 : -1) + buttons.length) % buttons.length
    event.preventDefault()
    event.stopPropagation()
    buttons[next]?.focus()
  }
  return (
    <div role={menu ? 'group' : 'toolbar'} aria-label={t('emoji.quickReactions')} onKeyDown={handleToolbarKeyDown} className="flex justify-between">
      {emojis.map((emoji) => <ReactionCell key={emoji} menu={menu} emoji={emoji} name={reactionLabel(emoji, i18n.language)} onClick={() => pick(emoji)} />)}
      <QuickReactionButton menu={menu} label={t('emoji.moreReactions')} expanded={expanded} onClick={() => onExpandedChange(!expanded)}><Plus size={20} /></QuickReactionButton>
    </div>
  )
}

/** The whole catalog under (or over) the strip: both its rows start and end where the strip does. */
export function ReactionCatalog({ menu = false, ...pickProps }: PickProps) {
  const { t, i18n } = useTranslation('messaging')
  const pick = usePick(pickProps)
  // Two characters fit under every glyph; English words need three and three in the narrow menu.
  const wordy = !i18n.language.toLowerCase().startsWith('zh')
  const heading = 'gg-reaction-heading pb-1 text-[length:var(--font-caption)] leading-[var(--lh-caption)] text-[var(--text-secondary)]'
  return (
    <div className="@container flex flex-col gap-2">
      <section aria-label={t('emoji.workStatus')}>
        <div className={heading}>{t('emoji.workStatus')}</div>
        <div className={cn('flex justify-between', wordy && '@max-[279px]:grid @max-[279px]:grid-cols-3')}>
          {REACTIONS.filter(({ kind }) => kind === 'status').map(({ emoji }) => <ReactionCell key={emoji} menu={menu} emoji={emoji} name={reactionLabel(emoji, i18n.language)} labelled onClick={() => pick(emoji)} />)}
        </div>
      </section>
      <section aria-label={t('emoji.reactions')}>
        <div className={heading}>{t('emoji.reactions')}</div>
        <div className="grid grid-cols-[repeat(8,auto)] justify-between @max-[279px]:grid-cols-[repeat(6,auto)]">
          {REACTIONS.filter(({ kind }) => kind === 'mood').map(({ emoji }) => <ReactionCell key={emoji} menu={menu} emoji={emoji} name={reactionLabel(emoji, i18n.language)} onClick={() => pick(emoji)} />)}
        </div>
      </section>
    </div>
  )
}

/** Room the opened catalog needs. The popover picks its side with it from the start, so ＋ never sends the strip to the other side. */
const CATALOG_ROOM = 232

/** 桌面工具条 🙂 的浮层:放在带 `Popover.Trigger` 的 `Popover.Root` 里,开关归那颗 Trigger。目录朝离开按钮的那一边长。 */
export function EmojiQuickPicker(props: PickProps) {
  const [expanded, setExpanded] = useState(false)
  return (
    <Popover.Portal>
      <Popover.Positioner positionMethod="fixed" side="bottom" align="start" sideOffset={6} collisionPadding={{ top: 8, left: 8, right: 8, bottom: expanded ? 8 : 8 + CATALOG_ROOM }} collisionAvoidance={{ side: 'flip', align: 'shift', fallbackAxisSide: 'none' }}>
        <Popover.Popup className={`${menuSurfaceClassName} gg-reaction-popover flex w-[min(304px,calc(100vw-16px))] flex-col gap-2 p-2 data-[side=top]:flex-col-reverse`}>
          <ReactionStrip {...props} expanded={expanded} onExpandedChange={setExpanded} />
          {expanded && <ReactionCatalog {...props} />}
        </Popover.Popup>
      </Popover.Positioner>
    </Popover.Portal>
  )
}

function ReactionCell({ menu, emoji, name, labelled = false, onClick }: { menu: boolean; emoji: string; name: string | null; labelled?: boolean; onClick: () => void }) {
  const { t } = useTranslation('messaging')
  return (
    <QuickReactionButton menu={menu} title={name ?? emoji} label={t('emoji.reactWith', { emoji: `${emoji} ${name ?? ''}`.trim() })} labelled={labelled} onClick={onClick}>
      <FluentEmoji unicode={emoji} />
      {labelled && <span className="text-[length:var(--font-caption)] leading-[var(--lh-caption)] font-normal">{name}</span>}
    </QuickReactionButton>
  )
}

function QuickReactionButton({ menu, label, title, expanded, labelled = false, onClick, children }: {
  menu: boolean; label: string; title?: string; expanded?: boolean; labelled?: boolean; onClick: () => void; children: ReactNode
}) {
  // A cell shows keyboard focus as a menu row does, with the highlight: ❌ the global focus ring around one emoji.
  const props = { 'aria-label': label, 'aria-expanded': expanded, title, onClick, className: cn('gg-reaction-cell text-[length:var(--font-size-xl)] outline-none data-[highlighted]:bg-[var(--menu-item-hover)] focus-visible:bg-[var(--menu-item-hover)] aria-expanded:bg-[var(--selected)]', labelled && 'gg-reaction-cell-labelled') }
  return menu
    ? <MenuPrimitive.Item {...props} nativeButton closeOnClick={false} render={<Button variant="ghost" size="icon">{children}</Button>}>{children}</MenuPrimitive.Item>
    : <Button {...props} variant="ghost" size="icon">{children}</Button>
}
