import { lazy, Suspense, useId, useRef, useState, type KeyboardEvent } from 'react'
import { useTranslation } from 'react-i18next'
import { REACTIONS } from '@gugu/core/shared/ui/reactionCatalog'
import { searchComposerEmoji } from '@gugu/core/shared/ui/stickerExpressions'
import { readExpressionPreferences, RECENT_LIMIT, writeExpressionPreferences } from '@/lib/stickers/expressionPreferences'
import { Dialog } from '../ui/Dialog'
import { PopoverContent, PopoverTitle } from '../ui/Popover'
import { SegmentedTabs } from '../ui/SegmentedTabs'
import { Sheet } from '../ui/Sheet'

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
  const [tab, setTab] = useState<Tab>(enabled ? 'stickers' : 'emoji'), [query, setQuery] = useState('')
  const [active, setActive] = useState(0)
  const [prefs] = useState(() => readExpressionPreferences(accountId))
  const id = useId(), search = useRef<HTMLInputElement>(null), emojiGrid = useRef<HTMLDivElement>(null), picked = useRef(false)
  const matches = new Set(searchComposerEmoji(query)), recent = new Set(prefs.recent)
  const byCode = new Map(REACTIONS.filter(e => matches.has(e.emoji)).map(e => ['emoji:' + e.emoji, e]))
  const emoji = [...prefs.recent.flatMap(key => { const e = byCode.get(key); return e ? [e] : [] }), ...Array.from(byCode).filter(([key]) => !recent.has(key)).map(([, e]) => e)]
  const finish = () => { picked.current = true; onClose() }
  const move = (event: KeyboardEvent) => {
    const delta: Record<string, number> = { ArrowRight: 1, ArrowLeft: -1, ArrowDown: 9, ArrowUp: -9, End: emoji.length, Home: -emoji.length }
    if (delta[event.key] === undefined || event.altKey || event.ctrlKey || event.metaKey) return
    event.preventDefault()
    emojiGrid.current?.querySelectorAll('button')[Math.max(0, Math.min(active + delta[event.key]!, emoji.length - 1))]?.focus()
  }
  const body = <div className="flex min-h-0 flex-col gap-2 px-3 pb-3">
    {enabled && <SegmentedTabs<Tab> value={tab} onChange={next => { setTab(next); setQuery(''); setActive(0) }} ariaLabel={tr('title')} variant="underline"
      items={(['stickers', 'emoji'] as const).map(value => ({ value, label: tr(value), panelId: id + value }))} />}
    <input ref={search} type="search" maxLength={80} aria-label={tr('search')} placeholder={tr(tab === 'emoji' ? 'findEmoji' : 'findStickers')}
      value={query} onChange={e => { setQuery(e.currentTarget.value); setActive(0) }}
      onKeyDown={e => { if (e.key === 'ArrowDown' && tab === 'emoji') { e.preventDefault(); emojiGrid.current?.querySelector('button')?.focus() } }}
      className="w-full rounded-[var(--radius-control)] border border-[var(--border)] bg-transparent px-3 py-2" />
    <section id={id + tab} role={enabled ? 'tabpanel' : 'group'} aria-label={tr(tab)}>
      {tab === 'stickers' && shelfUserId && enabled ? <Suspense fallback={<span role="status">{tr('loading')}</span>}>
        <Shelf userId={shelfUserId} query={query} onPickSticker={onSticker} onSent={finish} /></Suspense>
        : <div ref={emojiGrid} role="toolbar" aria-label={tr('emoji')} onKeyDown={move} className="grid max-h-[min(21rem,44dvh)] grid-cols-9 overflow-y-auto">
          {emoji.map((item, n) => {
            const name = i18n.language.startsWith('zh') ? item.zh : item.en
            return <button key={item.emoji} type="button" title={name} aria-label={t('composerExpressions.add', { name })} tabIndex={active === n ? 0 : -1}
              className="aspect-square rounded-[var(--radius-control)] text-xl hover:bg-[var(--hover)]" onFocus={() => setActive(n)}
              onClick={() => { const k = 'emoji:' + item.emoji; writeExpressionPreferences(accountId, { ...prefs, recent: [k, ...prefs.recent.filter(r => r !== k)].slice(0, RECENT_LIMIT) }); onEmoji(item.emoji); finish() }}>
              <span aria-hidden style={{fontFamily: '"Apple Color Emoji", "Segoe UI Emoji", "Noto Color Emoji", emoji, sans-serif'}}>{item.emoji}</span>
            </button>
          })}
          {!emoji.length && <p role="status" className="col-span-full">{tr('empty')}</p>}
        </div>}
    </section>
  </div>
  if (!mobile) return <PopoverContent side="top" sideOffset={8} align="start" role="dialog" initialFocus={search} finalFocus={() => !picked.current}
    aria-label={tr('title')} className="w-[min(26rem,calc(100vw-1rem))] p-0 pt-2"><PopoverTitle className="sr-only">{tr('title')}</PopoverTitle>{body}</PopoverContent>
  return <Sheet titleId={id + '-title'} mobileFitContent focusFrame onClose={onClose}>
    <Dialog.Header className="px-3 py-2" closeLabel={tr('close')}><Dialog.Title id={id + '-title'}>{tr('title')}</Dialog.Title></Dialog.Header>{body}</Sheet>
}
