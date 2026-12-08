import { lazy, Suspense, useId, useLayoutEffect, useRef, useState, type KeyboardEvent } from 'react'
import { useTranslation } from 'react-i18next'
import { REACTIONS } from '@gugu/core/shared/ui/reactionCatalog'
import { DEFAULT_STICKERS, DEFAULT_STICKER_CREDIT, defaultStickerFile } from '@/lib/stickers/defaultPack'
import { Dialog } from '../ui/Dialog'
import { Button } from '../ui/Button'
import { PopoverContent, PopoverTitle } from '../ui/Popover'
import { SegmentedTabs } from '../ui/SegmentedTabs'
import { Sheet } from '../ui/Sheet'

const CustomStickerShelf = lazy(() => import('./CustomStickerShelf').then(module => ({ default: module.CustomStickerShelf })))

type Category = 'emoji' | 'stickers' | 'personal'
type Props = {
  userId?: string | null
  canStage: boolean
  mobile: boolean
  onClose: () => void
  onEmoji: (emoji: string) => void
  onFile: (file: File) => boolean
}

/** Open-only chunk. The library can add to this conversation's draft, never publish a message. */
export default function ComposerExpressionPicker({ userId, canStage, mobile, onClose, onEmoji, onFile }: Props) {
  const { t, i18n } = useTranslation('messaging')
  const [category, setCategory] = useState<Category>('emoji')
  const [query, setQuery] = useState('')
  const [busy, setBusy] = useState(false)
  const [failed, setFailed] = useState(false)
  const [activeId, setActiveId] = useState('')
  const panelId = useId()
  const titleId = useId()
  const grid = useRef<HTMLDivElement>(null)
  const search = useRef<HTMLInputElement>(null)
  const picked = useRef(false)
  const alive = useRef(false)
  const request = useRef(0)
  const pending = useRef(false)
  // The parent unmounts us on dismiss, chat/account change or loss of permission.
  useLayoutEffect(() => {
    alive.current = true
    return () => { alive.current = false }
  }, [])

  const categories: Category[] = canStage ? (userId ? ['emoji', 'stickers', 'personal'] : ['emoji', 'stickers']) : ['emoji']
  const zh = i18n.language.toLowerCase().startsWith('zh')
  const needle = query.trim().toLowerCase()
  const matches = (entry: { emoji: string; zh: string; en: string }) =>
    !needle || [entry.emoji, entry.zh, entry.en].some(value => value.toLowerCase().includes(needle))
  const entries = category === 'emoji'
    ? REACTIONS.filter(matches).map(item => ({ ...item, id: item.emoji, src: '' }))
    : DEFAULT_STICKERS.filter(matches)
  const focusId = entries.some(item => item.id === activeId) ? activeId : entries[0]?.id
  const columns = category === 'emoji' ? 6 : 4

  const stage = (file: File) => {
    if (alive.current && onFile(file)) { picked.current = true; onClose() }
  }
  const pickSticker = async (id: string) => {
    if (!canStage || pending.current) return
    pending.current = true
    const run = ++request.current
    setBusy(true); setFailed(false)
    try {
      const file = await defaultStickerFile(id)
      if (request.current === run) stage(file)
    } catch {
      if (alive.current && request.current === run) setFailed(true)
    } finally {
      if (alive.current && request.current === run) { pending.current = false; setBusy(false) }
    }
  }
  const onGridKey = (event: KeyboardEvent<HTMLDivElement>) => {
    const buttons = Array.from(event.currentTarget.querySelectorAll<HTMLButtonElement>('button'))
    const index = buttons.indexOf(event.currentTarget.ownerDocument.activeElement as HTMLButtonElement)
    if (index < 0) return
    const movement: Partial<Record<string, number>> = { ArrowLeft: index - 1, ArrowRight: index + 1,
      ArrowUp: index - columns, ArrowDown: index + columns, Home: 0, End: buttons.length - 1 }
    const next = movement[event.key]
    if (next === undefined) return
    event.preventDefault()
    buttons[Math.max(0, Math.min(buttons.length - 1, next))]?.focus()
  }
  const changeCategory = (next: Category) => {
    request.current++; pending.current = false
    setCategory(next); setQuery(''); setFailed(false); setBusy(false); setActiveId('')
  }
  const body = (
    <div className="flex min-h-0 flex-col gap-2 px-4 pb-4">
      {categories.length > 1 && <SegmentedTabs value={category} onChange={changeCategory}
        ariaLabel={t('composerExpressions.title')} items={categories.map(value => ({
          value, label: t(`composerExpressions.${value}`), panelId: `${panelId}-${value}`,
        }))} />}
      <div id={`${panelId}-${category}`} role={categories.length > 1 ? 'tabpanel' : 'group'}
        aria-label={t(`composerExpressions.${category}`)} className="min-h-0 overflow-y-auto">
        {category === 'personal' && canStage && userId
          ? <Suspense fallback={<span role="status">{t('composerExpressions.loading')}</span>}>
              <CustomStickerShelf key={userId} userId={userId} onPickFile={stage} />
            </Suspense>
          : <>
            <input ref={search} type="search" aria-label={t('composerExpressions.search')} placeholder={t('composerExpressions.search')}
              className="mb-2 w-full rounded-[var(--radius-control)] border border-[var(--border)] bg-transparent px-2 py-2"
              value={query} onChange={event => setQuery(event.target.value)} onKeyDown={event => {
                if (event.key === 'ArrowDown') { event.preventDefault(); grid.current?.querySelector<HTMLButtonElement>('button')?.focus() }
              }} />
            <div ref={grid} role="toolbar" aria-label={t(`composerExpressions.${category}`)} aria-busy={busy}
              onKeyDown={onGridKey} className={category === 'emoji' ? 'grid grid-cols-6 gap-1' : 'grid grid-cols-4 gap-1'}>
              {entries.map(item => {
                const name = zh ? item.zh : item.en
                return <Button key={item.id} variant="ghost" disabled={busy}
                  className={category === 'emoji' ? 'min-h-10 text-xl' : 'aspect-square h-auto p-1'}
                  title={name} aria-label={t('composerExpressions.add', { name })} tabIndex={item.id === focusId ? 0 : -1}
                  onFocus={() => setActiveId(item.id)} onClick={() => {
                    if (category === 'emoji') { picked.current = true; onEmoji(item.emoji); onClose() }
                    else void pickSticker(item.id)
                  }}>
                  {item.src ? <img alt="" loading="lazy" width={56} height={56} src={item.src} /> : item.emoji}
                </Button>
              })}
            </div>
            {!entries.length && <p role="status" className="py-3 text-center">{t('composerExpressions.empty')}</p>}
            {failed && <p role="alert">{t('composerExpressions.failed')}</p>}
            {category === 'stickers' && <p className="mt-2 text-xs text-[var(--text-secondary)]">
              <a className="underline" href={DEFAULT_STICKER_CREDIT.url} target="_blank" rel="noopener noreferrer">{t('composerExpressions.credit', { credit: DEFAULT_STICKER_CREDIT.label })}</a>
              {' · '}<a className="underline" href={DEFAULT_STICKER_CREDIT.licenseUrl} target="_blank" rel="noopener noreferrer">{DEFAULT_STICKER_CREDIT.license}</a>
            </p>}
          </>}
      </div>
    </div>
  )
  if (!mobile) return <PopoverContent side="top" sideOffset={8} align="start" role="dialog" initialFocus={search} finalFocus={() => !picked.current}
    aria-label={t('composerExpressions.title')} className="max-h-[min(32rem,var(--available-height))] w-[min(22rem,calc(100vw-1rem))] gap-2 p-0">
    <PopoverTitle className="px-4 pt-3">{t('composerExpressions.title')}</PopoverTitle>
    {body}
  </PopoverContent>
  return <Sheet titleId={titleId} mobileFitContent focusFrame onClose={onClose}>
    <Dialog.Header className="px-4 py-3" closeLabel={t('composerExpressions.close')}>
      <Dialog.Title id={titleId}>{t('composerExpressions.title')}</Dialog.Title>
    </Dialog.Header>
    {body}
  </Sheet>
}
