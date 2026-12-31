import { beforeEach, expect, it, vi } from 'vitest';
import { firstRunOpen, MarketClosed, requireMarketOpen } from './market-access';

const host = vi.hoisted(() => ({ token: null as string | null, edition: {} as { marketAccess?: (token: string) => Promise<{ install: boolean; firstRun: boolean }> } }));
vi.mock('@gugu/edition/main', () => ({ edition: host.edition }));
vi.mock('../session-extension-services', () => ({ currentAccountAccessToken: async () => host.token }));
beforeEach(() => { host.token = 'fixture'; delete host.edition.marketAccess; });

it('leaves the market open where nothing closes it, and for nobody signed in', async () => {
  await requireMarketOpen();
  expect(await firstRunOpen()).toBe(true);
  host.edition.marketAccess = vi.fn(async () => ({ install: false, firstRun: false }));
  host.token = null;
  await requireMarketOpen();
  expect(host.edition.marketAccess).not.toHaveBeenCalled();
});

it('asks each time, refuses while closed, and installs nothing when it cannot ask', async () => {
  const ask = vi.fn(async () => ({ install: false, firstRun: false }));
  host.edition.marketAccess = ask;
  await expect(requireMarketOpen()).rejects.toBeInstanceOf(MarketClosed);
  expect(await firstRunOpen()).toBe(false);
  ask.mockResolvedValueOnce({ install: true, firstRun: false });
  await requireMarketOpen();
  ask.mockRejectedValueOnce(new Error('offline'));
  await expect(requireMarketOpen()).rejects.toThrow('offline');
});
