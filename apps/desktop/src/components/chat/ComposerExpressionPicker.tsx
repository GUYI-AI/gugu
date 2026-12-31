import { useId, useRef, useState, type ComponentProps, type KeyboardEvent } from 'react'
import { Tabs } from '@base-ui/react/tabs'
import { useTranslation } from 'react-i18next'
import { edition } from '@gugu/edition/renderer'
import { readExpressionPreferences, RECENT_LIMIT, writeExpressionPreferences } from '@/lib/stickers/expressionPreferences'
import { PopoverContent, PopoverTitle } from '../ui/Popover'
import { Heart, PhoneChatHeart, PhoneChatSmile, Smile, Sticker } from '@/lib/icons'
import { Hint } from '../ui/Tooltip'
import { Button } from '../ui/Button'
import { SearchField } from '../ui/SearchField'
import { OwnStickerShelf } from './sticker-library/OwnStickerShelf'
import { PigeonStickerShelf } from './sticker-library/PigeonStickerShelf'
import { CustomStickerShelf } from './CustomStickerShelf'
import { usePhoneEmojiRows } from './use-phone-emoji-rows'
import { cn } from '@/lib/cn'
import { FluentEmoji } from './FluentEmoji'
import { composerFluentEmoji } from '@/lib/stickers/composerFluentEmojiCatalog'
import './sticker-library/stickerPicker.css'

type Tab = 'stickers' | 'emoji' | 'pigeon' | 'own'
const noStickers: NonNullable<NonNullable<typeof edition.chat>['useStickers']> = () => null
const useOwnStickers = edition.chat?.useStickers ?? noStickers
type PackReader = (signal: AbortSignal) => Promise<File>
/**
 * Every composer opens this one picker. A tab shows only when the composer says where a picked sticker goes:
 * favorites with `shelfUserId` and `onSticker`, the pigeon pack with `onPackSticker`. A conversation sends it at once;
 * an agent's composer puts it into the draft as an attachment. A composer that takes no files has the emoji tab only.
 */
type Props = {
  accountId?: string | null; shelfUserId?: string | null; onClose: () => void
  /** On the phone the picker fills the composer's tray, in the keyboard's measured place; elsewhere it is a popover. */
  mobile: boolean
  /** The composer box. The popover opens above it, so what a pick adds to the draft stays in sight. */
  anchor?: ComponentProps<typeof PopoverContent>['anchor']
  onEmoji: (emoji: string) => void; onSticker?: (id: string, signal: AbortSignal) => Promise<boolean>
  onPackSticker?: (read: PackReader, signal: AbortSignal) => Promise<boolean>
}
function expressionIcons(mobile: boolean) {
  return mobile ? { EmojiIcon: PhoneChatSmile, FavoritesIcon: PhoneChatHeart } : { EmojiIcon: Smile, FavoritesIcon: Heart }
}

export default function ComposerExpressionPicker({ accountId, shelfUserId, mobile, anchor, onClose, onEmoji, onSticker, onPackSticker }: Props) {
  const { t, i18n } = useTranslation('messaging')
  const tr = (k: string) => t('composerExpressions.' + k)
  const { EmojiIcon, FavoritesIcon } = expressionIcons(mobile), iconSize = mobile ? 20 : 18
  const favorites = shelfUserId && onSticker ? { userId: shelfUserId, send: onSticker } : null
  const pack = onPackSticker ? { send: onPackSticker } : null
  const [tab, setTab] = useState<Tab>('emoji')
  const ownStickers = useOwnStickers(tab === 'own'), own = onPackSticker && ownStickers ? { ...ownStickers, send: onPackSticker } : null
  const [query, setQuery] = useState('')
  const [active, setActive] = useState(0)
  const [prefs] = useState(() => readExpressionPreferences(accountId))
  const recentPicks = useRef(prefs.recent)
  const id = useId(), emojiGrid = useRef<HTMLDivElement>(null), picked = useRef(false)
  const defaultTab = useRef<HTMLButtonElement>(null)
  const all = composerFluentEmoji
  const recent = prefs.recent.flatMap(key => {
    const item = all.find(e => 'emoji:' + e.emoji === key)
    return item ? [item] : []
  })
  usePhoneEmojiRows(emojiGrid, mobile && tab === 'emoji', recent.length, all.length)
  const total = recent.length + all.length
  const finish = () => { picked.current = true; onClose() }
  const move = (event: KeyboardEvent) => {
    const delta: Record<string, number> = { ArrowRight: 1, ArrowLeft: -1, ArrowDown: 9, ArrowUp: -9, End: total, Home: -total }
    if (delta[event.key] === undefined || event.altKey || event.ctrlKey || event.metaKey) return
    event.preventDefault()
    emojiGrid.current?.querySelectorAll('button')[Math.max(0, Math.min(active + delta[event.key]!, total - 1))]?.focus()
  }
  const section = (group: 'recent' | 'all', items: typeof all, start: number) => <section aria-labelledby={id + group}>
    <h3 id={id + group} className="px-2 pb-1 pt-2 text-[length:var(--font-caption)] font-medium text-[var(--muted-fg)]">{tr(group)}</h3>
    <div className="grid grid-cols-9">
      {items.map((item, n) => {
        const name = i18n.language.startsWith('zh') ? item.zh : item.en
        const nInPicker = start + n
        return <ComposerEmojiCell key={item.emoji} glyph={item.emoji} name={name} label={t('composerExpressions.add', { name })}
          tabIndex={active === nInPicker ? 0 : -1} onFocus={() => setActive(nInPicker)} onClick={() => {
            // Record each pick, but don't move targets under a pointer or keyboard focus until the next open.
            const key = 'emoji:' + item.emoji
            recentPicks.current = [key, ...recentPicks.current.filter(r => r !== key)].slice(0, RECENT_LIMIT)
            writeExpressionPreferences(accountId, { recent: recentPicks.current })
            onEmoji(item.emoji)
          }} />
      })}
    </div>
  </section>
  const emoji = <div ref={emojiGrid} data-composer-emoji-grid="" role="toolbar" aria-label={tr('emoji')} onKeyDown={move}
    className={mobile ? undefined : 'gg-expression-scroll'}>
    {recent.length > 0 && section('recent', recent, 0)}
    {section('all', all, recent.length)}
  </div>
  const panel = mobile ? 'px-3 pb-2' : 'gg-expression-panel'
  // The organization may take its stickers away while they are looked at.
  const body = <Tabs.Root data-phone-flow-expression-tabs={mobile || undefined} value={tab === 'own' && !own ? 'emoji' : tab} onValueChange={next => {
    if (next === tab || !(next === 'emoji' || (next === 'stickers' && favorites) || (next === 'pigeon' && pack) || (next === 'own' && own))) return
    setTab(next); setQuery(''); setActive(0)
  }}>
    <Tabs.Panel value="emoji" className={panel}>
      {emoji}
    </Tabs.Panel>
    {favorites && <Tabs.Panel value="stickers" className={cn('gg-sticker-favorites-panel', panel)}>
      <div className="gg-sticker-search">
        <SearchField maxLength={80} aria-label={tr('findStickers')} placeholder={tr('findStickers')} value={query}
          onChange={event => setQuery(event.currentTarget.value)} />
      </div>
      <CustomStickerShelf userId={favorites.userId} query={query} pasteActive={tab === 'stickers'} onPickSticker={favorites.send} onSent={finish} />
    </Tabs.Panel>}
    {pack && <Tabs.Panel value="pigeon" className={panel}>
      <PigeonStickerShelf label={tr('pigeonPack')} onPick={pack.send} onSent={finish} />
    </Tabs.Panel>}
    {own && <Tabs.Panel value="own" className={panel}>
      <OwnStickerShelf label={own.label} items={own.items} read={own.read} onPick={own.send} onSent={finish} />
    </Tabs.Panel>}
    <Tabs.List activateOnFocus={false} aria-label={tr('title')} data-expression-footer
      className="flex items-center gap-1 border-t border-[var(--border)] px-2 py-2">
      <Hint side="top" label={tr('emoji')}>
        <Tabs.Tab ref={defaultTab} value="emoji" aria-label={tr('emoji')} render={<Button variant="ghost" size="icon"
          className="gg-composer-expression-tab"><EmojiIcon size={iconSize} aria-hidden="true" /></Button>} />
      </Hint>
      {favorites && <Hint side="top" label={tr('favorites')}>
        <Tabs.Tab value="stickers" aria-label={tr('favorites')} render={<Button variant="ghost" size="icon"
          className="gg-composer-expression-tab"><FavoritesIcon size={iconSize} aria-hidden="true" /></Button>} />
      </Hint>}
      {pack && <Hint side="top" label={tr('pigeonPack')}>
        <Tabs.Tab value="pigeon" aria-label={tr('pigeonPack')} render={<Button variant="ghost" size="icon"
          className="gg-composer-expression-tab"><Sticker size={iconSize} aria-hidden="true" /></Button>} />
      </Hint>}
      {own && <Hint side="top" label={own.label}>
        <Tabs.Tab value="own" aria-label={own.label} render={<Button variant="ghost" size="icon"
          className="gg-composer-expression-tab">{own.icon}</Button>} />
      </Hint>}
    </Tabs.List>
  </Tabs.Root>
  if (!mobile) return <PopoverContent anchor={anchor} side="top" sideOffset={8} align="start" role="dialog" onPaste={event => event.stopPropagation()}
    initialFocus={interaction => interaction === 'keyboard' ? defaultTab.current : false}
    finalFocus={() => !picked.current} aria-label={tr('title')} className="w-[min(24rem,calc(100vw-1rem))] p-0">
    <PopoverTitle className="sr-only">{tr('title')}</PopoverTitle>{body}
  </PopoverContent>
  return <section aria-label={tr('title')} data-testid="chat-composer-expression-panel">{body}</section>
}


function ComposerEmojiCell({ glyph, name, label, tabIndex, onFocus, onClick }: {
  glyph: string; name: string; label: string; tabIndex: number; onFocus: () => void; onClick: () => void
}) {
  const [hovered, setHovered] = useState(false), [keyboardFocus, setKeyboardFocus] = useState(false)
  return <Button variant="ghost" type="button" title={name} aria-label={label} tabIndex={tabIndex}
    className="gg-composer-emoji-cell min-h-0 min-w-0 px-0 text-[length:var(--font-heading)] max-[719px]:min-h-0"
    onPointerEnter={event => { if (event.pointerType === 'mouse') setHovered(true) }}
    onPointerLeave={() => setHovered(false)} onBlur={() => setKeyboardFocus(false)}
    onFocus={event => { setKeyboardFocus(event.currentTarget.matches(':focus-visible')); onFocus() }} onClick={onClick}>
    <span aria-hidden className="gg-composer-emoji-glyph"><FluentEmoji unicode={glyph} preview={hovered || keyboardFocus} /></span>
  </Button>
}
