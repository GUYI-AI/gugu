import { useId, useMemo, useState } from 'react';
import { CircleAlert, Search } from '@/lib/icons';
import { ExpertAvatar } from '@/components/ExpertAvatar';
import { RefreshFailed } from '@/components/ui/RefreshFailed';
import { PaneEmptyState } from '@/components/ui/PaneEmptyState';
import { Illustration } from '@/components/ui/Illustration';
import { copyTextWithFeedback } from '@/lib/copyTextWithFeedback';
import { retryOf, useReplica, valueOf } from '@/lib/replica';
import { expertMatches, expertUpdate, isInstalled, type Expert, type ExpertCategory } from '@/lib/experts';
import { messageForUser } from '@/lib/userFacingError';
import { Button } from '@renderer/lib/ui/button';
import { toast } from '@renderer/lib/hooks/use-toast';
import { openWebLink } from '@renderer/lib/open-web-link';
import { useSessionMessages } from '@renderer/localization/use-session-messages';
import { log } from '@renderer/utils/logger';
import { FEATURED_COUNT } from '@shared/extensions/market';
import { expertBody, expertInstallKey, installExpert, marketInstallCounts, removeExpert, useExpertMarket } from '../market-experts';
import { useMarketInstallRanking } from '../market-replicas';
import { InstallCount } from '../skill-market/SkillMarket';
import { MarketDetailCard, MarketDetailDialog, useMarketDetailConfirmation } from './market-detail-dialog';
import { MarketAppIcon } from './market-app-icon';
import { MarketFeatured } from './market-featured';
import { ShelfSkeleton } from './app-skeletons';
import { ExpertForge, newForging, type Forging } from './expert-forge';
import { ForgeButton } from './forge-button';
import { MarketShellSlot } from './market-rail';
import { useMarketClosed, useMarketShelf } from '@/components/appSlot/marketShelf';
import { MarketClosedNote } from './market-closed-note';
import { MarketCategoryBar, MarketList, MarketRow } from './desktop-market-list';
import { AwaitingNetwork } from '@/components/connection/LinkDown';

type Filter = 'all' | ExpertCategory;
const HEADING = 'mb-2 text-xs font-medium text-[var(--foreground-passive)]';
const SOURCE = 'https://github.com/GUYI-AI/gugu-apps/tree/main/experts/';

/** One catalog, ordering and search for the phone and desktop. Installed experts belong to the account. */
export function useExpertListing(query: string, installedOnly: boolean) {
  const { translate } = useSessionMessages();
  const { catalog, account, market } = useExpertMarket();
  const counts = valueOf(useReplica(marketInstallCounts, []));
  const [category, setCategory] = useState<Filter>('all');
  const categoryLabel = (id: ExpertCategory) => translate(`expert.category.${id}` as 'expert.category.engineering');
  const installs = (expert: Expert) => (expert.marketId ? counts?.get(expertInstallKey(expert.marketId)) : undefined) ?? 0;
  const listed = useMemo(() => {
    const experts = (catalog?.experts ?? []).filter((expert) => installedOnly ? isInstalled(expert) : expert.market);
    // The most installed first; the same count keeps the index's order.
    return installedOnly ? experts : experts.sort((a, b) => installs(b) - installs(a));
  }, [catalog, installedOnly, counts]);

  const failed = account.state === 'error' ? account : !installedOnly && market.state === 'error' ? market : null;
  const categories = [...new Set(listed.map((expert) => expert.category))];
  const active: Filter = !installedOnly && category !== 'all' && categories.includes(category) ? category : 'all';
  const cards = catalog ? listed.filter((expert) => (active === 'all' || expert.category === active) && expertMatches(expert, query, categoryLabel)) : [];
  const choices = [{ value: 'all' as Filter, label: translate('apps.marketCategoryAll') },
    ...categories.map((value) => ({ value: value as Filter, label: categoryLabel(value) }))];
  const loading = !catalog || (!installedOnly && market.state === 'unknown');
  return { catalog, account, failed, loading, cards, listed, active, choices, setCategory, categoryLabel, installs };
}

/** Who an expert is from: its author in the market, the account, or the extra shelf; `fixed`: it stays. */
export function useExpertMaker() {
  const { translate } = useSessionMessages();
  const shelf = useMarketShelf();
  return (expert: Expert) => {
    const mark = expert.marketId && !expert.market ? shelf?.mark({ kind: 'expert', id: expert.marketId }) : null;
    return { name: expert.market?.author ?? mark?.label ?? translate(expert.mine ? 'expert.mine' : 'expert.gone'), fixed: !!mark?.fixed };
  };
}

/**
 * The market's 专家 tab: the App market's rows, categories, featured card and detail dialog, for the experts of the same
 * index (market-experts.ts). 市场 lists the market's; 已安装 the account's own and its copies of the market's. A copy
 * changes only when the person clicks 「更新」. 「自定义专家」 on the bar, and 「自定义」 in an expert's dialog, open the forge.
 */
export function ExpertMarket({ query, installedOnly, onUse, forging, onForge }: {
  query: string;
  installedOnly: boolean;
  /** Use it for a new agent; a quick prompt clicked in its page goes into the composer too. */
  onUse: (expert: Expert, prompt?: string) => void;
  /** The forge open, and what is in it. */
  forging: Forging | null;
  onForge: (next: Forging | null) => void;
}) {
  const { translate } = useSessionMessages();
  const { catalog, account, failed, loading, cards, listed, active, choices, setCategory, categoryLabel, installs } = useExpertListing(query, installedOnly);
  const makerOf = useExpertMaker();
  const [openId, setOpenId] = useState<string | null>(null);
  const titleId = useId();
  if (failed) {
    return (
      <div className="mk-status" role="alert">
        <CircleAlert className="size-4 shrink-0" aria-hidden />
        <span>{translate('apps.expertsUnavailable')}</span>
        <Button type="button" variant="ghost" size="sm" onClick={retryOf(failed)}>{translate('apps.retry')}</Button>
      </div>
    );
  }
  if (!catalog || loading) {
    return <div className="mk-sec"><AwaitingNetwork><ShelfSkeleton label={translate('apps.loading')} /></AwaitingNetwork></div>;
  }

  if (forging) return <ExpertForge catalog={catalog} forging={forging} query={query} onForge={onForge} />;

  const open = openId ? catalog.byId[openId] : undefined;

  return (
    <div className="min-h-[480px] pb-14" data-testid="expert-market-panel">
      {!installedOnly && (
        <MarketCategoryBar testIdPrefix="expert-market-chip" selected={active} onChange={setCategory}
          choices={choices} />
      )}
      <MarketShellSlot slot="tools"><ForgeButton onClick={() => onForge(newForging())} /></MarketShellSlot>
      <RefreshFailed reading={account} />
      {!installedOnly && active === 'all' && !query.trim() && <FeaturedExperts listed={listed} onOpen={setOpenId} />}
      {cards.length === 0 ? <NoExperts query={query.trim()} installedOnly={installedOnly} /> : (
        <MarketList title={translate('expert.tabExperts')} testId="expert-market-grid">
          {cards.map((expert) => (
            // Description and tags are in its dialog; the row names it and says what it is and whose.
            <MarketRow key={expert.id} testId={`expert-market-card-${expert.marketId ?? expert.id}`} name={expert.name}
              icon={<ExpertAvatar expert={expert} size={36} />}
              description={`${expert.profession} · ${makerOf(expert).name}`}
              detail={expert.description}
              trailing={!installedOnly && installs(expert) > 0 ? <InstallCount n={installs(expert)} atLeast /> : undefined}
              status={expertUpdate(expert) ? translate('expert.hasUpdate') : !installedOnly && isInstalled(expert) ? translate('expert.installed') : undefined}
              onOpen={() => setOpenId(expert.id)} />
          ))}
        </MarketList>
      )}
      {open && (
        <MarketDetailDialog onClose={() => setOpenId(null)} titleId={titleId}>
          <ExpertDetail expert={open} titleId={titleId} categoryLabel={categoryLabel} installs={installs(open)} onUse={onUse}
            onClose={() => setOpenId(null)} onForge={() => { setOpenId(null); onForge(newForging(open)); }} />
        </MarketDetailDialog>
      )}
    </div>
  );
}

/** The most installed lately, then those the index marks; the pictures around them are of the next ones. */
function FeaturedExperts({ listed, onOpen }: { listed: readonly Expert[]; onOpen: (id: string) => void }) {
  const ranking = valueOf(useMarketInstallRanking());
  const score = (expert: Expert) => ranking?.get(expertInstallKey(expert.marketId!)) ?? 0;
  const scored = listed.filter((expert) => score(expert) > 0).sort((a, b) => score(b) - score(a));
  const picks = [...new Set([...scored, ...listed.filter((expert) => expert.market?.featured)])].slice(0, FEATURED_COUNT);
  const featured = (expert: Expert) => ({
    id: expert.id, name: expert.name, subtitle: expert.description, icon: <MarketAppIcon name={expert.name} iconUrl={expert.avatar} round />,
    onOpen: () => onOpen(expert.id),
  });
  if (!picks.length) return null;
  return <MarketFeatured picks={picks.map(featured)} others={listed.filter((expert) => !picks.includes(expert)).slice(0, 5).map(featured)} />;
}

function NoExperts({ query, installedOnly }: { query: string; installedOnly: boolean }) {
  const { translate } = useSessionMessages();
  return (
    <div className="mk-empty" data-testid="expert-market-empty">
      {query ? (
        <>
          <Search className="size-6" aria-hidden />
          <b className="text-sm text-[var(--foreground)]">{translate('expert.noResults', { query })}</b>
          <span>{translate('expert.tryOther')}</span>
        </>
      ) : (
        // Nothing searched: the drawing and one line. 「换个词试试」 belongs to a search that found nothing.
        <PaneEmptyState art={<Illustration name="expert-empty" />} caption={translate(installedOnly ? 'expert.noneInstalled' : 'expert.nothingHere')} />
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

export function ExpertDetail({ expert, titleId, categoryLabel, installs, onUse, onForge, onClose, installLabel }: {
  expert: Expert;
  titleId: string;
  categoryLabel: (id: ExpertCategory) => string;
  installs: number;
  onUse?: (expert: Expert, prompt?: string) => void;
  onForge?: () => void;
  installLabel?: string;
  onClose: () => void;
}) {
  const { translate, locale } = useSessionMessages();
  const confirm = useMarketDetailConfirmation();
  const [busy, setBusy] = useState(false);
  const [published, setPublished] = useState(false);
  const { market } = expert;
  const maker = useExpertMaker()(expert);
  const shut = useMarketClosed('expert', expert.marketId ?? expert.id);
  const closed = isInstalled(expert) ? null : shut;
  const update = expertUpdate(expert);
  const run = (work: Promise<void>, failed: 'expert.installFailed' | 'expert.updateFailed' | 'expert.removeFailed', done?: () => void) => {
    setBusy(true);
    void work.then(done).catch((error: unknown) => {
      log.error(`[expert-market] ${failed}`, { expert: expert.id, error });
      toast({ title: translate(failed), description: messageForUser(error), tier: 'error' });
    }).finally(() => setBusy(false));
  };
  const remove = async () => {
    const yes = await confirm({
      title: translate('expert.removeTitle', { name: expert.name }), description: translate(expert.mine ? 'expert.removeOwn' : 'expert.removeInstalled'),
      confirmLabel: translate('expert.remove'), variant: 'destructive',
    });
    if (yes) run(removeExpert(expert), 'expert.removeFailed', onClose);
  };
  return (
    <MarketDetailCard
      titleId={titleId}
      name={expert.name}
      publisher={`${expert.profession}\u3000${categoryLabel(expert.category)}\u3000${maker.name}`}
      icon={<ExpertAvatar expert={expert} size={68} />}
      subtitle={expert.description}
      uninstallLabel={translate('expert.remove')}
      onUninstall={isInstalled(expert) && !maker.fixed ? () => void remove() : undefined}
      facts={market ? [
        ...(installs > 0 ? [{ label: translate('skillMarket.factInstalls'), value: `${installs.toLocaleString(locale)}+` }] : []),
        { label: translate('expert.factVersion'), value: market.version },
        { label: translate('apps.updatedOn'), value: new Date(market.publishedAt).toLocaleDateString(locale, { month: 'short', day: 'numeric' }) },
        { label: translate('expert.factSource'), value: <button type="button" className="hover:underline" onClick={() => openWebLink(`${SOURCE}${market.id}`, 'app')}>GitHub</button> },
      ] : undefined}
      notice={update && <WhatsNew version={update} text={market!.whatsNew} />}
      actions={<ExpertActions expert={expert} closed={closed} update={update} busy={busy} published={published} installLabel={installLabel}
        onUse={onUse} onForge={onForge} onRun={run} onPublished={() => setPublished(true)} />}
    >
      {published && <p className="text-sm text-[var(--foreground-muted)]" role="status">{translate('expert.publishNext')}</p>}
      <div className="flex flex-wrap gap-2">
        {expert.tags.map((tag) => <span key={tag} className="rounded-md bg-row-hover px-2 py-px text-xs text-[var(--foreground-muted)]">{tag}</span>)}
      </div>
      <section>
        <h5 className={HEADING}>{translate('expert.askLike')}</h5>
        {expert.quickPrompts.map((prompt) => (
          <button key={prompt} type="button" disabled={busy || !onUse || !!closed} className="-mx-3 flex min-h-9 w-[calc(100%+24px)] items-center gap-2 rounded-lg px-3 py-2 text-left text-sm hover:bg-row-hover"
            onClick={() => onUse?.(expert, prompt)}>
            {onUse && !closed && <ReturnArrow />}
            {prompt}
          </button>
        ))}
      </section>
      {expert.summary && (
        <section>
          <h5 className={HEADING}>{translate('expert.howItWorks')}</h5>
          <p className="text-sm leading-[22px]">{expert.summary}</p>
        </section>
      )}
      {!!market?.skills.length && (
        <section>
          <h5 className={HEADING}>{translate('expert.skills')}</h5>
          {market.skills.map((skill) => (
            <p key={skill.name} className="text-sm leading-[22px]"><b className="font-medium">{skill.name}</b>{'\u3000'}<span className="text-[var(--foreground-muted)]">{skill.description}</span></p>
          ))}
        </section>
      )}
      <FullText expert={expert} />
    </MarketDetailCard>
  );
}

function ExpertActions({ expert, closed, update, busy, published, installLabel, onUse, onForge, onRun, onPublished }: {
  expert: Expert;
  closed: string | null | undefined;
  update: string | null | undefined;
  busy: boolean;
  published: boolean;
  installLabel?: string;
  onUse?: (expert: Expert) => void;
  onForge?: () => void;
  onRun: (work: Promise<void>, failed: 'expert.installFailed' | 'expert.updateFailed') => void;
  onPublished: () => void;
}) {
  const { translate } = useSessionMessages();
  return (
    <>
      {closed && <MarketClosedNote text={closed} />}
      {onUse && !closed && <Button type="button" disabled={busy} data-testid="expert-market-use" onClick={() => onUse(expert)}>{translate('expert.use')}</Button>}
      {installLabel && !closed && expert.marketId && !isInstalled(expert) && (
        <Button type="button" variant="outline" disabled={busy} data-testid="expert-market-install"
          onClick={() => onRun(installExpert(expert.marketId!), 'expert.installFailed')}>{installLabel}</Button>
      )}
      {update && (
        <Button type="button" variant="outline" disabled={busy} data-testid="expert-market-update" onClick={() => onRun(installExpert(expert.marketId!), 'expert.updateFailed')}>
          {translate('apps.updateTo', { version: update })}
        </Button>
      )}
      {onForge && <Button type="button" variant="outline" data-testid="expert-market-forge-with" onClick={onForge}>{translate(expert.mine ? 'forge.update' : 'forge.with')}</Button>}
      {expert.mine && (
        <Button type="button" variant="outline" data-testid="expert-market-publish"
          onClick={() => void copyTextWithFeedback(translate('expert.publishPrompt', { name: expert.name, id: expert.id })).then(onPublished, () => undefined)}>
          {translate(published ? 'expert.publishCopied' : 'expert.publish')}
        </Button>
      )}
    </>
  );
}

function WhatsNew({ version, text }: { version: string; text: string | null }) {
  const { translate } = useSessionMessages();
  return (
    <section className="rounded-2xl border border-border px-4 py-3 text-sm" data-testid="expert-market-whats-new">
      <h5 className={HEADING}>{translate('expert.whatsNew', { version })}</h5>
      {text && <p className="mb-1 whitespace-pre-line leading-[22px]">{text}</p>}
      <p className="text-[var(--foreground-muted)]">{translate('expert.updateReaches')}</p>
    </section>
  );
}

/** What an agent carrying it is told, word for word: the installed version's, or the market's of one not installed. Read when asked for. */
function FullText({ expert }: { expert: Expert }) {
  const { translate } = useSessionMessages();
  const [open, setOpen] = useState(false);
  const reading = useReplica(expertBody, open ? [expert.id, expert.installedVersion ?? expert.market?.version ?? ''] : null);
  const text = valueOf(reading);
  return (
    <section>
      <h5 className={HEADING}>{translate('expert.fullText')}</h5>
      <Button type="button" variant="outline" size="sm" aria-expanded={open} data-testid="expert-market-full-text" onClick={() => setOpen(!open)}>
        {translate(open ? 'expert.hideFullText' : 'expert.showFullText')}
      </Button>
      {open && (text !== undefined
        ? <div className="mt-3 whitespace-pre-wrap rounded-xl bg-row-hover px-4 py-3 text-[length:var(--font-body)] leading-[22px]" data-testid="expert-market-text">{text}</div>
        : reading.state === 'error'
          ? <p className="mk-status" role="alert">{translate('apps.expertsUnavailable')}<Button type="button" variant="ghost" size="sm" onClick={retryOf(reading)}>{translate('apps.retry')}</Button></p>
          : <div className="mt-3"><ShelfSkeleton more label={translate('apps.loading')} /></div>)}
    </section>
  );
}
