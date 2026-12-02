// @vitest-environment jsdom
// #2548 the sample project (#709) open: the inner column draws the sample itself from its bundled content. Head row =
// cover, name, 「示例」, no new-agent pen (no project to send one to until the first message turns it into one, #2569), 「…」 holding only the row menu's remove; 智能体 lists exactly the
// content's agent (clicking it = clicking the Agent card); 话题 is empty. Removing the sample takes the column with it.
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { observable, runInAction } from 'mobx';
import { observer } from 'mobx-react-lite';
import { InitialResizeObserver } from '../../../../../../../tests/support/initialResizeObserver';
import { unread } from '../../../../../../../tests/support/testHarness';

(globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const io = vi.hoisted(() => ({ rows: new Map<string, Record<string, unknown>>(), failWrite: false, toast: vi.fn() }));
// Observable like the app's stores, so the observers redraw when they change.
type Live = {
  navigation: { currentViewId: string; pageViewId: string; viewParamsStore: Record<string, unknown> };
  screen: { focusedBlockId: string | null; blocks: Map<string, { kind: string; chatId?: string }> };
};
const state = vi.hoisted(() => ({ live: null as unknown as Live }));

vi.mock('@/lib/supabase', async () => {
  const { versionedSettingsClient } = await import('../../../../../../../tests/support/versionedSettingsTestDouble');
  return { identityDb: versionedSettingsClient(io) };
});
vi.mock('@/lib/shellIdentity', async (original) => ({ ...(await original<object>()), useShellIdentity: () => ({ ownerId: 'u', ownerName: 'Ana', ownerAvatar: null }) }));
vi.mock('@renderer/lib/hooks/use-toast', () => ({ toast: io.toast }));
vi.mock('@renderer/localization/use-session-messages', () => ({
  useSessionMessages: () => ({
    locale: 'zh-CN',
    translate: (key: string, params?: Record<string, unknown>) => (params ? `${key}:${Object.values(params).join(',')}` : key),
  }),
}));
vi.mock('@renderer/lib/layout/layout-provider', async (original) => ({
  ...(await original<object>()),
  useWorkspaceLayoutContext: () => ({ isLeftOpen: true }),
}));
vi.mock('@renderer/lib/stores/app-state', () => ({
  appState: { get navigation() { return state.live.navigation; } },
  sidebarStore: {
    placement: { nodeById: new Map() },
    sidebarProjects: [],
    projectMembersOf: (row: string) => [row],
    rowProjectIdOf: (id: string) => id,
    remoteSession: () => null,
    expandedSessionIds: new Set<string>(),
    idleExpandedProjectIds: new Set<string>(),
  },
}));
// Modules app-state's construction loads read the singleton through app-state-ref: route it to the stand-in above.
vi.mock('@renderer/lib/stores/app-state-ref', async () => {
  const actual = await import('@renderer/lib/stores/app-state');
  return { appState: actual.appState, sidebarStore: actual.sidebarStore, bindAppState: () => {} };
});
vi.mock('@renderer/app/screen-layout', () => ({
  screenLayout: {
    get focusedBlockId() { return state.live.screen.focusedBlockId; },
    get blocks() { return state.live.screen.blocks; },
  },
}));
vi.mock('@renderer/app/screen-layout-actions', () => ({ forgetSampleProjectOnScreen: vi.fn() }));
// The chat column's own wiring (inner-sidebar.test.tsx covers it).
vi.mock('@renderer/features/sessions/stores/session-agent-bindings', () => ({ sessionAgentBindings: { bindingFor: () => undefined } }));
vi.mock('@renderer/features/projects/stores/account-projects-store', () => ({
  accountProjectsStore: { projects: [], projectOfLocal: () => undefined, membersOf: () => [], representativeOf: () => undefined },
}));
vi.mock('@renderer/features/chats/open-chat', () => ({ openChatOnScreen: vi.fn() }));
vi.mock('@renderer/features/chats/chat-tabs/chat-layouts', () => ({ openInfoTab: vi.fn() }));
vi.mock('@renderer/features/projects/project-session-entry', () => ({ prepareProjectSession: vi.fn() }));
vi.mock('./sidebar-session-title', () => ({ SidebarSessionTitle: ({ title }: { title: string }) => <span data-row-title="">{title}</span> }));
// The sample block around the pane, without its tab strip, transcript and file preview (unchanged, drawn elsewhere).
vi.mock('@renderer/features/tabs/tab-bar', () => ({ TabStripShell: () => null }));
vi.mock('@renderer/features/tabs/tab-bar/tab-chip', () => ({ TabChip: () => null, TabSlot: () => null }));
vi.mock('@renderer/features/sessions/titlebar-actions', () => ({ TabBarActionRow: () => null }));
vi.mock('@/components/chat/MessageFilePreviewPanel', () => ({ MessageFilePreviewPanel: () => <aside data-file-pane="" /> }));
// #2569 the block's footer is the new-task composer (its own tests: sample-composer.test.tsx).
vi.mock('@renderer/features/sample-project/sample-composer', () => ({
  SampleComposer: ({ ownerId }: { ownerId: string }) => <div data-sample-composer={ownerId} />,
}));
vi.mock('@renderer/features/sample-project/sample-project-transcript', async (original) => ({
  ...(await original<object>()),
  SampleProjectTranscript: ({ onOpenSession }: { onOpenSession: () => void }) => <button type="button" data-agent-card="" onClick={onOpenSession} />,
}));
vi.mock('@renderer/features/sample-project/sample-session-pane', () => ({
  SampleSessionPane: ({ onClose }: { onClose: () => void }) => <aside data-sample-task-pane=""><button type="button" data-close-pane="" onClick={onClose} /></aside>,
}));

state.live = observable(
  {
    navigation: { currentViewId: 'screen', pageViewId: 'screen', viewParamsStore: {} as Record<string, unknown> },
    screen: { focusedBlockId: 'sample-block' as string | null, blocks: new Map<string, { kind: string; chatId?: string }>() },
  },
  undefined,
  { deep: true }
);
const { publishChatSummaries } = await import('@/lib/chatSummariesBridge');
const { innerSidebarChat, innerSidebarShownFor } = await import('./inner-sidebar');
const { BlockHomeColumn, homeColumnAway } = await import('./home-column');
const { sidebarFolds } = await import('./sidebar-folds');
const { SampleProjectBlock } = await import('@renderer/features/sample-project/sample-project-block');
const { openSamplePane } = await import('@renderer/features/sample-project/sample-project-view');
const { SAMPLE_AGENT_SEED } = await import('@renderer/features/sample-project/sample-project-transcript');
const { zhCNSampleProject } = await import('@renderer/features/sample-project/content/zh-CN');

let host: HTMLDivElement;
let root: Root;
const column = () => host.querySelector<HTMLElement>('[data-region="inner-sidebar"]');
const sections = () => [...host.querySelectorAll<HTMLElement>('[data-inner-sidebar-section]')].map((section) => section.dataset.innerSidebarSection);
const agentRows = () => [...host.querySelectorAll<HTMLElement>('[data-inner-sidebar-section="agents"] [role="treeitem"]')];
const head = () => host.querySelector<HTMLElement>('[data-inner-head="sample-project"] [data-slot="button"]')!;
const sessionPane = () => host.querySelector('[data-sample-task-pane]');
const flush = () => act(async () => { for (let i = 0; i < 5; i++) await Promise.resolve(); });
const until = async (condition: () => boolean, what: string) => {
  for (let i = 0; i < 100 && !condition(); i++) await act(() => new Promise((resolve) => setTimeout(resolve, 10)));
  expect(condition(), what).toBe(true);
};
const look = (blocks: [string, { kind: string; chatId?: string }][], focused: string | null, currentViewId: string, viewParamsStore: Record<string, unknown> = {}) =>
  act(() => runInAction(() => {
    state.live.screen.blocks = new Map(blocks);
    state.live.screen.focusedBlockId = focused;
    state.live.navigation.currentViewId = currentViewId;
    state.live.navigation.pageViewId = currentViewId;
    state.live.navigation.viewParamsStore = viewParamsStore;
  }));
const lookAtSample = () => look([['sample-block', { kind: 'sample-project' }]], 'sample-block', 'screen');
// The screen: each block with its home's column (@@@block-home); the sample's block draws the sample.
const Blocks = observer(function Blocks() {
  return <>{[...state.live.screen.blocks].map(([id, content]) => (
    <div key={id} data-test-block={id}>
      <BlockHomeColumn blockId={id} content={content as never}>
        {content.kind === 'sample-project' ? <SampleProjectBlock blockId={id} /> : null}
      </BlockHomeColumn>
    </div>
  ))}</>;
});
const render = async () => {
  await act(async () => root.render(<Blocks />));
  await until(() => column() !== null, 'the account key was read and the sample column drawn');
};
const columnIn = (block: string) => host.querySelector<HTMLElement>(`[data-test-block="${block}"] [data-region="inner-sidebar"]`);

// jsdom has no Web Animations: a block's column track moving on the spring would call Element.animate. These tests are
// about where each fold lands, so they ask for reduced motion, which the track honours by placing at once.
const reducedMotion = (query: string) => ({
  matches: query.includes('prefers-reduced-motion: reduce'), media: query, onchange: null,
  addEventListener() {}, removeEventListener() {}, addListener() {}, removeListener() {}, dispatchEvent: () => false,
}) as unknown as MediaQueryList;
beforeEach(async () => {
  vi.stubGlobal('matchMedia', reducedMotion);
  vi.stubGlobal('ResizeObserver', InitialResizeObserver);
  io.rows.clear();
  io.failWrite = false;
  io.toast.mockReset();
  io.rows.set('u/user', { user_id: 'u', scope: 'user', config: { sampleProject: { version: 1, dismissed: false } }, updated_at: '2026-11-12T00:00:00.000Z' });
  publishChatSummaries([{ id: 'group', kind: 'group', name: 'Planning', ...unread(0), member_user_ids: ['human'] }]);
  await lookAtSample();
  host = document.body.appendChild(document.createElement('div'));
  root = createRoot(host);
});
afterEach(() => {
  vi.unstubAllGlobals();
  act(() => root.unmount());
  host.remove();
  openSamplePane(null);
  sidebarFolds.clear(); // the folds are stored state now: one test's fold must not be the next test's start
});

describe('the inner column for the sample project', () => {
  it('draws the sample: head row with its cover, name and 「示例」 (no pen), then 智能体 with exactly the content agent, then an empty 话题', async () => {
    await render();
    expect(column()!.dataset.innerSidebarKind).toBe('sample');
    expect(innerSidebarChat.get(), 'the sample is no chat: the list keeps lighting the sample row by itself').toBeNull();

    const headRow = host.querySelector<HTMLElement>('[data-inner-head="sample-project"]')!;
    expect(headRow.querySelector('[data-group-face]')).not.toBeNull();
    expect(headRow.textContent).toContain('projects.sample.name');
    expect(headRow.querySelector('[data-slot="chip"]')?.textContent).toBe('projects.sample.tag');
    expect(headRow.querySelector('[aria-haspopup]'), 'no 「…」: removing it is in its row menu in the list').toBeNull();
    // v16: the same ✎ Create agent as a project; it goes back to the conversation's new-task box (msg:8e07ad26).
    expect(headRow.querySelector('[data-inner-head-create]')).not.toBeNull();
    expect(head().getAttribute('aria-current')).toBe('page');
    expect(head().dataset.active, 'the head row is a title, never a selected row').toBeUndefined();

    expect(sections()).toEqual(['topics', 'agents']);
    const rows = agentRows();
    expect(rows).toHaveLength(1);
    expect(rows[0].querySelector('[data-row-title]')?.textContent).toBe(zhCNSampleProject.agent.name);
    expect(rows[0].querySelector(`[data-row-agent-avatar="${SAMPLE_AGENT_SEED}"]`), 'the face it has in the conversation').not.toBeNull();
    expect(rows[0].dataset.agentTone, 'nothing runs in a frozen sample').toBeUndefined();
    // No count beside Agents, as the group / project column (v16): no pill, nothing running.
    expect(host.querySelector('[data-inner-sidebar-section="agents"] [data-session-branch-count]')).toBeNull();
    expect(host.querySelector('[data-inner-sidebar-section="agents"] [data-inner-agents-count]')).toBeNull();

    const topics = host.querySelector<HTMLElement>('[data-inner-sidebar-section="topics"]')!;
    expect(topics.textContent).toContain('sidebar.topics');
    expect(topics.textContent).toContain('sidebar.noTopics');
  });

  it('#2569 the conversation ends in the new-task composer, not the read-only note and its 新建项目 button', async () => {
    await render();
    expect(host.querySelector('[data-sample-conversation] [data-sample-composer="u"]')).not.toBeNull();
    expect(host.textContent).not.toContain('projects.sample.note');
    expect(host.querySelector('[data-sample-new-project]')).toBeNull();
  });

  it('clicking the agent opens the task pane the Agent card opens; the head row goes back to the conversation', async () => {
    await render();
    expect(sessionPane()).toBeNull();
    const conversation = host.querySelector<HTMLElement>('[data-sample-conversation]')!;
    expect(conversation.style.contentVisibility).toBe('');
    await act(async () => agentRows()[0].click());
    expect(sessionPane()).not.toBeNull();
    // The task takes the whole block, as an agent opened from a project's column takes the main area (mock v33), ❌ a side
    // pane that leaves the conversation a sliver beside the inner column. The conversation is kept, only hidden.
    expect(conversation.style.contentVisibility).toBe('hidden');
    expect(agentRows()[0].dataset.active).toBe('true');
    expect(head().getAttribute('aria-current')).toBeNull();

    await act(async () => head().click());
    expect(sessionPane()).toBeNull();
    expect(host.querySelector('[data-sample-conversation]'), 'the same conversation, not a rebuilt one').toBe(conversation);
    expect(conversation.style.contentVisibility).toBe('');
    expect(head().getAttribute('aria-current')).toBe('page');
    expect(head().dataset.active, 'the head row is a title, never a selected row').toBeUndefined();
    expect(agentRows()[0].dataset.active).toBeUndefined();

    // The Agent card in the conversation and the agent row are one pane: closing it from the pane deselects the row.
    await act(async () => host.querySelector<HTMLElement>('[data-agent-card]')!.click());
    expect(agentRows()[0].dataset.active).toBe('true');
    await act(async () => host.querySelector<HTMLElement>('[data-close-pane]')!.click());
    expect(sessionPane()).toBeNull();
    expect(agentRows()[0].dataset.active).toBeUndefined();
  });

  it('its own block keeps it whatever is focused (@@@block-home): a group beside it has the group\'s column', async () => {
    await render();
    await look([['sample-block', { kind: 'sample-project' }], ['chat-block', { kind: 'chat', chatId: 'group' }]], 'chat-block', 'chat', { chat: { chatId: 'group' } });
    expect(columnIn('sample-block')!.dataset.innerSidebarKind).toBe('sample');
    expect(columnIn('chat-block')!.dataset.innerSidebarChat).toBe('group');
    expect(innerSidebarChat.get(), 'the list lights the focused block\'s home').toEqual({ kind: 'group', chatId: 'group' });

    await look([['sample-block', { kind: 'sample-project' }], ['chat-block', { kind: 'chat', chatId: 'group' }]], 'sample-block', 'screen');
    expect(columnIn('sample-block')!.dataset.innerSidebarKind).toBe('sample');
    expect(columnIn('chat-block')!.dataset.innerSidebarChat).toBe('group');
    expect(innerSidebarChat.get()).toBeNull();

    await look([], null, 'home');
    expect(column()).toBeNull();
  });

  it('folds like the group column: the head row’s far-end button, then the expand button in the restore lane brings it back', async () => {
    await render();
    const fold = host.querySelector<HTMLElement>('[data-inner-head="sample-project"] [data-inner-head-fold]')!;
    expect([...fold.parentElement!.children].at(-1)).toBe(fold);
    await act(async () => fold.click());
    expect(homeColumnAway('sample-block')).toBe(true);
    expect(innerSidebarShownFor.get()).toBeNull();
    const expand = host.querySelector<HTMLElement>('[data-shell-restore-lane] button[aria-label="sidebar.expandInner"]')!;
    await act(async () => expand.click());
    expect(homeColumnAway('sample-block')).toBe(false);
    expect(column()!.dataset.innerSidebarKind).toBe('sample');
    expect(host.querySelector('[data-shell-restore-lane]')).toBeNull();
  });

  it('draws nothing while the account has no sample', async () => {
    io.rows.set('u/user', { user_id: 'u', scope: 'user', config: { sampleProject: { version: 1, dismissed: true } }, updated_at: '2026-11-12T00:00:00.000Z' });
    await act(async () => root.render(<Blocks />));
    await flush();
    await act(() => new Promise((resolve) => setTimeout(resolve, 30)));
    expect(column()).toBeNull();
  });
});
