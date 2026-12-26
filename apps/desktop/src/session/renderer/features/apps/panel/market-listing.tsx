import { makeAutoObservable } from 'mobx';
import { observer } from 'mobx-react-lite';
import { useEffect, useLayoutEffect, useRef, useState, type ReactNode, type RefObject } from 'react';
import { scrollingAncestor } from '@gugu/session-ui/react/growing-list';
import { CircleAlert } from '@/lib/icons';
import { onAccountChange } from '@/lib/replica';
import { Button } from '@renderer/lib/ui/button';
import { useSessionMessages } from '@renderer/localization/use-session-messages';
import { ShelfSkeleton } from './app-skeletons';
import { MarketCategoryBar, MarketList, type MarketCategoryChoice } from './desktop-market-list';

/**
 * @@@market-listing - how a market's list (connectors, skills) loads, counts, pages and keeps its place, once for all.
 * A market says what a category or a search holds (`MarketListing`); where the person is in it is its `MarketPlace`, kept
 * outside the page: another tab or a closed market comes back to it, a restart or another account starts over.
 * A search always looks through everything, and clearing it returns to the category it was typed in.
 */
export class MarketPlace {
  category = 'all';
  query = '';
  private pages = new Map<string, number>();
  private scrolls = new Map<string, number>();

  constructor() {
    makeAutoObservable<this, 'scrolls'>(this, { scrolls: false }, { autoBind: true });
    onAccountChange(this.reset);
  }

  browse(category: string) {
    this.category = category;
    this.query = '';
  }
  search(query: string) {
    this.query = query;
  }
  pagesOf(key: string) {
    return this.pages.get(key) ?? 1;
  }
  more(key: string) {
    this.pages.set(key, this.pagesOf(key) + 1);
  }
  scrollOf(key: string) {
    return this.scrolls.get(key) ?? 0;
  }
  scrolled(key: string, top: number) {
    this.scrolls.set(key, top);
  }
  reset() {
    this.browse('all');
    this.pages.clear();
    this.scrolls.clear();
  }
}

export type MarketListing<Row> = {
  /** The category or the search listed: what pages and the scroll position are kept under. */
  key: string;
  /** The words searched, '' in a category. */
  words: string;
  /** null = nothing read yet. Until `ready`, what was listed before may still stand here. */
  rows: readonly Row[] | null;
  ready: boolean;
  /** Something could not be read: said below the rows that are here, or alone. */
  failure: { text: string; retry?: () => void } | null;
  /** Below the rows: another page can be asked for, or one is on its way. */
  rest: 'more' | 'loading' | null;
};

/** Keeps the list where it was left, and asks for the next page when `end` scrolls into view. `paused`: something else scrolls. */
export function useMarketScroll(place: MarketPlace, { key, ready, rest, rows }: MarketListing<unknown>, root: RefObject<HTMLElement | null>, paused = false) {
  // The element itself, not a ref to it: a failure takes its place below the rows, and it comes back as another one.
  const [end, setEnd] = useState<HTMLDivElement | null>(null);
  useLayoutEffect(() => {
    const scroller = ready && !paused ? scrollingAncestor(root.current) : null;
    if (!scroller) return;
    scroller.scrollTop = place.scrollOf(key);
    const note = () => place.scrolled(key, scroller.scrollTop);
    scroller.addEventListener('scroll', note, { passive: true });
    return () => scroller.removeEventListener('scroll', note);
  }, [place, key, ready, paused, root]);
  const more = rest === 'more';
  const listed = rows?.length;
  // `listed`: a page that does not fill the screen leaves the end in view, and it must be seen again.
  useEffect(() => {
    if (!more || !end) return;
    const seen = new IntersectionObserver((entries) => {
      if (entries.some((entry) => entry.isIntersecting)) place.more(key);
    }, { rootMargin: '120px' });
    seen.observe(end);
    return () => seen.disconnect();
  }, [place, key, more, listed, end]);
  return setEnd;
}

/** The desktop's drawing of a listing, with its categories in the rail. */
function ListingView<Row>({ place, listing, choices, name, title, empty, paused, row }: {
  place: MarketPlace;
  listing: MarketListing<Row>;
  choices: readonly MarketCategoryChoice<string>[];
  /** Leads the test ids. */
  name: string;
  /** Of the list outside a search; default: its category. */
  title?: string;
  empty: string;
  paused?: boolean;
  row: (row: Row) => ReactNode;
}) {
  const { translate } = useSessionMessages();
  const root = useRef<HTMLDivElement>(null);
  const end = useMarketScroll(place, listing, root, paused);
  const { words, rows, failure, rest } = listing;
  const selected = words ? 'all' : place.category;
  const heading = words ? translate('apps.searchResults') : title ?? choices.find(({ value }) => value === selected)?.label ?? '';
  return (
    <div className="contents" ref={root}>
      <MarketCategoryBar choices={choices} selected={selected} onChange={place.browse} testIdPrefix={`${name}-chip`} />
      {rows && (rows.length || rest ? (
        <MarketList title={heading} heading={!!words} testId={`${name}-list`}>{rows.map(row)}</MarketList>
      ) : <div className="mk-empty" role="status">{empty}</div>)}
      {failure ? (
        <div className="mk-status" role="alert" style={rows ? undefined : { marginTop: 0 }}>
          <CircleAlert className="size-4 shrink-0" /><span className="min-w-0">{failure.text}</span>
          <Button type="button" variant="ghost" size="sm" onClick={failure.retry}>{translate('apps.retry')}</Button>
        </div>
      ) : !rows ? <ShelfSkeleton label={translate('apps.loading')} />
        : rest && <div className="mk-foot" ref={end} data-testid={`${name}-more`}><ShelfSkeleton more label={translate('apps.loading')} /></div>}
    </div>
  );
}

export const MarketListingView = observer(ListingView) as typeof ListingView;
