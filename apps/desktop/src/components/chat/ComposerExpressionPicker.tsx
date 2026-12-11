import { useId, useRef, useState, type KeyboardEvent } from 'react'
import { Tabs } from '@base-ui/react/tabs'
import { useTranslation } from 'react-i18next'
import { readExpressionPreferences, RECENT_LIMIT, writeExpressionPreferences } from '@/lib/stickers/expressionPreferences'
import { Dialog } from '../ui/Dialog'
import { PopoverContent, PopoverTitle } from '../ui/Popover'
import { Heart, PhoneChatHeart, PhoneChatSmile, Smile } from '@/lib/icons'
import { Hint } from '../ui/Tooltip'
import { Sheet } from '../ui/Sheet'
import { Button } from '../ui/Button'
import { SearchField } from '../ui/SearchField'
import { PigeonStickerShelf } from './sticker-library/PigeonStickerShelf'
import { pigeonPackItems } from './sticker-library/pigeonPack'
import { CustomStickerShelf } from './CustomStickerShelf'
import { usePhoneEmojiRows } from './use-phone-emoji-rows'
import { FluentEmoji } from './FluentEmoji'
import { findComposerFluentEmoji } from '@/lib/stickers/composerFluentEmojiCatalog'
import './sticker-library/stickerPicker.css'

type Tab = 'stickers' | 'emoji' | 'pigeon'
type PackReader = (signal: AbortSignal) => Promise<File>
type Props = {
  accountId?: string | null; shelfUserId?: string | null; canStage: boolean; mobile: boolean; onClose: () => void
  inFlow?: boolean; measuredSlot?: boolean
  onEmoji: (emoji: string) => void; onSticker: (id: string, signal: AbortSignal) => Promise<boolean>
  onPackSticker?: (read: PackReader, signal: AbortSignal) => Promise<boolean>
}
function pigeonTab(canStage: boolean, send: Props['onPackSticker']) {
  const cover = pigeonPackItems[0]?.thumbnail
  return canStage && send && cover ? { send, cover } : null
}

function expressionIcons(measuredSlot?: boolean) {
  return measuredSlot ? { EmojiIcon: PhoneChatSmile, FavoritesIcon: PhoneChatHeart } : { EmojiIcon: Smile, FavoritesIcon: Heart }
}

export default function ComposerExpressionPicker({ accountId, shelfUserId, canStage, mobile, onClose, onEmoji, onSticker, onPackSticker, inFlow, measuredSlot }: Props) {
  const { t, i18n } = useTranslation('messaging')
  const tr = (k: string) => t('composerExpressions.' + k)
  const { EmojiIcon, FavoritesIcon } = expressionIcons(measuredSlot)
  const favorites = !!shelfUserId && canStage
  const pack = pigeonTab(canStage, onPackSticker)
  const hasTabs = favorites || !!pack
  const [tab, setTab] = useState<Tab>('emoji')
  const [query, setQuery] = useState('')
  const [active, setActive] = useState(0)
  const [prefs] = useState(() => readExpressionPreferences(accountId))
  const recentPicks = useRef(prefs.recent)
  const id = useId(), emojiGrid = useRef<HTMLDivElement>(null), picked = useRef(false)
  const defaultTab = useRef<HTMLButtonElement>(null), emojiSearch = useRef<HTMLInputElement>(null)
  const emojiQuery = favorites ? '' : query.trim()
  const all = findComposerFluentEmoji(emojiQuery)
  const recent = emojiQuery ? [] : prefs.recent.flatMap(key => {
    const item = all.find(e => 'emoji:' + e.emoji === key)
    return item ? [item] : []
  })
  usePhoneEmojiRows(emojiGrid, hasTabs && !!measuredSlot && tab === 'emoji', recent.length, all.length)
  const total = recent.length + all.length
  const finish = () => { picked.current = true; onClose() }
  const move = (event: KeyboardEvent) => {
    const delta: Record<string, number> = { ArrowRight: 1, ArrowLeft: -1, ArrowDown: 9, ArrowUp: -9, End: total, Home: -total }
    if (delta[event.key] === undefined || event.altKey || event.ctrlKey || event.metaKey) return
    event.preventDefault()
    emojiGrid.current?.querySelectorAll('button')[Math.max(0, Math.min(active + delta[event.key]!, total - 1))]?.focus()
  }
  const section = (group: 'recent' | 'all', items: typeof all, start: number) => <section aria-labelledby={id + group}>
    <h3 id={id + group} className="px-1 pb-1 pt-2 text-[length:var(--font-caption)] font-medium text-[var(--muted-fg)]">{tr(group)}</h3>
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
      {!items.length && <p role="status" className="col-span-full px-1 text-[length:var(--font-caption)] text-[var(--muted-fg)]">{tr('empty')}</p>}
    </div>
  </section>
  const emoji = <div ref={emojiGrid} role="toolbar" aria-label={tr('emoji')} onKeyDown={move}
    className={inFlow ? undefined : 'max-h-[min(21rem,44dvh)] overflow-y-auto'}>
    {recent.length > 0 && section('recent', recent, 0)}
    {section('all', all, recent.length)}
  </div>
  const searchEmoji = <SearchField ref={emojiSearch} maxLength={80} aria-label={tr('findEmoji')} placeholder={tr('findEmoji')}
    value={query} onChange={event => { setQuery(event.currentTarget.value); setActive(0) }}
    onKeyDown={event => {
      if (event.key === 'ArrowDown') { event.preventDefault(); emojiGrid.current?.querySelector('button')?.focus() }
    }} />
  const body = hasTabs ? <Tabs.Root data-phone-flow-expression-tabs={measuredSlot || undefined} value={tab} onValueChange={next => {
    if (next === tab || !(next === 'emoji' || (next === 'stickers' && favorites) || (next === 'pigeon' && pack))) return
    setTab(next); setQuery(''); setActive(0)
  }}>
    <Tabs.Panel value="emoji" className="px-3 pb-2">
      {!favorites && <div className="mb-2">{searchEmoji}</div>}{emoji}
    </Tabs.Panel>
    {favorites && <Tabs.Panel value="stickers" className="px-3 pb-2">
      <div className="gg-sticker-search">
        <SearchField maxLength={80} aria-label={tr('findStickers')} placeholder={tr('findStickers')} value={query}
          onChange={event => setQuery(event.currentTarget.value)} />
      </div>
      <CustomStickerShelf userId={shelfUserId} query={query} pasteActive={tab === 'stickers'} onPickSticker={onSticker} onSent={finish} />
    </Tabs.Panel>}
    {pack && <Tabs.Panel value="pigeon" className="px-3 pb-2">
      <PigeonStickerShelf label={tr('pigeonPack')} onPick={pack.send} onSent={finish} />
    </Tabs.Panel>}
    <Tabs.List activateOnFocus={false} aria-label={tr('title')} data-expression-footer
      className="flex items-center gap-1 border-t border-[var(--border)] px-2 py-2">
      <Hint side="top" label={tr('emoji')}>
        <Tabs.Tab ref={defaultTab} value="emoji" aria-label={tr('emoji')} render={<Button variant="ghost" size="icon"
          className="gg-composer-expression-tab"><EmojiIcon size={18} aria-hidden="true" /></Button>} />
      </Hint>
      {favorites && <Hint side="top" label={tr('favorites')}>
        <Tabs.Tab value="stickers" aria-label={tr('favorites')} render={<Button variant="ghost" size="icon"
          className="gg-composer-expression-tab"><FavoritesIcon size={18} aria-hidden="true" /></Button>} />
      </Hint>}
      {pack && <Hint side="top" label={tr('pigeonPack')}>
        <Tabs.Tab value="pigeon" aria-label={tr('pigeonPack')} render={<Button variant="ghost" size="icon"
          className="gg-composer-expression-tab"><img src={pack.cover} alt="" width={22} height={22} /></Button>} />
      </Hint>}
    </Tabs.List>
  </Tabs.Root>
    : <div className="flex min-h-0 flex-col gap-2 px-3 pb-3">
      {searchEmoji}
      <div role="group" aria-label={tr('emoji')}>{emoji}</div>
    </div>
  if (!mobile) return <PopoverContent side="top" sideOffset={8} align="start" role="dialog" onPaste={event => event.stopPropagation()}
    initialFocus={interaction => !favorites ? emojiSearch.current : interaction === 'keyboard' ? defaultTab.current : false}
    finalFocus={() => !picked.current} aria-label={tr('title')} className="w-[min(26rem,calc(100vw-1rem))] p-0 pt-2">
    <PopoverTitle className="sr-only">{tr('title')}</PopoverTitle>{body}
  </PopoverContent>
  if (inFlow) return <section aria-label={tr('title')} data-testid="chat-composer-expression-panel">{body}</section>
  return <Sheet titleId={id + '-title'} mobileFitContent focusFrame onClose={onClose}>
    <Dialog.Header className="px-3 py-2" closeLabel={tr('close')}><Dialog.Title id={id + '-title'}>{tr('title')}</Dialog.Title></Dialog.Header>{body}</Sheet>
}


function ComposerEmojiCell({ glyph, name, label, tabIndex, onFocus, onClick }: {
  glyph: string; name: string; label: string; tabIndex: number; onFocus: () => void; onClick: () => void
}) {
  const [hovered, setHovered] = useState(false), [keyboardFocus, setKeyboardFocus] = useState(false)
  return <Button variant="ghost" type="button" title={name} aria-label={label} tabIndex={tabIndex}
    className="aspect-square min-h-0 min-w-0 px-0 text-[length:var(--font-heading)] max-[719px]:min-h-0"
    onPointerEnter={event => { if (event.pointerType === 'mouse') setHovered(true) }}
    onPointerLeave={() => setHovered(false)} onBlur={() => setKeyboardFocus(false)}
    onFocus={event => { setKeyboardFocus(event.currentTarget.matches(':focus-visible')); onFocus() }} onClick={onClick}>
    <span aria-hidden className="gg-composer-emoji-glyph"><FluentEmoji unicode={glyph} preview={hovered || keyboardFocus} /></span>
  </Button>
}
