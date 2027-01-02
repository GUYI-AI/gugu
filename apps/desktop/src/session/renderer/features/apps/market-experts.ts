import { useMemo } from 'react';
import { HERE_HOST } from '@/components/appSlot/hereHost';
import { useMarketShelf } from '@/components/appSlot/marketShelf';
import { expertCatalog, expertMatches, isInstalled, localizedCatalog, usedFirst, withMarket, type Expert, type ExpertCatalog } from '@/lib/experts';
import { replica, useReplica, valueOf, type Reading } from '@/lib/replica';
import { useSessionMessages } from '@renderer/localization/use-session-messages';
import { marketExpertCopy, type MarketExpert } from '@shared/extensions/market-experts';
import { appsApiOf, PHONE_HOST, phoneStore, unwrap, type PhoneStore } from './apps-api';
import { MARKET } from './market-replicas';

type ExpertMarketApi = Pick<PhoneStore, 'marketExperts' | 'marketExpert'>;

/** This device's reader of the market. The web has none (the download site answers no page): it shows the account's experts. */
function api(): ExpertMarketApi | null {
  if (!HERE_HOST) return null;
  return HERE_HOST === PHONE_HOST
    ? { marketExperts: phoneStore('marketExperts'), marketExpert: phoneStore('marketExpert') }
    : appsApiOf(HERE_HOST);
}

/** The experts in the market's index, as the App market's catalog is read (`marketChanged` reads them again with it). */
const marketExperts = replica({
  name: 'marketExperts',
  tags: [MARKET],
  scope: 'device',
  read: async (_owner: string, _hostKey: string): Promise<MarketExpert[]> => {
    const market = api();
    return market ? unwrap(await market.marketExperts(), 'The expert market') : [];
  },
  fresh: 60_000,
});

/** How many accounts installed each App and expert, as the backend rounds it (`chat.market_install_counts`). */
export const marketInstallCounts = replica({
  name: 'marketInstallCounts',
  scope: 'account',
  read: async (): Promise<Map<string, number>> => {
    const { chatDb } = await import('@/lib/supabase');
    const { data, error } = await chatDb.rpc('market_install_counts');
    if (error) throw error;
    // Under ten there is nothing to show or sort by yet.
    return new Map(((data ?? []) as { app_id: string; installs: number }[]).filter(({ installs }) => installs >= 10).map(({ app_id, installs }) => [app_id, installs]));
  },
  fresh: 60_000,
});
/** An expert's name in the market's install counts and ranking, beside the Apps' ids. */
export const expertInstallKey = (marketId: string) => `expert:${marketId}`;

export type ExpertMarketReading = {
  /** The account's experts and the market's; undefined until the account's were read. */
  catalog: ExpertCatalog | undefined;
  account: Reading<ExpertCatalog>;
  market: Reading<MarketExpert[]>;
};

/** The catalog a person picks from, in their UI language. The market unread or unreachable leaves the account's own. */
export function useExpertMarket(): ExpertMarketReading {
  const { locale } = useSessionMessages();
  const account = useReplica(expertCatalog, []);
  const market = useReplica(marketExperts, [HERE_HOST ?? 'web']);
  const own = valueOf(account), offered = valueOf(market);
  const catalog = useMemo(() => own && localizedCatalog(withMarket(own, offered ?? []), locale), [own, offered, locale]);
  return { catalog, account, market };
}

export function useExpertCatalog(): ExpertCatalog | undefined {
  return useExpertMarket().catalog;
}

/** The same localized, recently used first list in the desktop menu and phone sheet. */
export function useExpertPickerList(query: string) {
  const reading = useExpertMarket();
  const { catalog } = reading;
  // An account that installs from its own shelf only picks among what it has.
  const closed = !!useMarketShelf()?.only;
  const { translate } = useSessionMessages();
  const categoryLabel = (category: Expert['category']) => translate(`expert.category.${category}` as 'expert.category.engineering');
  const rows = useMemo(() => {
    if (!catalog) return [];
    return usedFirst(catalog, catalog.experts.filter((expert) => (!closed || isInstalled(expert)) && expertMatches(expert, query, categoryLabel)));
  }, [catalog, query, translate, closed]);
  return { ...reading, rows };
}

/** The market's version of an expert, whole. */
async function marketExpertDocument(marketId: string) {
  const market = api();
  if (!market) throw new Error('This device does not read the market');
  return unwrap(await market.marketExpert({ id: marketId }), 'The expert');
}

/** The market's experts as they are now (the extra shelf's picker). */
export const offeredExperts = (): Promise<MarketExpert[]> => marketExperts.fetch(HERE_HOST ?? 'web');

/** One expert whole, as `identity.install_market_expert` takes it: the market's, or the account's own. */
export async function expertFile(id: string, own: boolean): Promise<ReturnType<typeof marketExpertCopy>> {
  if (!own) return marketExpertCopy(await marketExpertDocument(id));
  const { identityDb } = await import('@/lib/supabase');
  const { data, error } = await identityDb.from('experts').select('name,profession,category,description,tags,quick_prompts,summary,avatar,body').eq('id', id).single();
  if (error) throw error;
  const { quick_prompts: quickPrompts, summary, avatar, ...expert } = data as Record<string, unknown>;
  return { ...expert, quickPrompts, ...(summary ? { summary } : {}), ...(avatar ? { avatar } : {}), localized: {}, skills: [] } as unknown as ReturnType<typeof marketExpertCopy>;
}

/** Installs the market's expert, or replaces the account's copy with the version there now. Every agent carrying it follows. */
export async function installExpert(marketId: string): Promise<void> {
  const document = await marketExpertDocument(marketId);
  const { identityDb } = await import('@/lib/supabase');
  const { error } = await identityDb.rpc('install_market_expert', { p_market_id: marketId, p_version: document.version, p_expert: marketExpertCopy(document) });
  if (error) throw error;
  await expertCatalog.refresh();
}

/** Out of the account's list. The agents carrying it keep it. */
export async function removeExpert(expert: Expert): Promise<void> {
  const { identityDb } = await import('@/lib/supabase');
  const { error } = await identityDb.rpc('remove_expert', { p_expert_id: expert.id });
  if (error) throw error;
  await expertCatalog.refresh();
}

/** What an agent carrying it is told, by the expert's address (`market:<id>` for the market's text) and version. */
export const expertBody = replica({
  name: 'expertBody',
  scope: 'account',
  read: async (_owner: string, id: string, _version: string): Promise<string> => {
    if (id.startsWith('market:')) return (await marketExpertDocument(id.slice('market:'.length))).body;
    const { identityDb } = await import('@/lib/supabase');
    const { data, error } = await identityDb.from('experts').select('body').eq('id', id).single();
    if (error) throw error;
    return (data as { body: string }).body;
  },
  fresh: 60_000,
});
