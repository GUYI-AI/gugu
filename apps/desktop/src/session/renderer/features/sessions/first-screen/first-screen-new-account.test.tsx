// @vitest-environment jsdom
// Who is shown the first screen: an account of the last 30 days that never had an agent, once every list is read. Nobody else.
import { observer } from 'mobx-react-lite';
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import type { DeviceSessions } from '@renderer/lib/remote-sessions/session-directory';

(globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

type Row = { device_id: string; is_online: boolean; capabilities: object; session_digest?: unknown[] };
const state = vi.hoisted(() => ({
  devices: [] as unknown[],
  live: {} as Record<string, unknown>,
  ever: vi.fn<() => Promise<boolean>>(),
}));
vi.mock('@/platform', () => ({ platform: { kind: 'electron' } }));
vi.mock('@/lib/identityReadAdapter', () => ({ readEverOwnedAgent: state.ever, readOwnedDisplayIdentities: vi.fn() }));
vi.mock('@/lib/imRepository', () => ({ openedImRepository: vi.fn() }));
vi.mock('@/lib/shellIdentity', () => ({ useShellIdentity: () => ({ retiredAssistantState: 'found', retiredAssistant: { id: 'assistant' } }) }));
vi.mock('@/store/thisDevice', () => ({ useThisDeviceId: () => 'here' }));
vi.mock('@renderer/lib/remote-sessions/session-directory', async (original) => ({
  ...(await original<object>()), useDirectoryDevices: () => state.devices, useLiveDeviceSessions: () => state.live,
}));
vi.mock('@renderer/localization/use-session-messages', () => ({ useSessionMessages: () => ({ locale: 'en-US', translate: (key: string) => key }) }));
vi.mock('@renderer/lib/hooks/use-toast', () => ({ toast: vi.fn() }));
vi.mock('./open-first-screen-card', () => ({ openFirstScreenCard: vi.fn() }));
vi.mock('./resume-projects-replica', async () => {
  const { replica } = await import('@/lib/replica');
  return { resumeProjectsOfThisComputer: replica({ name: 'test-projects', scope: 'device', read: async () => ({ projects: [], pending: 0 }) }) };
});

const { queryClient, readToldAgain } = await import('@/lib/replica');
const { publishRendererSession } = await import('@/lib/sessionPublication');
const { placeOwnedAgents } = await import('@/lib/ownedAgents');
const { useFirstScreen } = await import('./use-first-screen');

let first: ReturnType<typeof useFirstScreen>;
const Page = observer(function Page() { first = useFirstScreen({ enabled: true, draftKey: 'new-session' }); return null; });
let root: Root | null = null;
const open = () => act(async () => { root = createRoot(document.createElement('div')); root.render(<Page />); });
const leave = () => act(async () => { root?.unmount(); root = null; });
const face = () => (first === null ? 'usual' : first === 'pending' ? 'pending' : 'cards');
/** The page shows this face once the account's read, and the projects' it starts, have answered and are drawn. */
const shows = async (expected: ReturnType<typeof face>) => {
  const turn = () => act(async () => { await new Promise((resolve) => setTimeout(resolve, 1)); });
  for (let turns = 0; turns < 3; turns += 1) await turn();
  await vi.waitFor(async () => { await turn(); expect(queryClient.isFetching()).toBe(0); expect(face()).toBe(expected); });
};

const signIn = (days: number | null) => publishRendererSession('SIGNED_IN', { user: { id: 'me', created_at: days === null ? undefined : new Date(Date.now() - days * 24 * 3600_000).toISOString() } } as never);
const device = (id: string, more: Partial<Row> = {}): Row => ({ device_id: id, is_online: true, capabilities: {}, session_digest: [], ...more });
const list = (more: Partial<DeviceSessions> = {}) => ({ projects: [], sessions: [], cached: false, loading: false, error: null, ...more });
const task = (agent: { userId: string } | null) => ({ conversationId: 'task', agent }) as unknown as DeviceSessions['sessions'][number];

beforeEach(() => {
  state.devices = [device('here')];
  state.live = { here: list() };
  state.ever.mockReset().mockResolvedValue(false);
  signIn(1);
});
afterEach(async () => { await leave(); publishRendererSession('SIGNED_OUT', null); });

it('a new account: the cards', async () => {
  await open();
  await shows('cards');
});

it('every agent archived or removed: the usual face', async () => {
  state.ever.mockResolvedValue(true);
  await open();
  await shows('usual');
});

it('an agent made, then archived, since the account was found new: the usual face', async () => {
  await open();
  await leave();
  placeOwnedAgents('me', ['a'], [{ id: 'a', type: 'agent', owner_user_id: 'me', session_archived_at: '2026-01-01' } as never]);
  await open();
  await shows('usual');
  expect(state.ever).toHaveBeenCalledTimes(1);
});

it.each([['signed up 31 days ago', 31], ['whose sign-up time is not known', null]])('no agent ever, but %s: the usual face, and nothing is asked', async (_who, days) => {
  signIn(days);
  await open();
  await shows('usual');
  expect(state.ever).not.toHaveBeenCalled();
});

it('an agent made and removed while this device slept, of which only the removal is told: the usual face', async () => {
  await open();
  await shows('cards');
  state.ever.mockResolvedValue(true);
  placeOwnedAgents('me', ['a'], []);
  await shows('usual');
});

it('only imported tasks, which have no agent: the usual face, and nothing is asked', async () => {
  state.live = { here: list({ sessions: [task(null)] }) };
  await open();
  await shows('usual');
  expect(state.ever).not.toHaveBeenCalled();
});

it('no network, the tasks on another computer: the usual face', async () => {
  state.devices = [device('here', { session_digest: undefined }), device('office', { is_online: false, session_digest: undefined })];
  state.ever.mockRejectedValue(new Error('Failed to fetch'));
  await open();
  await shows('usual');
});

it('a new account opened with no network: the usual face, and the cards on the same page once the network is back', async () => {
  state.ever.mockRejectedValueOnce(new Error('Failed to fetch'));
  await open();
  await shows('usual');
  await act(() => readToldAgain(undefined)); // what the link does when it is back
  await shows('cards');
});

it('another computer that is off: read once its own list is there', async () => {
  state.devices = [device('here'), device('office', { is_online: false, session_digest: undefined })];
  await open();
  await shows('pending');
  await leave();
  state.devices = [device('here'), device('office', { is_online: false })];
  await open();
  await shows('cards');
});

it('while this computer is still reading its list: neither face', async () => {
  state.live = { here: list({ cached: true, loading: true }) };
  await open();
  await shows('pending');
});

it('a list of this computer that cannot be read: the usual face', async () => {
  state.live = { here: list({ cached: true, error: 'refused' }) };
  await open();
  await shows('usual');
});
