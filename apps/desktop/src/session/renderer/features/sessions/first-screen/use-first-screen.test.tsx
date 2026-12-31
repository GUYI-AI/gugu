// @vitest-environment jsdom
// Each step is told when it happens under this page, not because of what the page finds when it opens.
import { runInAction } from 'mobx';
import { observer } from 'mobx-react-lite';
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';

(globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const mocks = vi.hoisted(() => ({ report: vi.fn(), noSessions: true as boolean | null, open: vi.fn(async () => true), projects: [] as unknown[], toast: vi.fn() }));
vi.mock('@/lib/diagnostics/productEvents', () => ({ reportProductEvent: mocks.report }));
vi.mock('@/platform', () => ({ platform: { kind: 'electron' } }));
vi.mock('@/lib/replica', () => ({ useReplica: () => ({ state: 'value', value: { projects: mocks.projects, pending: 0 } }), valueOf: (reading: { value: unknown }) => reading.value }));
vi.mock('@/lib/ownedAgents', () => ({ useNewAccount: (listEmpty: boolean | null) => listEmpty }));
vi.mock('@/lib/shellIdentity', () => ({ useShellIdentity: () => null }));
vi.mock('@gugu/core/shared/retiredAssistant', () => ({ retiredAssistantIdOf: () => null }));
vi.mock('@/store/thisDevice', () => ({ useThisDeviceId: () => 'this-computer' }));
vi.mock('@renderer/features/sidebar/sidebar-one-list-empty-rule', () => ({ listHasNoSessions: () => mocks.noSessions }));
vi.mock('@renderer/lib/remote-sessions/session-directory', () => ({ useDirectoryDevices: () => [], useLiveDeviceSessions: () => ({}) }));
vi.mock('@renderer/localization/use-session-messages', () => ({ useSessionMessages: () => ({ locale: 'en-US', translate: (key: string) => key }) }));
vi.mock('@renderer/lib/hooks/use-toast', () => ({ toast: mocks.toast }));
vi.mock('./open-first-screen-card', () => ({ openFirstScreenCard: mocks.open }));
vi.mock('./resume-projects-replica', () => ({ resumeProjectsOfThisComputer: {} }));

const { useFirstScreen } = await import('./use-first-screen');
const { composerDrafts } = await import('../composer-drafts');

const KEY = 'new-session';
let first: ReturnType<typeof useFirstScreen>;
const Page = observer(function Page() { first = useFirstScreen({ enabled: true, draftKey: KEY }); return null; });
let root: Root | null = null;
const open = () => act(async () => { root = createRoot(document.createElement('div')); root.render(<Page />); });
const leave = () => act(async () => { root?.unmount(); root = null; });
const type = (text: string) => act(async () => runInAction(() => composerDrafts.forKey(KEY).setPrompt(text)));
const steps = () => mocks.report.mock.calls.map(([event]) => (event as { step: string }).step);

beforeEach(() => { mocks.report.mockClear(); mocks.noSessions = true; mocks.projects = []; composerDrafts.discard(KEY); });
afterEach(leave);

it('tells seeing the cards, typing and sending as they happen, never the words', async () => {
  await open();
  expect(steps()).toEqual(['home']);
  await type('my own private words');
  await type('my own private words, longer');
  await act(async () => runInAction(() => composerDrafts.forKey(KEY).setCreating(true)));
  expect(steps()).toEqual(['home', 'typed', 'send']);
  expect(JSON.stringify(mocks.report.mock.calls)).not.toContain('private');
  await act(async () => runInAction(() => composerDrafts.forKey(KEY).setCreating(false)));
});

it('does not take words already in the box when the page opens again for typing', async () => {
  await open();
  await type('words');
  await leave();
  mocks.report.mockClear();
  await open();
  expect(steps()).toEqual(['home']); // main tells it once in a run
});

it('tells which example was pressed, and of a project only that it was one', async () => {
  mocks.projects = [{ directory: '/Users/someone/secret-plan', name: 'secret-plan', session: {} }];
  await open();
  const cards = first as Exclude<typeof first, null | 'pending'>;
  await act(async () => cards.pick(cards.cards[0]!));
  await act(async () => cards.pick(cards.cards[1]!));
  expect(steps()).toEqual(['home', 'card_project', 'card_sales']);
  expect(JSON.stringify(mocks.report.mock.calls)).not.toContain('secret');
});

it.each([null, false])('tells nothing where the cards are not drawn (no agent yet: %s)', async (noSessions) => {
  mocks.noSessions = noSessions;
  await open();
  await type('words');
  expect(steps()).toEqual([]);
});

it('says why a project did not open in words, not in the import code', async () => {
  mocks.open.mockRejectedValueOnce(new Error("Error invoking remote method 'sessionImport.importLocalSession': Error: codex-import-history-conflict:rollout-1.jsonl"));
  await open();
  const cards = first as Exclude<typeof first, null | 'pending'>;
  await act(async () => cards.pick(cards.cards[0]!));
  expect(mocks.toast).toHaveBeenCalledWith(expect.objectContaining({ description: 'sessionImport.error.codexHistoryConflict' }));
});
