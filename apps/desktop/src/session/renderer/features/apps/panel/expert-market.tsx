import { useMemo, useRef, useState } from 'react';
import { Check, CircleAlert, Search, X } from '@/lib/icons';
import { cn } from '@/lib/cn';
import { ExpertAvatar } from '@/components/ExpertAvatar';
import { RefreshFailed } from '@/components/ui/RefreshFailed';
import { PaneEmptyState } from '@/components/ui/PaneEmptyState';
import { Illustration } from '@/components/ui/Illustration';
import { retryOf, useReplica, valueOf } from '@/lib/replica';
import { EXPERT_CATEGORIES, expertCatalog, expertMatches, isInstalled, type Expert, type ExpertCatalog, type ExpertCategory } from '@/lib/experts';
import { Button } from '@renderer/lib/ui/button';
import { useSessionMessages } from '@renderer/localization/use-session-messages';
import { ToggleGroup, ToggleGroupItem } from '@renderer/lib/ui/toggle-group';
import { MarketRailList, MarketRailRow, MarketShellSlot } from './market-rail';
import { scrollingAncestor, useFitInScroller } from './use-fit-in-scroller';
import { ExpertFace, teamPeople, useLocalizedCatalog } from '@renderer/features/sessions/composer-expert-picker';
import { ShelfSkeleton } from './app-skeletons';

type Kind = Expert['kind'];

/**
 * The market's 专家 tab (dev management msg:2fdb9cd1, design 「专家市场-定稿」): 专家 / 专家团 and the twelve categories on
 * the left, the cards in the middle (by category when nothing narrows them), the one clicked open on the right with
 * 「用这个专家 / 用这个专家团」. The page's search box narrows by name, profession, category, description and tags; the
 * page's 市场 / 已安装 shows only the used and the account's own. Nothing is created or published here.
 */
export function ExpertMarket({ query, installedOnly, kind, onKindChange, onUse }: {
  query: string;
  installedOnly: boolean;
  /** 专家 or 专家团: the page's search placeholder follows it. */
  kind: Kind;
  onKindChange: (kind: Kind) => void;
  /** Use it for a new agent; a quick prompt clicked in its page goes into the composer too. */
  onUse: (expert: Expert, prompt?: string) => void;
}) {
  const { translate } = useSessionMessages();
  const reading = useReplica(expertCatalog, []);
  const catalog = useLocalizedCatalog(valueOf(reading));
  const [category, setCategory] = useState<ExpertCategory | 'all'>('all');
  const [openId, setOpenId] = useState<string | null>(null);
  const categoryLabel = (id: ExpertCategory) => translate(`expert.category.${id}` as 'expert.category.engineering');
  const shown = useMemo(() => {
    if (!catalog) return { of: () => [] as Expert[] };
    const order = (expert: Expert) => EXPERT_CATEGORIES.indexOf(expert.category);
    const narrowed = (of: Kind) => catalog.experts
      .filter((expert) => expert.kind === of && (!installedOnly || isInstalled(catalog, expert)) && expertMatches(catalog, expert, query, categoryLabel))
      .sort((a, b) => order(a) - order(b));
    const byKind = { expert: narrowed('expert'), team: narrowed('team') };
    return { of: (of: Kind, inCategory: ExpertCategory | 'all' = 'all') => byKind[of].filter((expert) => inCategory === 'all' || expert.category === inCategory) };
  }, [catalog, installedOnly, query]);

  if (!catalog) {
    return reading.state === 'error' ? (
      <div className="mk-status" role="alert">
        <CircleAlert className="size-4 shrink-0" aria-hidden />
        <span>{translate('apps.expertsUnavailable')}</span>
        <Button type="button" variant="ghost" size="sm" onClick={retryOf(reading)}>{translate('apps.retry')}</Button>
      </div>
    ) : <div className="mk-sec"><ShelfSkeleton label={translate('apps.loading')} /></div>;
  }

  const cards = shown.of(kind, category);
  // The page belongs to a card on screen: a search or filter that hides the card closes it.
  const open = cards.find((expert) => expert.id === openId) ?? null;
  const grouped = category === 'all' && kind === 'expert' && !query.trim() && !installedOnly;
  const otherKind: Kind = kind === 'expert' ? 'team' : 'expert';
  const otherCount = query.trim() ? shown.of(otherKind).length : 0;
  const pickKind = (next: Kind) => { onKindChange(next); setOpenId(null); };
  const card = (expert: Expert) => (
    <li key={expert.id} className="min-w-0">
      <ExpertCard catalog={catalog} expert={expert} selected={expert.id === openId}
        installed={isInstalled(catalog, expert)} onOpen={() => setOpenId(expert.id === openId ? null : expert.id)} />
    </li>
  );

  return (
    <div className="flex min-h-[480px] items-start gap-6 pb-14" data-testid="expert-market-panel">
      {/* What narrows this section: its kinds and categories, in the rail where every section puts them. */}
      <MarketShellSlot slot="rail">
        <div className="mk-rail-kinds">
          <ToggleGroup className="mk-scope" size="sm" aria-label={translate('apps.infoCategory')}
            value={[kind]} onValueChange={([value]) => { if (value === 'expert' || value === 'team') pickKind(value); }}>
            <ToggleGroupItem value="expert" data-testid="expert-market-kind-expert">{translate('expert.tabExperts')}</ToggleGroupItem>
            <ToggleGroupItem value="team" data-testid="expert-market-kind-team">{translate('expert.tabTeams')}</ToggleGroupItem>
          </ToggleGroup>
        </div>
        <MarketRailList label={translate('apps.categories')} title={translate('apps.categories')} testId="expert-market-categories">
          {(['all', ...EXPERT_CATEGORIES] as const).map((value) => {
            const count = shown.of(kind, value).length;
            const label = value === 'all' ? translate('expert.all') : categoryLabel(value);
            return (
              <MarketRailRow key={value} selected={category === value} onSelect={() => setCategory(value)} title={label} label={label}
                testId={`expert-market-category-${value}`} trailing={count ? <span className="mk-rail-count">{count}</span> : undefined}>
                {label}
              </MarketRailRow>
            );
          })}
        </MarketRailList>
      </MarketShellSlot>
      <div className="min-w-0 flex-1">
        <RefreshFailed reading={reading} />
        {cards.length === 0 && !query.trim() ? (
          // Nothing searched: the ink drawing and one line. 「换个词试试」 belongs to a search that found nothing.
          <div className="mk-empty" data-testid="expert-market-empty">
            <PaneEmptyState art={<Illustration name="expert-empty" className="w-[120px]" />}
              caption={translate(!installedOnly ? 'expert.nothingHere' : kind === 'team' ? 'expert.noTeamsInstalled' : 'expert.noneInstalled')} />
          </div>
        ) : cards.length === 0 ? (
          <div className="mk-empty" data-testid="expert-market-empty">
            <Search className="size-6" aria-hidden />
            <b className="text-sm text-[var(--foreground)]">{translate('expert.noResults', { query: query.trim() })}</b>
            <span>{translate('expert.tryOther')}</span>
            {otherCount > 0 && (
              <button type="button" className="text-[length:var(--font-body)] text-[var(--text-link)] hover:underline" data-testid="expert-market-other-kind" onClick={() => pickKind(otherKind)}>
                {translate('expert.otherKindHas', { kind: translate(otherKind === 'team' ? 'expert.tabTeams' : 'expert.tabExperts'), count: otherCount })}
              </button>
            )}
          </div>
        ) : grouped ? (
          EXPERT_CATEGORIES.map((id) => {
            const inCategory = cards.filter((expert) => expert.category === id);
            return inCategory.length ? (
              <section key={id} className="mb-4">
                <h3 className="px-1 pb-2 pt-2 text-xs font-medium text-[var(--foreground-muted)]">{categoryLabel(id)}</h3>
                <ul className={cn('mk-market-grid', open && '!grid-cols-1')}>{inCategory.map(card)}</ul>
              </section>
            ) : null;
          })
        ) : (
          <ul className={cn('mk-market-grid', open && '!grid-cols-1')} data-testid="expert-market-grid">{cards.map(card)}</ul>
        )}
      </div>
      {open && <ExpertPage catalog={catalog} expert={open} categoryLabel={categoryLabel} onClose={() => setOpenId(null)} onUse={onUse} />}
    </div>
  );
}

/** A market card as the design draws it: face, name over profession, the one line, then tags and 已安装. */
function ExpertCard({ catalog, expert, selected, installed, onOpen }: {
  catalog: ExpertCatalog;
  expert: Expert;
  selected: boolean;
  installed: boolean;
  onOpen: () => void;
}) {
  const { translate } = useSessionMessages();
  return (
    <button type="button" data-testid={`expert-market-card-${expert.slug ?? expert.id}`} aria-current={selected || undefined} onClick={onOpen}
      className="flex h-[132px] w-full min-w-0 flex-col rounded-xl border border-[var(--border)] bg-[var(--background)] p-5 text-left transition-colors hover:border-[var(--foreground-passive)] aria-[current]:border-[var(--primary)] aria-[current]:shadow-[0_0_0_1px_var(--primary)]">
      <span className="flex min-w-0 items-center gap-3">
        <ExpertFace catalog={catalog} expert={expert} size={40} ring="var(--background)" />
        <span className="flex min-w-0 flex-col">
          <b className="truncate text-[length:var(--font-title)] leading-[22px]">{expert.name}</b>
          <span className="truncate text-[length:var(--font-body)] leading-[18px] text-[var(--foreground-muted)]">
            {expert.kind === 'team' ? translate('expert.leadAndMembers', { count: expert.teamMemberIds.length }) : expert.profession}
          </span>
        </span>
      </span>
      <span className="mt-3 truncate text-sm leading-5 text-[var(--foreground-muted)]" title={expert.description}>{expert.description}</span>
      {/* One line of whole tags: a tag that does not fit wraps to a second line the card's height hides, so none is cut mid-word. */}
      <span className="mt-auto flex h-[18px] flex-wrap gap-2 overflow-hidden whitespace-nowrap text-xs leading-[18px] text-[var(--foreground-muted)]">
        {installed && <span className="inline-flex items-center gap-px"><Check className="size-3" aria-hidden />{translate('expert.installed')}</span>}
        {expert.tags.map((tag) => <span key={tag}>{tag}</span>)}
      </span>
    </button>
  );
}

// 「可以这样问」's mark, as the design draws it (a return arrow: the question goes into the composer).
function ReturnArrow() {
  return (
    <svg viewBox="0 0 24 24" className="size-3.5 flex-none text-[var(--foreground-passive)]" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden>
      <path d="M9 10 4 15l5 5" /><path d="M20 4v7a4 4 0 0 1-4 4H4" />
    </svg>
  );
}

function ExpertPage({ catalog, expert, categoryLabel, onClose, onUse }: {
  catalog: ExpertCatalog;
  expert: Expert;
  categoryLabel: (id: ExpertCategory) => string;
  onClose: () => void;
  onUse: (expert: Expert, prompt?: string) => void;
}) {
  const { translate } = useSessionMessages();
  const team = expert.kind === 'team';
  const people = team ? teamPeople(catalog, expert) : [];
  const page = useRef<HTMLElement>(null);
  useFitInScroller(() => page.current, () => scrollingAncestor(page.current), true);
  const heading = 'mb-2 mt-6 text-xs font-medium text-[var(--foreground-passive)]';
  return (
    // Fitted into the page's scroller (@@@fit-in-scroller): it stays where it starts beside the list and ends 16px above
    // the scroller's bottom, so its 「Use this expert」 is always in view; what does not fit scrolls inside it.
    <aside ref={page} className="sticky top-[var(--fit-top)] flex h-[min(720px,calc(var(--fit-height)-16px))] w-[376px] flex-none flex-col rounded-xl border border-[var(--border)] bg-[var(--background)] shadow-lg" data-testid="expert-market-page">
      <button type="button" className="absolute right-3 top-3 rounded p-1 text-[var(--foreground-muted)] hover:bg-[var(--mk-field)]" aria-label={translate('common.close')} onClick={onClose}>
        <X className="size-4" aria-hidden />
      </button>
      <div className="min-h-0 flex-1 overflow-auto px-6 pb-4 pt-6">
        <div className="flex flex-col gap-1">
          {team ? (
            <div className="mb-2 flex items-end">
              {people.map((person, index) => (
                <span key={person.id} className={cn('rounded-full', index > 0 && '-ml-2 shadow-[0_0_0_2px_var(--background)]')}>
                  <ExpertAvatar expert={person} size={index === 0 ? 64 : 36} />
                </span>
              ))}
            </div>
          ) : <span className="mb-2"><ExpertAvatar expert={expert} size={64} /></span>}
          <b className="text-base">{expert.name}</b>
          <span className="text-[length:var(--font-body)] text-[var(--foreground-muted)]">
            {team ? translate('expert.leadAndMembers', { count: expert.teamMemberIds.length }) : expert.profession}{'\u3000'}{categoryLabel(expert.category)}
          </span>
          <p className="mt-1 text-sm leading-[22px]">{expert.description}</p>
        </div>
        <div className="mt-3 flex flex-wrap gap-2">
          {expert.tags.map((tag) => <span key={tag} className="rounded-md bg-[var(--mk-field)] px-2 py-px text-xs text-[var(--foreground-muted)]">{tag}</span>)}
        </div>
        {team && (
          <>
            <h5 className={heading}>{translate('expert.members')}</h5>
            {people.map((person) => (
              <div key={person.id} className="flex h-10 items-center gap-3 text-sm">
                <ExpertAvatar expert={person} size={28} />
                {person.name}
                <span className="text-[length:var(--font-body)] text-[var(--foreground-muted)]">{person.profession}</span>
                {person.id === expert.teamLeadId && <em className="rounded bg-[var(--mk-field)] px-2 text-xs not-italic text-[var(--foreground-muted)]">{translate('expert.lead')}</em>}
              </div>
            ))}
          </>
        )}
        <h5 className={heading}>{translate('expert.askLike')}</h5>
        {expert.quickPrompts.map((prompt) => (
          <button key={prompt} type="button" className="flex min-h-9 w-full items-center gap-2 rounded-lg px-3 py-2 text-left text-sm hover:bg-[var(--mk-field)]"
            onClick={() => onUse(expert, prompt)}>
            <ReturnArrow />
            {prompt}
          </button>
        ))}
        {expert.summary && (
          <>
            <h5 className={heading}>{translate(team ? 'expert.howTheyWork' : 'expert.howItWorks')}</h5>
            <p className="text-sm leading-[22px]">{expert.summary}</p>
          </>
        )}
      </div>
      <div className="flex-none border-t border-[var(--border)] px-6 pb-5 pt-4">
        <Button type="button" className="h-10 w-full" data-testid="expert-market-use" onClick={() => onUse(expert)}>
          {translate(team ? 'expert.useTeam' : 'expert.use')}
        </Button>
      </div>
    </aside>
  );
}
