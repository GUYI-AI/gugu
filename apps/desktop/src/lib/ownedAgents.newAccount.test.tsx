// @vitest-environment jsdom
// Who is taken for new: an account of the last 30 days whose list is empty and that never had an agent. Nobody else.
import { observer } from 'mobx-react-lite';
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';

(globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const state = vi.hoisted(() => ({ ever: vi.fn<() => Promise<boolean>>() }));
vi.mock('@/lib/identityReadAdapter', () => ({ readEverOwnedAgent: state.ever, readOwnedDisplayIdentities: vi.fn() }));
vi.mock('@/lib/imRepository', () => ({ openedImRepository: vi.fn() }));

const { queryClient, readToldAgain } = await import('@/lib/replica');
const { publishRendererSession } = await import('@/lib/sessionPublication');
const { placeOwnedAgents, useNewAccount } = await import('@/lib/ownedAgents');

let found: boolean | null;
const Page = observer(function Page({ listEmpty }: { listEmpty: boolean | null }) { found = useNewAccount(listEmpty); return null; });
let root: Root | null = null;
const open = (listEmpty: boolean | null = true) => act(async () => { root = createRoot(document.createElement('div')); root.render(<Page listEmpty={listEmpty} />); });
const leave = () => act(async () => { root?.unmount(); root = null; });
/** The account's read has answered and the answer is drawn. */
const shows = async (expected: boolean | null) => {
  const turn = () => act(async () => { await new Promise((resolve) => setTimeout(resolve, 1)); });
  for (let turns = 0; turns < 3; turns += 1) await turn();
  await vi.waitFor(async () => { await turn(); expect(queryClient.isFetching()).toBe(0); expect(found).toBe(expected); });
};
const signIn = (days: number | null) => publishRendererSession('SIGNED_IN', { user: { id: 'me', created_at: days === null ? undefined : new Date(Date.now() - days * 24 * 3600_000).toISOString() } } as never);

beforeEach(() => {
  state.ever.mockReset().mockResolvedValue(false);
  signIn(1);
});
afterEach(async () => { await leave(); publishRendererSession('SIGNED_OUT', null); });

it('a new account with nothing in its list: new', async () => {
  await open();
  await shows(true);
});

it('while the list is still being read: not known', async () => {
  await open(null);
  await shows(null);
});

it('every agent archived or removed: not new', async () => {
  state.ever.mockResolvedValue(true);
  await open();
  await shows(false);
});

it('an agent made, then archived, since the account was found new: not new', async () => {
  await open();
  await leave();
  placeOwnedAgents('me', ['a'], [{ id: 'a', type: 'agent', owner_user_id: 'me', session_archived_at: '2026-01-01' } as never]);
  await open();
  await shows(false);
  expect(state.ever).toHaveBeenCalledTimes(1);
});

it.each([['signed up 31 days ago', 31], ['whose sign-up time is not known', null]])('no agent ever, but %s: not new, and nothing is asked', async (_who, days) => {
  signIn(days);
  await open();
  await shows(false);
  expect(state.ever).not.toHaveBeenCalled();
});

it('an agent made and removed while this device slept, of which only the removal is told: not new', async () => {
  await open();
  await shows(true);
  state.ever.mockResolvedValue(true);
  placeOwnedAgents('me', ['a'], []);
  await shows(false);
});

it('opened with no network: not new, and new on the same page once the network is back', async () => {
  state.ever.mockRejectedValueOnce(new Error('Failed to fetch'));
  await open();
  await shows(false);
  await act(() => readToldAgain(undefined)); // what the link does when it is back
  await shows(true);
});
