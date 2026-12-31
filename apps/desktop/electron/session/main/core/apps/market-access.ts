import { edition } from '@gugu/edition/main';
import { currentAccountAccessToken } from '../session-extension-services';

export class MarketClosed extends Error {
  constructor() {
    super('This account installs from its own shelf only, not from the market');
  }
}

/** Asked of the server each time, since a person can change it while this runs. One that cannot be asked installs nothing. */
async function access() {
  if (!edition.marketAccess) return { install: true, firstRun: true };
  const token = await currentAccountAccessToken();
  return token ? edition.marketAccess(token) : { install: true, firstRun: true };
}

/** Before something not installed here yet comes from the market. */
export async function requireMarketOpen(): Promise<void> {
  if (!(await access()).install) throw new MarketClosed();
}

export const firstRunOpen = async (): Promise<boolean> => (await access()).firstRun;
