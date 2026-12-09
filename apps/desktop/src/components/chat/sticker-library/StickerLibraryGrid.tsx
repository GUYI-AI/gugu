import { useId, useState, type KeyboardEvent } from 'react'
import { useTranslation } from 'react-i18next'
import { Button } from '@/components/ui/Button'
import { Heart, Plus } from '@/lib/icons'
import type { StickerLibraryItem } from '@/lib/stickers/stickerLibraryModels'
import { StickerImage } from './StickerImage'
import { secondaryText } from './stickerLibraryStyles'

function moveGridFocus(event: KeyboardEvent<HTMLDivElement>) {
  if (!(event.target instanceof HTMLElement) || event.altKey || event.ctrlKey || event.metaKey) return
  const cards = Array.from(event.currentTarget.querySelectorAll<HTMLButtonElement>('[data-library-card]:not(:disabled):not([aria-disabled="true"])'))
  const card = event.target.closest('[data-library-item]')?.querySelector<HTMLButtonElement>('[data-library-card]')
  const index = card ? cards.indexOf(card) : -1
  if (index < 0) return
  const columns = getComputedStyle(event.currentTarget).gridTemplateColumns.split(' ').length
  const movement: Record<string, number> = {
    ArrowLeft: -1, ArrowRight: 1, ArrowUp: -columns, ArrowDown: columns, Home: -index, End: cards.length - 1 - index,
  }
  const delta = movement[event.key]
  if (delta === undefined) return
  event.preventDefault()
  cards[Math.max(0, Math.min(cards.length - 1, index + delta))]?.focus()
}

export function StickerLibraryGrid({ items, managing, disabled, onPick, onQuickStage, onFavorite }: {
  items: StickerLibraryItem[]; managing: boolean; disabled: boolean
  onPick: (item: StickerLibraryItem) => void; onQuickStage: (item: StickerLibraryItem) => void; onFavorite: (item: StickerLibraryItem) => void
}) {
  const { t } = useTranslation('stickerLibrary')
  const instructionsId = useId()
  const [focusId, setFocusId] = useState<string>()
  const activeId = items.some(item => item.id === focusId) ? focusId : items[0]?.id
  return <>
    <p id={instructionsId} className="sr-only">{t('gridKeys')}</p>
    <div role="list" aria-label={t('title')} aria-describedby={instructionsId} className="grid max-h-64 grid-cols-3 gap-1 overflow-y-auto p-1 sm:grid-cols-4" onKeyDown={moveGridFocus}>
    {items.map(item => <article key={item.id} role="listitem" data-library-item={item.id} onFocus={() => setFocusId(item.id)}
      className="relative min-w-0 rounded-[var(--radius-control)] border border-[var(--border)]">
      <Button disabled={disabled} focusableWhenDisabled size="sm" variant="ghost" data-library-card="" tabIndex={activeId === item.id ? 0 : -1} title={item.tags.join(', ') || item.name}
        aria-label={t(managing ? 'edit' : 'preview', { name: item.name })} className="w-full min-w-0 flex-col gap-1 px-1 py-2"
        onClick={() => onPick(item)}>
        <StickerImage source={item.thumbnail} className="size-14 object-contain" />
        <span className={managing ? "w-full truncate text-center text-xs" : "w-full truncate pr-11 pl-1 text-left text-xs"}>{item.name}</span>
      </Button>
      <Button disabled={disabled} focusableWhenDisabled size="icon" variant="ghost" data-library-favorite="" tabIndex={activeId === item.id ? 0 : -1} aria-pressed={item.favorite}
        aria-label={t(item.favorite ? 'unfavorite' : 'setFavorite', { name: item.name })}
        className={`absolute top-0 right-0 bg-[var(--card)] ${item.favorite ? '' : secondaryText}`} onClick={() => onFavorite(item)}>
        <Heart size={14} fill={item.favorite ? 'currentColor' : 'none'} aria-hidden="true" />
      </Button>
      {!managing && <Button disabled={disabled} focusableWhenDisabled size="icon" variant="ghost" tabIndex={activeId === item.id ? 0 : -1}
        aria-label={t('pick', { name: item.name })} className="absolute right-0 bottom-0 bg-[var(--card)]"
        onClick={() => onQuickStage(item)}>
        <Plus size={14} aria-hidden="true" />
      </Button>}
    </article>)}
    </div>
  </>
}
