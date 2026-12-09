import { useTranslation } from 'react-i18next'
import { Button } from '@/components/ui/Button'
import { STICKER_MAX_QUERY, type StickerCollection, type StickerLibraryFilter, type StickerLibraryItem, type StickerOverview, type StickerPage } from '@/lib/stickers/stickerLibraryModels'
import { StickerCollectionSelect } from './StickerLibraryFields'
import { StickerLibraryGrid } from './StickerLibraryGrid'
import { libraryField, secondaryText } from './stickerLibraryStyles'

const views = ['all', 'favorite', 'recent'] as const

function LibraryStats({ overview }: { overview: StickerOverview }) {
  const { t } = useTranslation('stickerLibrary')
  const mib = (x: number) => (x / 1048576).toFixed(1)
  return <details className={secondaryText}>
    <summary>{t('health')} · {t('usage', { count: overview.count, maximum: overview.maxCount, mib: mib(overview.bytes), maxMiB: mib(overview.maxBytes) })}</summary>
    <p className="py-1">{overview.duplicates ? t('healthDuplicates', { count: overview.duplicates }) : t('healthGood')}</p>
  </details>
}

export function StickerLibraryBrowse({ filter, overview, page, managing, disabled, setFilter, onPick, onQuickStage, onFavorite, onCollection, pagination, movePage }: {
  filter: StickerLibraryFilter; overview?: StickerOverview; page?: StickerPage; managing: boolean; disabled: boolean
  setFilter: (next: StickerLibraryFilter) => void; onPick: (item: StickerLibraryItem) => void; onQuickStage: (item: StickerLibraryItem) => void; onFavorite: (item: StickerLibraryItem) => void
  onCollection: (group: StickerCollection | null) => void; pagination: { pageNumber: number; next?: () => void; previous?: () => void }
  movePage: (step: () => void) => void
}) {
  const { t } = useTranslation('stickerLibrary')
  const collections = overview?.collections ?? []
  const active = collections.find(group => group.id === filter.collectionId)

  return <>
    <div className="flex flex-wrap gap-1">
      {views.map(view => <Button key={view} data-library-view={view} size="sm" variant="ghost" aria-pressed={view === filter.view}
        onClick={() => setFilter({ ...filter, view })}>{t(view)}</Button>)}
    </div>
    <div className="grid min-w-0 gap-1 sm:grid-cols-2">
      <label className={secondaryText}>{t('search')}<input type="search" aria-label={t('search')} className={libraryField}
        value={filter.query} maxLength={STICKER_MAX_QUERY} onChange={e => setFilter({ ...filter, query: e.currentTarget.value })} /></label>
      <StickerCollectionSelect includeAll value={filter.collectionId} collections={collections}
        onChange={collectionId => setFilter({ ...filter, collectionId })} />
    </div>
    {managing && <div className="flex flex-wrap gap-1">
      <Button data-library-collection="new" size="sm" variant="ghost" disabled={disabled} onClick={() => onCollection(null)}>{t('newCollection')}</Button>
      {active && <Button data-library-collection="edit" size="sm" variant="ghost" disabled={disabled} onClick={() => onCollection(active)}>{t('renameCollection')}</Button>}
    </div>}
    {overview && <LibraryStats overview={overview} />}
    {page && <StickerPageContent page={page} laterPage={pagination.pageNumber > 1} filter={filter} managing={managing} disabled={disabled}
      onPick={onPick} onQuickStage={onQuickStage} onFavorite={onFavorite} />}
    {filter.view !== 'recent' && <nav aria-label={t('pages')} className="flex flex-wrap items-center justify-between gap-1">
      <Button size="sm" variant="ghost" focusableWhenDisabled disabled={disabled || !pagination.previous}
        onClick={() => pagination.previous && movePage(pagination.previous)}>{t('previous')}</Button>
      <span role="status" className={secondaryText}>{t('pageNumber', { number: pagination.pageNumber })}</span>
      <Button size="sm" variant="ghost" focusableWhenDisabled disabled={disabled || !pagination.next}
        onClick={() => pagination.next && movePage(pagination.next)}>{t('next')}</Button>
    </nav>}
  </>
}

function StickerPageContent({ page, filter, laterPage, managing, disabled, onPick, onQuickStage, onFavorite }: {
  page: StickerPage; filter: StickerLibraryFilter; laterPage: boolean; managing: boolean; disabled: boolean
  onPick: (item: StickerLibraryItem) => void; onQuickStage: (item: StickerLibraryItem) => void; onFavorite: (item: StickerLibraryItem) => void
}) {
  const { t } = useTranslation('stickerLibrary')
  if (!page.items.length) {
    if (laterPage) return <p role="status" className={secondaryText}>{t('emptyPage')}</p>
    const isFiltered = filter.view !== 'all' || filter.collectionId || filter.query.trim()
    return <p className={secondaryText}>{t(isFiltered ? 'emptyResults' : 'empty')}</p>
  }
  return <StickerLibraryGrid items={page.items} managing={managing} disabled={disabled} onPick={onPick} onQuickStage={onQuickStage} onFavorite={onFavorite} />
}
