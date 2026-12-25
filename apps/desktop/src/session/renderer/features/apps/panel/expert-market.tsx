import { useId, useMemo, useState } from 'react';
import { CircleAlert, Search, UserRound, Users } from '@/lib/icons';
import { ExpertAvatar } from '@/components/ExpertAvatar';
import { RefreshFailed } from '@/components/ui/RefreshFailed';
import { PaneEmptyState } from '@/components/ui/PaneEmptyState';
import { Illustration } from '@/components/ui/Illustration';
import { retryOf, useReplica, valueOf } from '@/lib/replica';
import { expertCatalog, expertMatches, isInstalled, type Expert, type ExpertCatalog, type ExpertCategory } from '@/lib/experts';
import { Button } from '@renderer/lib/ui/button';
import { useSessionMessages } from '@renderer/localization/use-session-messages';
import { MarketRailList, MarketRailRow, MarketShellSlot } from './market-rail';
import { MarketDetailCard, MarketDetailDialog } from './market-detail-dialog';
import { ExpertFace, teamPeople, useLocalizedCatalog } from '@renderer/features/sessions/composer-expert-picker';
import { ShelfSkeleton } from './app-skeletons';
import { ExpertForge, newForging, type Forging } from './expert-forge';
import { ForgeButton } from './forge-button';
import { MarketList, MarketRow } from './desktop-market-list';
import { AwaitingNetwork } from '@/components/connection/LinkDown';

type Kind = Expert['kind'];

/**
 * The market's 专家 tab (dev management msg:2fdb9cd1, design 「专家市场-定稿」): the rows, and the one clicked open in the
 * market's detail dialog with 「用这个专家 / 用这个专家团」. The rail chooses 专家 / 专家团 while the market has teams. The page's search box
 * narrows by name, profession, category, description and tags; the page's 市场 / 已安装 shows only the used and the
 * account's own. 「自定义专家」 on the bar, and 「自定义」 in an expert's dialog, open the forge in place of the rows.
 */
export function ExpertMarket({ query, installedOnly, kind, onKindChange, onUse, forging, onForge }: {
  query: string;
  installedOnly: boolean;
  /** 专家 or 专家团: the page's search placeholder follows it. */
  kind: Kind;
  onKindChange: (kind: Kind) => void;
  /** Use it for a new agent; a quick prompt clicked in its page goes into the composer too. */
  onUse: (expert: Expert, prompt?: string) => void;
  /** The forge open, and what is in it. */
  forging: Forging | null;
  onForge: (next: Forging | null) => void;
}) {
  const { translate } = useSessionMessages();
  const reading = useReplica(expertCatalog, []);
  const catalog = useLocalizedCatalog(valueOf(reading));
  const [openId, setOpenId] = useState<string | null>(null);
  const titleId = useId();
  const categoryLabel = (id: ExpertCategory) => translate(`expert.category.${id}` as 'expert.category.engineering');
  const shown = useMemo(() => {
    if (!catalog) return { of: () => [] as Expert[] };
    const narrowed = (of: Kind) => catalog.experts
      .filter((expert) => expert.kind === of && (!installedOnly || isInstalled(catalog, expert)) && expertMatches(catalog, expert, query, categoryLabel));
    const byKind = { expert: narrowed('expert'), team: narrowed('team') };
    return { of: (of: Kind) => byKind[of] };
  }, [catalog, installedOnly, query]);

  if (!catalog) {
    return reading.state === 'error' ? (
      <div className="mk-status" role="alert">
        <CircleAlert className="size-4 shrink-0" aria-hidden />
        <span>{translate('apps.expertsUnavailable')}</span>
        <Button type="button" variant="ghost" size="sm" onClick={retryOf(reading)}>{translate('apps.retry')}</Button>
      </div>
    ) : <div className="mk-sec"><AwaitingNetwork><ShelfSkeleton label={translate('apps.loading')} /></AwaitingNetwork></div>;
  }

  if (forging) return <ExpertForge catalog={catalog} forging={forging} query={query} onForge={onForge} />;

  const teams = catalog.experts.some((expert) => expert.kind === 'team');
  const cards = shown.of(kind);
  const open = catalog.experts.find((expert) => expert.id === openId);
  const otherKind: Kind = kind === 'expert' ? 'team' : 'expert';
  const otherCount = query.trim() ? shown.of(otherKind).length : 0;
  // Description and tags are in its dialog; the row names it and says what it is.
  const card = (expert: Expert) => (
    <MarketRow key={expert.id} testId={`expert-market-card-${expert.slug ?? expert.id}`} name={expert.name}
      icon={<ExpertFace catalog={catalog} expert={expert} size={36} ring="var(--background)" />}
      description={expert.kind === 'team' ? translate('expert.leadAndMembers', { count: expert.teamMemberIds.length }) : expert.profession}
      detail={expert.description} status={isInstalled(catalog, expert) ? translate('expert.installed') : undefined}
      onOpen={() => setOpenId(expert.id)} />
  );

  return (
    <div className="min-h-[480px] pb-14" data-testid="expert-market-panel">
      {teams && (
        <MarketShellSlot slot="rail">
          <MarketRailList label={translate('apps.infoCategory')}>
            <MarketRailRow selected={kind === 'expert'} onSelect={() => onKindChange('expert')} icon={UserRound} label={translate('expert.tabExperts')} testId="expert-market-kind-expert">
              {translate('expert.tabExperts')}
            </MarketRailRow>
            <MarketRailRow selected={kind === 'team'} onSelect={() => onKindChange('team')} icon={Users} label={translate('expert.tabTeams')} testId="expert-market-kind-team">
              {translate('expert.tabTeams')}
            </MarketRailRow>
          </MarketRailList>
        </MarketShellSlot>
      )}
      <MarketShellSlot slot="tools">
        <ForgeButton onClick={() => onForge(newForging())} />
      </MarketShellSlot>
      <RefreshFailed reading={reading} />
      {cards.length === 0 && !query.trim() ? (
        // Nothing searched: the drawing and one line. 「换个词试试」 belongs to a search that found nothing.
        <div className="mk-empty" data-testid="expert-market-empty">
          <PaneEmptyState art={<Illustration name="expert-empty" />}
            caption={translate(!installedOnly ? 'expert.nothingHere' : kind === 'team' ? 'expert.noTeamsInstalled' : 'expert.noneInstalled')} />
        </div>
      ) : cards.length === 0 ? (
        <div className="mk-empty" data-testid="expert-market-empty">
          <Search className="size-6" aria-hidden />
          <b className="text-sm text-[var(--foreground)]">{translate('expert.noResults', { query: query.trim() })}</b>
          <span>{translate('expert.tryOther')}</span>
          {otherCount > 0 && (
            <button type="button" className="text-[length:var(--font-body)] text-[var(--text-link)] hover:underline" data-testid="expert-market-other-kind" onClick={() => onKindChange(otherKind)}>
              {translate('expert.otherKindHas', { kind: translate(otherKind === 'team' ? 'expert.tabTeams' : 'expert.tabExperts'), count: otherCount })}
            </button>
          )}
        </div>
      ) : (
        <MarketList title={translate(kind === 'team' ? 'expert.tabTeams' : 'expert.tabExperts')} testId="expert-market-grid">{cards.map(card)}</MarketList>
      )}
      {open && (
        <MarketDetailDialog onClose={() => setOpenId(null)} titleId={titleId}>
          <ExpertDetail catalog={catalog} expert={open} titleId={titleId} categoryLabel={categoryLabel} onUse={onUse}
            onForge={(start) => { setOpenId(null); onForge(newForging(start)); }} />
        </MarketDetailDialog>
      )}
    </div>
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

function ExpertDetail({ catalog, expert, titleId, categoryLabel, onUse, onForge }: {
  catalog: ExpertCatalog;
  expert: Expert;
  titleId: string;
  categoryLabel: (id: ExpertCategory) => string;
  onUse: (expert: Expert, prompt?: string) => void;
  onForge: (expert: Expert) => void;
}) {
  const { translate } = useSessionMessages();
  const team = expert.kind === 'team';
  const people = team ? teamPeople(catalog, expert) : [];
  const heading = 'mb-2 text-xs font-medium text-[var(--foreground-passive)]';
  return (
    <MarketDetailCard
      titleId={titleId}
      name={expert.name}
      publisher={`${team ? translate('expert.leadAndMembers', { count: expert.teamMemberIds.length }) : expert.profession}\u3000${categoryLabel(expert.category)}`}
      icon={<ExpertAvatar expert={people[0] ?? expert} size={68} />}
      subtitle={expert.description}
      actions={(
        <>
          <Button type="button" data-testid="expert-market-use" onClick={() => onUse(expert)}>
            {translate(team ? 'expert.useTeam' : 'expert.use')}
          </Button>
          {!team && (
            <Button type="button" variant="outline" data-testid="expert-market-forge-with" onClick={() => onForge(expert)}>
              {translate(expert.mine ? 'forge.update' : 'forge.with')}
            </Button>
          )}
        </>
      )}
    >
      <div className="flex flex-wrap gap-2">
        {expert.tags.map((tag) => <span key={tag} className="rounded-md bg-[var(--mk-field)] px-2 py-px text-xs text-[var(--foreground-muted)]">{tag}</span>)}
      </div>
      {team && (
        <section>
          <h5 className={heading}>{translate('expert.members')}</h5>
          {people.map((person) => (
            <div key={person.id} className="flex h-10 items-center gap-3 text-sm">
              <ExpertAvatar expert={person} size={28} />
              {person.name}
              <span className="text-[length:var(--font-body)] text-[var(--foreground-muted)]">{person.profession}</span>
              {person.id === expert.teamLeadId && <em className="rounded bg-[var(--mk-field)] px-2 text-xs not-italic text-[var(--foreground-muted)]">{translate('expert.lead')}</em>}
            </div>
          ))}
        </section>
      )}
      <section>
        <h5 className={heading}>{translate('expert.askLike')}</h5>
        {expert.quickPrompts.map((prompt) => (
          <button key={prompt} type="button" className="-mx-3 flex min-h-9 w-[calc(100%+24px)] items-center gap-2 rounded-lg px-3 py-2 text-left text-sm hover:bg-[var(--mk-field)]"
            onClick={() => onUse(expert, prompt)}>
            <ReturnArrow />
            {prompt}
          </button>
        ))}
      </section>
      {expert.summary && (
        <section>
          <h5 className={heading}>{translate(team ? 'expert.howTheyWork' : 'expert.howItWorks')}</h5>
          <p className="text-sm leading-[22px]">{expert.summary}</p>
        </section>
      )}
    </MarketDetailCard>
  );
}
