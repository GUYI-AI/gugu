import { observable, runInAction } from 'mobx';
import type { Expert } from '@/lib/experts';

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
