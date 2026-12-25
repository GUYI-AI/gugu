// @vitest-environment jsdom
import { beforeEach, expect, it, vi } from 'vitest';
import type { Expert } from '@/lib/experts';

const install = vi.hoisted(() => vi.fn<(marketId: string) => Promise<void>>());
const toast = vi.hoisted(() => vi.fn());
vi.mock('@renderer/features/apps/market-experts', () => ({ installExpert: install }));
vi.mock('@renderer/lib/hooks/use-toast', () => ({ toast }));
const { expertChoices, pickExpert } = await import('./expert-choice');

const expert = (id: string, marketId: string | null, installedVersion: string | null): Expert => ({
  id, kind: 'expert', name: id, profession: 'Role', category: 'engineering', description: '', tags: [], quickPrompts: [], summary: null, avatar: null,
  teamLeadId: null, teamMemberIds: [], mine: !marketId, marketId, installedVersion, market: null, localized: {},
});
beforeEach(() => { install.mockReset().mockResolvedValue(); toast.mockClear(); expertChoices.clear(); });

it('picking one that is only in the market installs it; the account\'s own and a copy, whatever its version, are used as they are', () => {
  pickExpert('draft', expert('own', null, null));
  pickExpert('draft', expert('copy', 'reviewer', '1.0.0'));
  expect(install).not.toHaveBeenCalled();
  pickExpert('draft', expert('market:reviewer', 'reviewer', null));
  expect(install.mock.calls).toEqual([['reviewer']]);
  expect(expertChoices.get('draft')?.id).toBe('market:reviewer');
});

it('an install that fails says so and takes that choice back, not one made since', async () => {
  install.mockRejectedValue(new Error('offline'));
  pickExpert('draft', expert('market:reviewer', 'reviewer', null));
  await vi.waitFor(() => expect(toast).toHaveBeenCalledTimes(1));
  expect(expertChoices.get('draft')).toBeNull();
  pickExpert('draft', expert('market:reviewer', 'reviewer', null));
  pickExpert('draft', expert('own', null, null));
  await vi.waitFor(() => expect(toast).toHaveBeenCalledTimes(2));
  expect(expertChoices.get('draft')?.id).toBe('own');
});
