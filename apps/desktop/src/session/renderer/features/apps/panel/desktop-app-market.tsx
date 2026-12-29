import { observer } from 'mobx-react-lite';
import { MarketFeatured, type FeaturedItem } from './market-featured';
import { useMemo, type Ref } from 'react';
import { useSessionMessages } from '@renderer/localization/use-session-messages';
import { localizedManifestText, MARKET_CATEGORIES, marketCategoryOf, type MarketCategory } from '@shared/extensions/catalog';
import { marketHome } from '@renderer/lib/apps/market-home';
import { FEATURED_COUNT, type MarketListItem } from '@shared/extensions/market';
import type { ResourceContext } from '@shared/resource-actions';
import type { MarketShelfFull } from '../market-replicas';
import { MarketRow, MarketCategoryBar, MarketList, type MarketCategoryChoice } from './desktop-market-list';
import { MarketAppIcon } from './market-app-icon';
import { ShelfSkeleton } from './app-skeletons';

type AppMarketFilter = 'all' | MarketCategory;
/** The shelf as the page draws it: which search it is (`query`, '' = none) and whether the next page is on its way. */
export type DesktopMarketShelf = Omit<MarketShelfFull, 'fetchedAt'> & { status: 'ready'; query: string; loadingMore: boolean };

export const DesktopAppMarket = observer(function DesktopAppMarket({
  shelf, scores, query, category, onCategoryChange, statusOf, onOpen, resourceOf, sentinelRef, stale, selectedId,
}: {
  shelf: DesktopMarketShelf;
  /** Installs per App, which puts the most installed first (market-home); null = unreadable. */
  scores: ReadonlyMap<string, number> | null;
  query: string;
  category: AppMarketFilter;
  onCategoryChange: (category: AppMarketFilter) => void;
  /** What the row says beside its name (installed, update, …), or the install in progress in place of its subtitle. */
  statusOf: (item: MarketListItem) => { status?: string; progress?: string };
  onOpen: (item: MarketListItem) => void;
  resourceOf: (id: string) => ResourceContext;
  sentinelRef: Ref<HTMLDivElement>;
  stale: string | null;
  /** An App's page is open beside the list: this one is marked. */
  selectedId?: string;
}) {
  const { translate, locale } = useSessionMessages();
  const home = useMemo(() => {
    if (shelf.query || shelf.hasMore || shelf.items.some(({ cloud }) => !cloud.firstPublishedAt)) return null;
    const byId = new Map(shelf.items.map((item) => [item.manifest.id, item]));
    return marketHome(shelf.items.map(({ manifest, cloud }) => ({ ...cloud, manifest })), scores ?? null)
      .map(({ manifest }) => byId.get(manifest.id)!);
  }, [shelf, scores]);

  const categoryLabel = (key: MarketCategory) => translate(`apps.category.${key}`);
  const entries = query ? shelf.items : home ?? shelf.items;
  const categories = [...MARKET_CATEGORIES, 'other'] as const;
  const choices: MarketCategoryChoice<AppMarketFilter>[] = [
    { value: 'all', label: translate('apps.marketCategoryAll') },
    ...categories.filter((key) => entries.some((item) => marketCategoryOf(item.manifest) === key))
      .map((key) => ({ value: key, label: categoryLabel(key) })),
  ];
  const activeCategory = choices.some((choice) => choice.value === category) ? category : 'all';
  const visible = activeCategory === 'all' ? entries : entries.filter((item) => marketCategoryOf(item.manifest) === activeCategory);
  const title = query ? translate('apps.searchResults') : activeCategory === 'all'
    ? translate('apps.allMarketApps') : categoryLabel(activeCategory);

  const row = (item: MarketListItem) => {
    const id = item.manifest.id;
    const { name, subtitle } = localizedManifestText(item.manifest, locale);
    const { status, progress } = statusOf(item);
    return (
      <MarketRow
        key={id}
        testId={`app-card-${id}`}
        name={name}
        icon={<MarketAppIcon name={name} iconUrl={item.cloud.iconUrl} kept />}
        description={progress ?? (locale.startsWith('zh') ? subtitle.replace(/\bagents?\b/gi, '智能体') : subtitle)}
        status={status}
        deprecated={Boolean(item.cloud.deprecated)}
        selected={id === selectedId}
        onOpen={() => onOpen(item)}
        resource={resourceOf(id)}
      />
    );
  };

  return (
    <>
      {/* No counts here: the market is read a page at a time, so this list cannot say how many a category holds. */}
      <MarketCategoryBar choices={choices} selected={activeCategory} onChange={onCategoryChange} testIdPrefix="apps-market-chip" />
      {!selectedId && !query && activeCategory === 'all' && home && home.length > 0 && (
        <FeaturedApps home={home} onOpen={onOpen} />
      )}
      {visible.length > 0 ? (
        <MarketList title={title} heading={!!query} stale={stale} testId={`apps-market-section-${query ? 'results' : activeCategory}`}>
          {visible.map(row)}
        </MarketList>
      ) : !shelf.hasMore ? (
        <div className="mk-empty">{query ? translate('apps.noMatch', { query }) : translate('apps.appMarketEmpty')}</div>
      ) : null}
      {shelf.hasMore && (
        <div className="mk-foot" ref={sentinelRef} data-testid="app-market-more">
          {shelf.loadingMore ? <ShelfSkeleton more label={translate('apps.loading')} />
            : translate('apps.marketShown', { shown: entries.length, total: shelf.total })}
        </div>
      )}
      {shelf.invalid.length > 0 && (
        <ul className="xp-note-list">
          {shelf.invalid.map((entry) => (
            <li key={entry.dirName}>{translate('apps.marketInvalid', { name: entry.dirName })}</li>
          ))}
        </ul>
      )}
    </>
  );
});

/** The home's first Apps, less those everyone starts with; the pictures around them are of the next ones. */
function FeaturedApps({ home, onOpen }: { home: readonly MarketListItem[]; onOpen: (item: MarketListItem) => void }) {
  const { locale } = useSessionMessages();
  const featured = (item: MarketListItem): FeaturedItem => {
    const { name, subtitle } = localizedManifestText(item.manifest, locale);
    return { id: item.manifest.id, name, subtitle, coverUrl: item.cloud.coverUrl, icon: <MarketAppIcon name={name} iconUrl={item.cloud.iconUrl} kept />, onOpen: () => onOpen(item) };
  };
  const picks = home.filter((item) => !item.cloud.firstRun).slice(0, FEATURED_COUNT);
  return <MarketFeatured picks={picks.map(featured)} others={home.filter((item) => item.cloud.iconUrl && !picks.includes(item)).slice(0, 5).map(featured)} />;
}
