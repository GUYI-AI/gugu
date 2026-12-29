import { expect, it, vi } from 'vitest';

const data = vi.hoisted(() => ({ account: 'a' as string | null }));
vi.mock('@main/db/session-data-dir', () => ({ sessionDataOfAnotherAccount: (id: string) => id !== data.account }));
vi.mock('./view-state-service', () => ({ viewStateService: { getAll: async () => ({ kept: 1 }) } }));
import { onAnotherAccountShown, viewStateController } from './controller';

it('gives the entries to the account whose data is open, and has the change looked at for any other', async () => {
  const shown = vi.fn();
  onAnotherAccountShown(shown);
  expect(await viewStateController.getAll('a')).toEqual({ kept: 1 });
  expect(shown).not.toHaveBeenCalled();
  for (const account of ['a', null]) {
    data.account = account;
    expect(await viewStateController.getAll('b')).toBeNull();
  }
  expect(shown).toHaveBeenCalledTimes(2);
});
