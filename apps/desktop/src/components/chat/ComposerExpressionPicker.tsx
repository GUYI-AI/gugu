import { lazy, Suspense, useId, useLayoutEffect, useRef, useState, type KeyboardEvent } from 'react'
import { Tabs } from '@base-ui/react/tabs'
import { useTranslation } from 'react-i18next'
import { REACTIONS } from '@gugu/core/shared/ui/reactionCatalog'
import { searchComposerEmoji } from '@gugu/core/shared/ui/stickerExpressions'
import { readExpressionPreferences, RECENT_LIMIT, writeExpressionPreferences } from '@/lib/stickers/expressionPreferences'
import { Dialog } from '../ui/Dialog'
import { PopoverContent, PopoverTitle } from '../ui/Popover'
import { Heart, Search, Smile } from '@/lib/icons'
import { Hint } from '../ui/Tooltip'
import { Sheet } from '../ui/Sheet'
import { Button } from '../ui/Button'
import { SearchField } from '../ui/SearchField'
import { StickerShelfLoading } from './sticker-library/StickerShelfLoading'
import './sticker-library/stickerPicker.css'

const Shelf = lazy(() => import('./CustomStickerShelf').then(m => ({ default: m.CustomStickerShelf })))
type Tab = 'stickers' | 'emoji'
type Props = {
  accountId?: string | null; shelfUserId?: string | null; canStage: boolean; mobile: boolean; onClose: () => void
  onEmoji: (emoji: string) => void; onSticker: (id: string, signal: AbortSignal) => Promise<boolean>
}
export default function ComposerExpressionPicker({ accountId, shelfUserId, canStage, mobile, onClose, onEmoji, onSticker }: Props) {
  const { t, i18n } = useTranslation('messaging')
  const tr = (k: string) => t('composerExpressions.' + k)
  const enabled = !!shelfUserId && canStage
  const [tab, setTab] = useState<Tab>('emoji')
  const [searchOpen, setSearchOpen] = useState(false), [query, setQuery] = useState('')
  const [active, setActive] = useState(0)
  const [prefs] = useState(() => readExpressionPreferences(accountId))
  const recentPicks = useRef(prefs.recent)
  const id = useId(), search = useRef<HTMLInputElement>(null), emojiGrid = useRef<HTMLDivElement>(null), picked = useRef(false)
  const searchAction = useRef<HTMLButtonElement>(null), defaultTab = useRef<HTMLButtonElement>(null)
  useLayoutEffect(() => { if (searchOpen) search.current?.focus() }, [searchOpen])
  const matches = new Set(searchComposerEmoji(query))
  const all = REACTIONS.filter(e => matches.has(e.emoji))
  const recent = query.trim() ? [] : prefs.recent.flatMap(key => {
    const item = all.find(e => 'emoji:' + e.emoji === key)
    return item ? [item] : []
  })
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
        return <Button key={item.emoji} variant="ghost" type="button" title={name} aria-label={t('composerExpressions.add', { name })}
          tabIndex={active === nInPicker ? 0 : -1} className="aspect-square min-h-0 min-w-0 px-0 text-[length:var(--font-heading)] max-[719px]:min-h-0"
          onFocus={() => setActive(nInPicker)} onClick={() => {
            // Record each pick, but don't move targets under a pointer or keyboard focus until the next open.
            const key = 'emoji:' + item.emoji
            recentPicks.current = [key, ...recentPicks.current.filter(r => r !== key)].slice(0, RECENT_LIMIT)
            writeExpressionPreferences(accountId, { recent: recentPicks.current })
            onEmoji(item.emoji)
          }}>
          <span aria-hidden className="gg-composer-emoji-glyph">{item.emoji}</span>
        </Button>
      })}
      {!items.length && <p role="status" className="col-span-full px-1 text-[length:var(--font-caption)] text-[var(--muted-fg)]">{tr('empty')}</p>}
    </div>
  </section>
  const field = <SearchField ref={search} maxLength={80} aria-label={tr('search')} placeholder={tr(tab === 'emoji' ? 'findEmoji' : 'findStickers')}
    value={query} onChange={e => { setQuery(e.currentTarget.value); setActive(0) }}
    onKeyDown={e => {
      if (e.key === 'Escape' && enabled) {
        e.preventDefault(); e.stopPropagation()
        setQuery(''); setActive(0); setSearchOpen(false)
        searchAction.current?.focus()
      } else if (e.key === 'ArrowDown' && tab === 'emoji') {
        e.preventDefault(); emojiGrid.current?.querySelector('button')?.focus()
      }
    }} />
  const emoji = <div ref={emojiGrid} role="toolbar" aria-label={tr('emoji')} onKeyDown={move}
    className="max-h-[min(21rem,44dvh)] overflow-y-auto">
    {recent.length > 0 && section('recent', recent, 0)}
    {section('all', all, recent.length)}
  </div>
  const body = enabled ? <Tabs.Root value={tab} onValueChange={next => {
    if ((next !== 'emoji' && next !== 'stickers') || next === tab) return
    setTab(next); setQuery(''); setActive(0)
  }}>
    <div id={id + '-search'} hidden={!searchOpen} className="px-3">
      <div className={tab === 'stickers' ? 'gg-sticker-search' : 'pb-2'}>{searchOpen && field}</div>
    </div>
    <Tabs.Panel value="emoji" className="px-3 pb-2">{emoji}</Tabs.Panel>
    <Tabs.Panel value="stickers" className="px-3 pb-2">
      <Suspense fallback={<StickerShelfLoading label={tr('loading')} />}>
        <Shelf userId={shelfUserId} query={query} onPickSticker={onSticker} onSent={finish} />
      </Suspense>
    </Tabs.Panel>
    <div className="flex items-center gap-2 border-t border-[var(--border)] px-2 py-2" data-expression-footer>
      <Hint side="top" label={tr('search')}>
        <Button ref={searchAction} variant="ghost" size="icon" aria-label={tr('search')} aria-controls={id + '-search'}
          aria-expanded={searchOpen} onClick={() => searchOpen ? search.current?.focus() : setSearchOpen(true)}>
          <Search size={18} aria-hidden="true" />
        </Button>
      </Hint>
      <Tabs.List activateOnFocus={false} aria-label={tr('title')} className="flex items-center gap-1">
        <Hint side="top" label={tr('emoji')}>
          <Tabs.Tab ref={defaultTab} value="emoji" aria-label={tr('emoji')} render={<Button variant="ghost" size="icon"
            className="gg-composer-expression-tab"><Smile size={18} aria-hidden="true" /></Button>} />
        </Hint>
        <Hint side="top" label={tr('favorites')}>
          <Tabs.Tab value="stickers" aria-label={tr('favorites')} render={<Button variant="ghost" size="icon"
            className="gg-composer-expression-tab"><Heart size={18} aria-hidden="true" /></Button>} />
        </Hint>
      </Tabs.List>
    </div>
  </Tabs.Root>
    : <div className="flex min-h-0 flex-col gap-2 px-3 pb-3">{field}{emoji}</div>
  if (!mobile) return <PopoverContent side="top" sideOffset={8} align="start" role="dialog"
    initialFocus={enabled ? interaction => interaction === 'keyboard' ? defaultTab.current : false : search}
    finalFocus={() => !picked.current} aria-label={tr('title')} className="w-[min(26rem,calc(100vw-1rem))] p-0 pt-2">
    <PopoverTitle className="sr-only">{tr('title')}</PopoverTitle>{body}
  </PopoverContent>
  return <Sheet titleId={id + '-title'} mobileFitContent focusFrame onClose={onClose}>
    <Dialog.Header className="px-3 py-2" closeLabel={tr('close')}><Dialog.Title id={id + '-title'}>{tr('title')}</Dialog.Title></Dialog.Header>{body}</Sheet>
}
