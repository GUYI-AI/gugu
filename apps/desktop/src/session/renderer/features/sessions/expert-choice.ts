import { observable, runInAction } from 'mobx';
import { isInstalled, type Expert } from '@/lib/experts';
import { messageForUser } from '@/lib/userFacingError';
import { installExpert } from '@renderer/features/apps/market-experts';
import { toast } from '@renderer/lib/hooks/use-toast';
import { translateSessionMessage } from '@renderer/localization/locale-store';
import { log } from '@renderer/utils/logger';

/**
 * The expert or team a new-agent composer will create with, by the composer's draft key. Kept beside the draft (not in
 * the composer's own state) so the market's 「用这个专家」 can set it for the composer that opened the market, and a
 * private page's team choice moves with its draft into the group made for the team.
 */
const choices = observable.map<string, Expert>();
/** The composer that opened the market (its 「去市场找更多」): where the market's choice goes, and how to go back to it. */
type MarketComposer = { draftKey: string; reopen: () => void };
let marketOpenedFor: MarketComposer | null = null;

export const expertChoices = {
  get: (draftKey: string): Expert | null => choices.get(draftKey) ?? null,
  set: (draftKey: string, expert: Expert | null) => runInAction(() => {
    if (expert) choices.set(draftKey, expert);
    else choices.delete(draftKey);
  }),
  move: (from: string, to: string) => runInAction(() => {
    const expert = choices.get(from);
    choices.delete(from);
    if (expert) choices.set(to, expert);
  }),
  /** The account's page went away: an expert picked under it may not be the next one's to use. */
  clear: () => {
    marketOpenedFor = null;
    runInAction(() => choices.clear());
  },
  openedMarketFrom: (composer: MarketComposer) => { marketOpenedFor = composer; },
  /** The composer the market answers to, once: the next market opened from elsewhere answers to the new-agent page. */
  takeMarketComposer: (): MarketComposer | null => {
    const composer = marketOpenedFor;
    marketOpenedFor = null;
    return composer;
  },
};

/**
 * A person picks an expert (or none) for that composer, in its menu or in the market. An agent carries an expert of the
 * account's, so one still only in the market is installed on the way; the composer waits for it before it sends.
 */
export function pickExpert(draftKey: string, expert: Expert | null): void {
  expertChoices.set(draftKey, expert);
  if (!expert?.marketId || isInstalled(expert)) return;
  void installExpert(expert.marketId).catch((error: unknown) => {
    log.error('[expert-choice] a market expert was not installed', { expert: expert.id, error });
    if (expertChoices.get(draftKey)?.id === expert.id) expertChoices.set(draftKey, null);
    toast({ title: translateSessionMessage('expert.installFailed'), description: messageForUser(error), tier: 'error' });
  });
}
