import { lazy, Suspense, useId, useLayoutEffect, useRef, useState, type KeyboardEvent } from 'react'
import { useTranslation } from 'react-i18next'
import { REACTIONS } from '@gugu/core/shared/ui/reactionCatalog'
import { searchComposerEmoji } from '@gugu/core/shared/ui/stickerExpressions'
import {
  BUILT_IN_EXPRESSIONS, DEFAULT_STICKER_CREDIT, defaultStickerFile,
  searchBuiltInExpressions, STICKER_MOODS, stickerMarker, type BuiltInExpression, type StickerMood,
} from '@/lib/stickers/defaultPack'
import { readExpressionPreferences, RECENT_LIMIT, writeExpressionPreferences } from '@/lib/stickers/expressionPreferences'
import { Star } from '@/lib/icons'
import { Dialog } from '../ui/Dialog'
import { Button } from '../ui/Button'
import { IconButton } from '../ui/IconButton'
import { PopoverContent, PopoverTitle } from '../ui/Popover'
import { SegmentedTabs } from '../ui/SegmentedTabs'
import { Sheet } from '../ui/Sheet'

const CustomStickerShelf = lazy(() => import('./CustomStickerShelf').then(module => ({ default: module.CustomStickerShelf })))

type Category = 'emoji' | 'stickers' | 'personal'
type View = 'all' | 'recent' | 'favorites'
type Item = { key: string; emoji: string; zh: string; en: string; sticker?: BuiltInExpression }
type Props = {
  accountId?: string | null
  shelfUserId?: string | null
  canStage: boolean
  mobile: boolean
  onClose: () => void
  onEmoji: (emoji: string) => void
  onFile: (file: File) => boolean
}

const emojiItems: readonly Item[] = REACTIONS.map(({ emoji, zh, en }) => ({
  emoji, zh, en, key: `emoji:${emoji}`,
}))
const stickerItems: readonly Item[] = BUILT_IN_EXPRESSIONS.map(sticker => ({
  ...sticker, key: `sticker:${sticker.catalogId}`, sticker,
}))

function expressionCategories(canStage: boolean, shelfUserId: string | null | undefined): Category[] {
  if (!canStage) return ['emoji']
  return shelfUserId ? ['emoji', 'stickers', 'personal'] : ['emoji', 'stickers']
}

function gridFocusKey(items: readonly Item[], activeKey: string) {
  return items.find(item => item.key === activeKey)?.key ?? items[0]?.key
}

function visibleExpressionItems(category: Category, view: View, mood: StickerMood | undefined, query: string,
  prefs: ReturnType<typeof readExpressionPreferences>): readonly Item[] {
  const order = view === 'recent' ? prefs.recent : view === 'favorites' ? prefs.favorites : undefined
  let options: readonly Item[]
  if (category === 'emoji') {
    // Do not let a result outside Recent / Favorites suppress an alias inside the current view.
    const visible = order ? new Set(emojiItems.filter(item => order.includes(item.key)).map(item => item.emoji)) : undefined
    const matched = new Set(searchComposerEmoji(query, mood, visible))
    options = emojiItems.filter(item => matched.has(item.emoji))
  } else {
    const lookup = new Map(stickerItems.map(item => [item.sticker!.catalogId, item]))
    options = searchBuiltInExpressions({ query, mood }).map(entry => lookup.get(entry.catalogId)!)
  }
  return order ? order.flatMap(key => options.filter(item => item.key === key)) : options
}

/** Open-only chunk. The library can add to this conversation's draft, never publish a message. */
export default function ComposerExpressionPicker({ accountId, shelfUserId, canStage, mobile, onClose, onEmoji, onFile }: Props) {
  const { t, i18n } = useTranslation('messaging')
  const tr = (key: string) => t(`composerExpressions.${key}`)
  const [category, setCategory] = useState<Category>('emoji')
  const [view, setView] = useState<View>('all')
  const [mood, setMood] = useState<StickerMood>()
  const [query, setQuery] = useState('')
  const [selected, setSelected] = useState<Item>()
  const [editingFavorites, setEditingFavorites] = useState(false)
  const [prefs, setPrefs] = useState(() => readExpressionPreferences(accountId))
  const [busy, setBusy] = useState(false)
  const [failed, setFailed] = useState(false)
  const [activeId, setActiveId] = useState('')
  const panelId = useId()
  const titleId = useId()
  const grid = useRef<HTMLDivElement>(null)
  const search = useRef<HTMLInputElement>(null)
  const stageImageButton = useRef<HTMLButtonElement>(null)
  const picked = useRef(false)
  const alive = useRef(false)
  const request = useRef(0)
  const pending = useRef(false)
  // The parent unmounts us on dismiss, delivery-scope change, or loss of capabilities.
  useLayoutEffect(() => {
    alive.current = true
    return () => { alive.current = false }
  }, [])
  useLayoutEffect(() => {
    if (selected && !mobile) stageImageButton.current?.focus()
  }, [selected, mobile])

  const categories = expressionCategories(canStage, shelfUserId)
  const zh = i18n.language.toLowerCase().startsWith('zh')
  const nameOf = (item: Item) => zh ? item.zh : item.en
  const items = visibleExpressionItems(category, view, mood, query, prefs)
  const focusId = gridFocusKey(items, activeId)
  const columns = category === 'emoji' ? 6 : 4

  const remember = (item: Item) => {
    const next = { ...prefs, recent: [item.key, ...prefs.recent.filter(key => key !== item.key)].slice(0, RECENT_LIMIT) }
    writeExpressionPreferences(accountId, next)
  }
  const toggleFavorite = (item: Item) => {
    const favorites = prefs.favorites.includes(item.key) ? prefs.favorites.filter(key => key !== item.key) : [item.key, ...prefs.favorites]
    const next = { ...prefs, favorites }
    setPrefs(next); writeExpressionPreferences(accountId, next)
  }
  const finish = (item?: Item) => {
    if (item) remember(item)
    picked.current = true
    onClose()
  }
  const stage = (file: File): boolean => {
    if (!alive.current || !onFile(file)) return false
    finish()
    return true
  }
  const insert = (item: Item, content: string) => { onEmoji(content); finish(item) }
  const stageSelected = async (item: Item) => {
    if (!item.sticker || !canStage || pending.current) return
    pending.current = true
    const run = ++request.current
    setBusy(true); setFailed(false)
    try {
      const file = await defaultStickerFile(item.sticker.id)
      if (alive.current && request.current === run && onFile(file)) finish(item)
    } catch {
      if (alive.current && request.current === run) setFailed(true)
    } finally {
      if (alive.current && request.current === run) { pending.current = false; setBusy(false) }
    }
  }
  const resetSelection = () => {
    request.current++; pending.current = false
    setSelected(undefined); setFailed(false); setBusy(false)
  }
  const changeCategory = (next: Category) => {
    resetSelection()
    setCategory(next); setView('all'); setMood(undefined); setQuery(''); setActiveId(''); setEditingFavorites(false)
  }
  const focusGrid = () => grid.current?.querySelector<HTMLButtonElement>('button[tabindex="0"]')?.focus()
  const onGridKey = (event: KeyboardEvent<HTMLDivElement>) => {
    const buttons = Array.from(event.currentTarget.querySelectorAll<HTMLButtonElement>('button'))
    const index = buttons.indexOf(event.currentTarget.ownerDocument.activeElement as HTMLButtonElement)
    if (index < 0) return
    if (!event.ctrlKey && !event.metaKey && !event.altKey && event.key.toLowerCase() === 'p') {
      event.preventDefault(); toggleFavorite(items[index]); return
    }
    const movement: Partial<Record<string, number>> = { ArrowLeft: index - 1, ArrowRight: index + 1,
      ArrowUp: index - columns, ArrowDown: index + columns, Home: 0, End: buttons.length - 1 }
    const next = movement[event.key]
    if (next !== undefined) {
      event.preventDefault()
      buttons[Math.max(0, Math.min(buttons.length - 1, next))]?.focus()
    }
  }
  const favoriteButton = (item: Item) => {
    const saved = prefs.favorites.includes(item.key)
    const label = tr(saved ? 'unfavorite' : 'favorite')
    return <IconButton aria-label={label} title={label} aria-pressed={saved} on={saved} onClick={() => toggleFavorite(item)}><Star /></IconButton>
  }

  const body = (
    <div className="flex min-h-0 flex-col gap-2 px-4 pb-4">
      {categories.length > 1 && <SegmentedTabs value={category} onChange={changeCategory}
        ariaLabel={tr('title')} items={categories.map(value => ({ value, label: tr(value), panelId: `${panelId}-${value}` }))} />}
      <div id={`${panelId}-${category}`} role={categories.length > 1 ? 'tabpanel' : 'group'}
        aria-label={tr(category)} className="min-h-0 overflow-y-auto">
        {category === 'personal' && canStage && shelfUserId
          ? <Suspense fallback={<span role="status">{tr('loading')}</span>}>
              <CustomStickerShelf key={shelfUserId} userId={shelfUserId} onPickFile={stage} />
            </Suspense>
          : <>
            <input ref={search} type="search" aria-label={tr('search')} placeholder={tr('search')}
              className="mb-2 w-full rounded-[var(--radius-control)] border border-[var(--border)] bg-transparent px-2 py-2"
              value={query} onChange={event => { resetSelection(); setQuery(event.target.value) }} onKeyDown={event => {
                if (event.key === 'ArrowDown') { event.preventDefault(); focusGrid() }
              }} />
            <div role="group" aria-label={tr('filter')} className="flex flex-wrap items-center justify-between gap-1 pb-2">
              <div className="flex flex-wrap gap-1">
                {(['all', 'recent', 'favorites'] as const).map(key => (
                  <Button key={key} variant="ghost" size="sm" aria-pressed={view === key} onClick={() => { resetSelection(); setView(key) }}>{tr(key)}</Button>
                ))}
              </div>
              <IconButton aria-label={tr('editFavorites')} title={tr('editFavorites')} aria-pressed={editingFavorites}
                on={editingFavorites} onClick={() => { resetSelection(); setEditingFavorites(!editingFavorites) }}><Star /></IconButton>
            </div>
            {editingFavorites && <p role="status" className="pb-2 text-xs text-[var(--text-secondary)]">{tr('editFavoritesHint')}</p>}
            <div role="group" aria-label={tr('moods')} className="flex flex-wrap gap-1 pb-2">
              {(category === 'emoji' ? ['work', 'mood'] as const : STICKER_MOODS).map(key => (
                <Button key={key} size="sm" variant="ghost" aria-pressed={mood === key}
                  onClick={() => { resetSelection(); setMood(mood === key ? undefined : key) }}>{tr(key)}</Button>
              ))}
            </div>
            <div ref={grid} role="toolbar" aria-label={tr(category)} aria-busy={busy}
              onKeyDown={onGridKey} className={category === 'emoji' ? 'grid grid-cols-6 gap-1' : 'grid grid-cols-4 gap-1'}>
              {items.map(item => {
                const name = nameOf(item)
                const favorite = prefs.favorites.includes(item.key)
                return <Button key={item.key} variant="ghost" className={item.sticker ? 'relative aspect-square h-auto p-1' : 'relative min-h-10 text-xl'}
                  title={name} aria-label={t(editingFavorites ? 'composerExpressions.editFavoriteItem'
                    : item.sticker ? 'composerExpressions.previewItem' : 'composerExpressions.add', { name })}
                  aria-pressed={editingFavorites ? favorite : item.sticker ? selected?.key === item.key : undefined} tabIndex={item.key === focusId ? 0 : -1}
                  aria-keyshortcuts="P" onFocus={() => setActiveId(item.key)} onClick={event => {
                    if (editingFavorites || event.altKey) { toggleFavorite(item); return }
                    if (item.sticker) { resetSelection(); setSelected(item) }
                    else insert(item, item.emoji)
                  }}>
                  {favorite && <Star aria-hidden className="absolute right-0 top-0 size-3" />}
                  {item.sticker ? <img alt="" loading="lazy" width={52} height={52} src={item.sticker.src} /> : item.emoji}
                </Button>
              })}
            </div>
            {!items.length && <p role="status" className="py-3 text-center">{tr(view === 'all' ? 'empty' : view === 'recent' ? 'emptyRecent' : 'emptyFavorites')}</p>}
            {selected?.sticker && <section aria-label={tr('preview')} className="my-2 rounded-[var(--radius-control)] border border-[var(--border)] p-2">
              <div className="flex items-center gap-2">
                <img src={selected.sticker.src} alt={nameOf(selected)} width={64} height={64} />
                <div className="min-w-0 flex-1">
                  <p className="font-medium">{nameOf(selected)}</p>
                  <p className="text-xs text-[var(--text-secondary)]">{tr('stageHint')}</p>
                </div>
                {favoriteButton(selected)}
              </div>
              <div className="flex flex-wrap gap-1 pt-2">
                <Button ref={stageImageButton} disabled={busy} size="sm" onClick={() => void stageSelected(selected)}>{tr(busy ? 'loading' : 'addImage')}</Button>
                <Button disabled={busy} size="sm" variant="ghost" onClick={() => insert(selected, stickerMarker(selected.sticker!, i18n.language))}>{tr('addMarker')}</Button>
              </div>
              {failed && <p role="alert">{tr('failed')}</p>}
            </section>}
            {category === 'stickers' && <p className="mt-2 text-xs text-[var(--text-secondary)]">
              <a className="underline" href={DEFAULT_STICKER_CREDIT.url} target="_blank" rel="noopener noreferrer">{t('composerExpressions.credit', { credit: DEFAULT_STICKER_CREDIT.label })}</a>
              {' · '}<a className="underline" href={DEFAULT_STICKER_CREDIT.licenseUrl} target="_blank" rel="noopener noreferrer">{DEFAULT_STICKER_CREDIT.license}</a>
            </p>}
          </>}
      </div>
    </div>
  )
  if (!mobile) return <PopoverContent side="top" sideOffset={8} align="start" role="dialog" initialFocus={search} finalFocus={() => !picked.current}
    aria-label={tr('title')} className="max-h-[min(36rem,70dvh)] w-[min(26rem,calc(100vw-1rem))] gap-2 p-0">
    <PopoverTitle className="px-4 pt-3">{tr('title')}</PopoverTitle>
    {body}
  </PopoverContent>
  return <Sheet titleId={titleId} mobileFitContent focusFrame onClose={onClose}>
    <Dialog.Header className="px-4 py-3" closeLabel={tr('close')}>
      <Dialog.Title id={titleId}>{tr('title')}</Dialog.Title>
    </Dialog.Header>
    {body}
  </Sheet>
}
