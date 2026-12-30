import { waitForEntranceSettled } from '../../../../../../../tests/support/awaitCondition'
import { GROW_CAP } from '@gugu/session-ui/react/growing-list';
import { act, useRef, type ReactNode } from 'react';
import { KeyboardDispatcher } from '@renderer/lib/commands/keyboard-dispatcher';
import { useFindBar } from '@renderer/lib/ui/use-find-bar';
import { FindBar } from '@renderer/lib/ui/find-bar';
import { page, userEvent } from '@vitest/browser/context';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { SessionHistoryDirectoryPage, SessionHistoryDirectoryParams, SessionHistoryDirectoryRow, SessionHistoryPage, SessionHistoryRow } from '@shared/core/session-history/session-history';
import { SESSION_HOME_SECTION_KEY } from '@shared/core/session-history/session-history';
import { isMacHost } from '@shared/host-os';
import '@/styles/tokens.css';
import '@renderer/index.css';

vi.mock('@renderer/features/settings/use-app-settings-key', async () => { const { fakeAppSettings } = await import('../../../../../../../tests/support/appSettingsDouble'); return { useAppSettingsKey: () => fakeAppSettings({}) } });

const mocks = vi.hoisted(() => ({
  list: vi.fn(),
  listDirectories: vi.fn(),
  previewLocalSession: vi.fn(),
  importLocalSession: vi.fn(),
  navigate: vi.fn(),
  openSession: vi.fn(),
  ensureProjectLoaded: vi.fn(),
  restore: vi.fn(),
  remoteListDirectories: vi.fn(),
  remoteList: vi.fn(),
  remoteImport: vi.fn(),
  syncProjects: vi.fn(),
  openLink: vi.fn(async () => true),
  // 批量(设计稿第 2 稿):归档确认框、永久删除框、归档 / 永久删除两条主进程路径。
  confirmArchive: vi.fn(),
  showModal: vi.fn(),
  archiveSession: vi.fn(),
  permanentlyDeleteSessions: vi.fn(),
  tellChildrenNotReached: vi.fn(),
  toast: vi.fn(),
  dismissNotice: vi.fn(),
}));
// #6956 推到渲染层的事件:按机器分(与真 onMachineEvent 同一个判据,null = 本机),用例自己当主进程往里发。
// 离线机器的心跳摘要(remoteHostsStore.sessionsOf)与本地项目表:用例自己摆。
const world = vi.hoisted(() => ({
  digests: {} as Record<string, unknown[]>,
  projects: new Map<string, { id: string; name: string; data: { path: string } }>(),
  projectMachine: {} as Record<string, string>,
}));
const bus = vi.hoisted(() => ({
  listeners: new Set<{ machine: string | null; event: string; cb: (data: unknown) => void }>(),
}));
function emitFrom(machine: string | null, event: string, data: unknown): void {
  for (const l of [...bus.listeners]) if (l.machine === machine && l.event === event) l.cb(data);
}

vi.mock('@renderer/lib/ipc', () => {
  const rpc = {
    sessionHistory: { archivedPreview: async () => [{ id: '1', mine: true, text: '会话预览正文' }], list: mocks.list, listDirectories: mocks.listDirectories },
    sessionImport: {
      previewLocalSession: mocks.previewLocalSession,
      importLocalSession: mocks.importLocalSession,
    },
    sessions: {
      archiveSession: (...args: unknown[]) => mocks.archiveSession(null, ...args),
      archiveRetainingIdentity: (project: string, session: string) => mocks.archiveSession(null, project, session, { removeSocialIdentity: true }),
      permanentlyDeleteSessions: (...args: unknown[]) => mocks.permanentlyDeleteSessions(null, ...args),
    },
  };
  return {
    rpc,
    // #6264 别的机器:那台机器上同一张路由表;这里只摆会话历史与导入两格。
    rpcOn: (machine: string | null) =>
      machine
        ? {
            sessionHistory: {
              list: (params: unknown) => mocks.remoteList(machine, params),
              listDirectories: (params: unknown) => mocks.remoteListDirectories(machine, params),
            },
            sessionImport: {
              previewLocalSession: mocks.previewLocalSession,
              importLocalSession: (params: unknown) => mocks.remoteImport(machine, params),
            },
            sessions: {
              archiveSession: (...args: unknown[]) => mocks.archiveSession(machine, ...args),
              archiveRetainingIdentity: (project: string, session: string) => mocks.archiveSession(machine, project, session, { removeSocialIdentity: true }),
              permanentlyDeleteSessions: (...args: unknown[]) => mocks.permanentlyDeleteSessions(machine, ...args),
            },
          }
        : rpc,
    onMachineEvent: (machine: string | null, event: { name: string }, cb: (data: unknown) => void) => {
      const listener = { machine, event: event.name, cb };
      bus.listeners.add(listener);
      return () => bus.listeners.delete(listener);
    },
    events: { on: () => () => {}, emit: () => {} },
  };
});
// #6264 名下别的机器由用例自己摆(真 store 会去接 gugu 侧的设备通道):d22 用 SSH 装上、tunnel 只经远程隧道、off 离线。
vi.mock('@renderer/features/remote-hosts/remote-hosts-store', async () => {
  const { observable } = await import('mobx');
  const device = (id: string, label: string, isOnline: boolean, directTerminal: boolean) => ({
    device: { id, label, isOnline, platform: 'linux', lastSeenAt: '2026-09-24T08:00:00Z', sessionDigest: null, directTerminal },
  });
  return {
    remoteHostsStore: {
      hosts: observable.map([
        ['dev-d22', device('dev-d22', 'd22', true, true)],
        ['dev-tunnel', device('dev-tunnel', 'tunnel', true, false)],
        ['dev-off', device('dev-off', 'off', false, true)],
      ]),
      start: () => {},
      device(id: string) {
        return (this.hosts.get(id) as { device: { directTerminal: boolean } } | undefined)?.device ?? null;
      },
      syncProjects: mocks.syncProjects,
      sessionsOf: (id: string) => ({ sessions: world.digests[id] ?? [], live: false }),
      connectionState(id: string) {
        const host = this.hosts.get(id);
        return host ? host.device.isOnline ? 'connected' : 'offline' : null;
      },
      // #7199 选了睡着的云电脑才会叫醒 / 读叫醒没成的原因;这几台都不是云电脑。
      wakeCloudComputer: async () => false,
      wakeFailure: () => null,
    },
  };
});
// A session opens the one way every session is opened (openLink); what it hands over is read here.
vi.mock('@/lib/guguLinks', () => ({ openLink: mocks.openLink }));
vi.mock('@renderer/lib/layout/navigation-provider', () => ({
  useNavigate: () => ({ navigate: mocks.navigate }),
}));
// 面板在弹窗里经 modal-surface 开确认框:用例直接读递过去的东西。
vi.mock('@renderer/lib/modal/modal-surface', () => ({
  useConfirm: () => (args: unknown) => mocks.showModal('confirmActionModal', args),
  useSurfaceModal: (id: string) => (args: unknown) => mocks.showModal(id, args),
}));
vi.mock('@renderer/features/sessions/open-session-in-session', () => ({
  openSessionInSessionWhenReady: mocks.openSession,
}));
vi.mock('@renderer/features/sessions/restore-session-flow', () => ({
  restoreArchivedSession: mocks.restore,
}));
vi.mock('@renderer/features/projects/stores/project-selectors', () => ({
  getProjectManagerStore: () => ({ ensureProjectLoaded: mocks.ensureProjectLoaded, projects: world.projects }),
  projectDisplayName: (store: { name: string } | undefined) => store?.name,
}));
vi.mock('@renderer/lib/stores/app-state', () => ({
  sidebarStore: {},
}));
// Modules app-state's construction loads read the singleton through app-state-ref: route it to the stand-in above.
vi.mock('@renderer/lib/stores/app-state-ref', async () => ({ sidebarStore: (await import('@renderer/lib/stores/app-state')).sidebarStore, bindAppState: () => {} }));
vi.mock('@renderer/features/sessions/archive-session-flow', () => ({ confirmArchive: mocks.confirmArchive }));
vi.mock('@renderer/features/sessions/leave-session-view', () => ({ leaveSessionView: () => {} }));
vi.mock('@renderer/features/sessions/children-not-reached', () => ({ tellChildrenNotReached: mocks.tellChildrenNotReached }));
vi.mock('@renderer/lib/modal/modal-provider', () => ({ showModal: mocks.showModal }));
// 提示条:用例直接读批量递给它的标题与「撤销」/「重试」。
vi.mock('@renderer/lib/hooks/use-toast', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@renderer/lib/hooks/use-toast')>()),
  toast: mocks.toast,
  dismissNotice: mocks.dismissNotice,
}));
vi.mock('@renderer/features/sessions/stores/session-registry', () => ({ sessionRegistry: { get: () => undefined } }));
vi.mock('@renderer/features/sessions/stores/session-agent-bindings', () => ({ sessionAgentBindings: { bindingFor: () => undefined } }));
vi.mock('@renderer/lib/machine-routing', () => ({
  machineRegistry: { machineOf: (id: string) => world.projectMachine[id] ?? null },
}));
// 节头的 agent 图标:真 AgentIcon 会把 agent store / 导航那整张图拉进来,这里只判「画了几个、id 对不对」。
vi.mock('@renderer/lib/components/agent-icon', () => ({
  AgentIcon: ({ id }: { id: string }) => <span data-testid="agent-icon" data-agent-id={id} />,
}));

import { setLocalePreference } from '@/i18n';
import { setPortalContainer } from '@renderer/lib/portal-container';
import { SessionLocalizationProvider } from '@renderer/localization/localization-provider';
import { Dialog, DialogContent } from '@renderer/lib/ui/dialog';
import { RestoreImportDialog } from '@renderer/features/session-history/restore-import-dialog';
import RestoreImportPanel from '@renderer/features/session-history/restore-import-panel';
import { remoteHostsStore } from '@renderer/features/remote-hosts/remote-hosts-store';
import { runInAction } from 'mobx';
import { followRendererSession, queryClient } from '@/lib/replica';
import { thisDeviceId } from '@/store/thisDevice';

/** This computer, as the local host knows it. */
function seedThisDevice(): void {
  thisDeviceId.set([], 'this-computer');
}

const NOW = Date.now();
const WEBAPP = '/Users/me/work/webapp';
const BILLING = '/Users/me/work/billing-service';
/** 主进程给的节 key:webapp 的目录。 */
const WEBAPP_SECTION = WEBAPP;

function gugu(overrides: Partial<SessionHistoryRow> & { key: string }): SessionHistoryRow {
  const sessionId = overrides.key.replace('gugu:', '');
  return {
    source: 'gugu',
    status: 'active',
    title: overrides.key,
    providerSessionId: null,
    providerId: 'claude',
    directory: WEBAPP,
    projectName: 'webapp',
    updatedAt: NOW - 3 * 60 * 60 * 1000,
    lastPromptAt: null,
    addedAt: NOW - 24 * 60 * 60 * 1000,
    archivedAt: null,
    childCount: 0,
    parentTitle: null,
    gugu: { projectId: 'p1', sessionId, runtime: 'acp' },
    ...overrides,
  };
}

function local(overrides: Partial<SessionHistoryRow> & { key: string; title: string }): SessionHistoryRow {
  const providerSessionId = overrides.key.replace('local:', '');
  return {
    source: 'codex',
    status: 'not-imported',
    providerSessionId,
    providerId: 'codex',
    directory: BILLING,
    projectName: null,
    updatedAt: NOW - 60 * 60 * 1000,
    lastPromptAt: null,
    addedAt: null,
    archivedAt: null,
    childCount: 0,
    parentTitle: null,
    local: {
      engine: 'codex',
      providerSessionId,
      title: overrides.title,
      cwd: BILLING,
      filePath: `/Users/me/.codex/sessions/${providerSessionId}.jsonl`,
      updatedAt: NOW - 60 * 60 * 1000,
      sizeBytes: 100,
    },
    ...overrides,
  };
}

// 顺序故意既不按时间也不按字母:渲染层若自作主张排序,DOM 顺序就会偏离主进程给的顺序。
const WEBAPP_ROWS: SessionHistoryRow[] = [
  gugu({ key: 'gugu:zebra', title: '整理 zebra 仓的发布脚本', status: 'archived', archivedAt: NOW - 1000, childCount: 2 }),
  gugu({ key: 'gugu:alpha', title: 'alpha 登录页主按钮的 hover 态', updatedAt: NOW - 10 * 60 * 60 * 1000, providerId: 'codex' }),
];
const BILLING_ROWS: SessionHistoryRow[] = [
  local({ key: 'local:codex-1', title: '给结算服务补幂等键' }),
  local({ key: 'local:codex-2', title: '把日志切成按天滚动' }),
];
const ROWS = [...WEBAPP_ROWS, ...BILLING_ROWS];

function dir(overrides: Partial<SessionHistoryDirectoryRow> & { key: string }): SessionHistoryDirectoryRow {
  return {
    directory: overrides.key || null,
    projectName: null,
    sessionCount: 2,
    countsBySource: { gugu: 0, 'claude-code': 0, codex: 2 },
    countsByStatus: { active: 0, archived: 0, 'not-imported': 2 },
    providers: ['codex'],
    updatedAt: NOW - 60 * 60 * 1000,
    lastPromptAt: null,
    addedAt: null,
    sessions: [],
    ...overrides,
  };
}

const DIRS: SessionHistoryDirectoryRow[] = [
  dir({
    key: WEBAPP_SECTION,
    projectName: 'webapp',
    countsBySource: { gugu: 2, 'claude-code': 0, codex: 0 },
    countsByStatus: { active: 1, archived: 1, 'not-imported': 0 },
    providers: ['claude', 'codex'],
    updatedAt: NOW - 3 * 60 * 60 * 1000,
    addedAt: NOW - 24 * 60 * 60 * 1000,
    sessions: WEBAPP_ROWS,
  }),
  dir({ key: BILLING, sessions: BILLING_ROWS }),
];

const DIRECTORIES = [
  { directory: WEBAPP_SECTION, projectName: 'webapp', count: 2 },
  { directory: BILLING, projectName: null, count: 2 },
];

function pageOf(rows: SessionHistoryRow[], overrides: Partial<SessionHistoryPage> = {}): SessionHistoryPage {
  return {
    rows,
    matched: rows.length,
    countsBySource: { gugu: 2, 'claude-code': 0, codex: 2 },
    countsByStatus: { active: 1, archived: 1, 'not-imported': 2 },
    directories: DIRECTORIES,
    local: { discovered: 2, indexed: 2, pending: 0, stale: false },
    ...overrides,
  };
}

function directoryPageOf(
  rows: SessionHistoryDirectoryRow[],
  overrides: Partial<SessionHistoryDirectoryPage> = {}
): SessionHistoryDirectoryPage {
  return {
    rows,
    matched: rows.length,
    countsBySource: { gugu: 2, 'claude-code': 0, codex: 2 },
    countsByStatus: { active: 1, archived: 1, 'not-imported': 2 },
    directories: DIRECTORIES,
    local: { discovered: 2, indexed: 2, pending: 0, stale: false },
    ...overrides,
  };
}

let root: Root | null = null;
let container: HTMLDivElement | null = null;
const onLeave = vi.fn();

/** `height`:列表只画看得见的那一段,要数齐很长一节的用例给高一点。 */
function render(extra?: ReactNode, height = 800, compact = false, close: () => void = () => {}): void {
  container = document.createElement('div');
  container.className = 'emlight gugu-skin bg-background';
  container.style.height = `${height}px`;
  container.style.display = 'flex';
  container.style.flexDirection = 'column';
  document.body.appendChild(container);
  setPortalContainer(container);
  root = createRoot(container);
  root.render(
    <SessionLocalizationProvider>
      <QueryClientProvider client={new QueryClient()}>
        {compact ? <Dialog open><DialogContent><RestoreImportDialog onClose={close} /></DialogContent></Dialog>
          : <RestoreImportPanel onLeave={onLeave} />}
        {extra}
      </QueryClientProvider>
    </SessionLocalizationProvider>
  );
}

const screen = page;
const directoryParams = () =>
  mocks.listDirectories.mock.calls.map(([params]) => params as SessionHistoryDirectoryParams);
const click = (testId: string) => (screen.getByTestId(testId).element() as HTMLElement).click();
/** 下拉 / 菜单是 Base UI:先点触发器,选项才渲染到 portal 里。 */
async function pick(triggerId: string, optionId: string): Promise<void> {
  await expect.element(screen.getByTestId(triggerId)).toBeVisible();
  click(triggerId);
  await expect.element(screen.getByTestId(optionId)).toBeVisible();
  click(optionId);
}
const keydown = (el: HTMLElement, key: string) =>
  el.dispatchEvent(new KeyboardEvent('keydown', { key, bubbles: true, cancelable: true }));
/** 节默认收起(设计稿第 2 稿):要看行先点开节头。晚到的节也点开,直到 `check` 过。 */
async function expandUntil(check: () => void, timeout?: number): Promise<void> {
  await vi.waitFor(
    () => {
      for (const head of screen.getByTestId('session-history-section-head').all()) {
        if (head.element().getAttribute('aria-expanded') !== 'true') (head.element() as HTMLElement).click();
      }
      check();
    },
    timeout ? { timeout } : undefined
  );
}
const rowKeys = () =>
  screen.getByTestId('session-history-row').all().map((row) => row.element().getAttribute('data-row-key'));

const transcriptBackend = { find: () => ({ currentIndex: 0, total: 0 }), step: () => ({ currentIndex: 0, total: 0 }), clear: () => {} };
function TranscriptFindControl() {
  const rootRef = useRef<HTMLDivElement>(null);
  const find = useFindBar({ rootRef, backend: transcriptBackend });
  return <div ref={rootRef} className="relative"><button data-testid="transcript-find-focus">Loaded transcript</button><FindBar {...find} /></div>;
}

describe('恢复 / 导入智能体面板(按目录分节)核心合同', () => {
  afterEach(() => {
    setPortalContainer(null);
    root?.unmount();
    container?.remove();
    root = null;
    container = null;
    queryClient.clear();
    followRendererSession('SIGNED_OUT', null);
  });

  beforeEach(async () => {
    // The preview is an account replica: it reads for whoever is signed in.
    followRendererSession('SIGNED_IN', 'reader');
    await page.viewport(1280, 860);
    setLocalePreference('zh-CN');
    onLeave.mockClear();
    for (const fn of Object.values(mocks)) fn.mockReset();
    mocks.list.mockResolvedValue(pageOf(ROWS));
    mocks.listDirectories.mockResolvedValue(directoryPageOf(DIRS));
    mocks.ensureProjectLoaded.mockResolvedValue(undefined);
    mocks.restore.mockResolvedValue(undefined);
    mocks.syncProjects.mockResolvedValue(undefined);
    // 别的机器默认什么都没有(它们一直和本机一起被问);要它们有行的用例自己摆。
    mocks.remoteList.mockResolvedValue(pageOf([]));
    mocks.remoteListDirectories.mockResolvedValue(directoryPageOf([], { directories: [] }));
    world.digests = {};
    seedThisDevice();
    world.projects = new Map();
    world.projectMachine = {};
    mocks.remoteImport.mockImplementation((_machine: string, _params: { providerSessionId: string }) =>
      Promise.resolve({ projectId: 'rp', sessionId: 'rc', workingDirectory: '/home/alice/api', alreadyImported: false })
    );
    mocks.previewLocalSession.mockResolvedValue({
      sessionId: 'codex-1',
      title: BILLING_ROWS[0].title,
      cwd: BILLING,
      turnCount: 4,
      head: [],
      tail: [],
    });
  });

  const tab = async (name: 'restore' | 'import') => {
    await expect.element(screen.getByTestId(`restore-import-tab-${name}`)).toBeVisible();
    click(`restore-import-tab-${name}`);
  };

  function archiveDialog() {
    mocks.remoteList.mockResolvedValue(pageOf([]));
    mocks.list.mockImplementation(async ({ query }) => pageOf([
      gugu({ key: 'gugu:first', title: '先归档', status: 'archived', archivedAt: NOW - 5000 }),
      gugu({ key: 'gugu:last', title: '后归档', status: 'archived', archivedAt: NOW }),
      gugu({ key: 'gugu:active', title: '活跃智能体' }),
    ].filter(row => !query || row.title.includes(query))));
    render(undefined, 800, true);
    return screen.getByTestId('archived-agents-dialog');
  }

  it('归档弹窗按归档时间排列，只查询归档项，可以搜索、预览和恢复', async () => {
    const dialog = archiveDialog();
    await expect.element(dialog.getByText('后归档')).toBeVisible();
    expect(mocks.list).toHaveBeenCalledWith(expect.objectContaining({ source: 'gugu', status: 'archived' }));
    expect(dialog.getByTestId('archived-agent-row').all().map(row => row.element().textContent?.slice(0, 3))).toEqual(['后归档', '先归档']);
    await dialog.getByPlaceholder('搜索智能体').fill('先');
    await dialog.getByText('先归档').click();
    await expect.element(dialog.getByText('会话预览正文')).toBeVisible();
    await dialog.getByRole('button', { name: '返回' }).click();
    await dialog.getByRole('button', { name: '恢复' }).click();
    expect(mocks.restore).toHaveBeenCalledWith({ projectId: 'p1', sessionId: 'first' });
    await expect.element(dialog).toBeVisible();
    await dialog.getByPlaceholder('搜索智能体').fill('后');
    await vi.waitFor(() => expect(dialog.getByTestId('archived-agent-row').all()).toHaveLength(1));
    await expect.element(dialog.getByText('后归档')).toBeVisible();
    await dialog.getByRole('button', { name: '恢复' }).click();
    expect(mocks.restore).toHaveBeenLastCalledWith({ projectId: 'p1', sessionId: 'last' });
    await expect.element(dialog).toBeVisible();
  });

  it('永久删除必须先确认，取消时保留归档', async () => {
    const dialog = archiveDialog();
    await dialog.getByPlaceholder('搜索智能体').fill('后');
    await vi.waitFor(() => expect(dialog.getByTestId('archived-agent-row').all()).toHaveLength(1));
    await expect.element(dialog.getByText('后归档')).toBeVisible();
    await dialog.getByRole('button', { name: '更多' }).click();
    await screen.getByRole('menuitem', { name: '永久删除' }).click();
    await expect.element(screen.getByTestId('permanent-delete-title')).toHaveTextContent('后归档');
    await screen.getByTestId('permanent-delete-cancel').click();
    await expect.element(dialog.getByText('后归档')).toBeVisible();
    expect(mocks.permanentlyDeleteSessions).not.toHaveBeenCalled();
  });

  it('导入切换设备后展示对应主机的会话', async () => {
    mocks.list.mockResolvedValue(pageOf([]));
    mocks.remoteList.mockResolvedValue(pageOf([local({ key: 'local:remote', title: '远程会话示例' })]));
    render(undefined, 800, true, () => {});
    await tab('import');
    const dialog = screen.getByTestId('agent-import-dialog');
    await dialog.getByRole('combobox').click();
    await screen.getByRole('option', { name: 'd22' }).click();
    await expect.element(dialog.getByText('远程会话示例')).toBeVisible();
  });

  it('按目录查看沿用当前页签，返回时不带入另一页的勾选', async () => {
    mocks.list.mockResolvedValue(pageOf(BILLING_ROWS));
    render(undefined, 800, true);
    await tab('import');
    await screen.getByRole('checkbox', { name: '全选当前列表' }).click();
    await screen.getByRole('button', { name: '按目录筛选和批量操作' }).click();
    await vi.waitFor(() => expect(directoryParams().at(-1)?.status).toBe('not-imported'));
    await expect.element(screen.getByTestId('session-history-bulk-count')).not.toBeInTheDocument();
    await tab('restore');
    await screen.getByRole('button', { name: '返回', exact: true }).click();
    await expect.element(screen.getByTestId('archived-agents-dialog')).toBeVisible();
    await tab('import');
    await expect.element(screen.getByRole('checkbox', { name: '全选当前列表' })).not.toBeChecked();
    expect(mocks.importLocalSession).not.toHaveBeenCalled();
  });

  it('简洁列表首屏读缓存，滚到底才加载下一批，设备与搜索框同行', async () => {
    const rows = Array.from({ length: 180 }, (_, i) => local({ key: 'local:r' + i, title: '外部会话 ' + i }));
    mocks.remoteList.mockResolvedValue(pageOf([]));
    mocks.list.mockImplementation(async ({ limit, status }) => status === 'archived' ? pageOf([]) : pageOf(rows.slice(0, limit), { matched: rows.length }));
    render(undefined, 800, true);
    await tab('import');
    const dialog = screen.getByTestId('agent-import-dialog');
    await expect.element(dialog.getByText('外部会话 0', { exact: true })).toBeVisible();
    const search = dialog.getByPlaceholder('搜索会话名称或文件夹').element().getBoundingClientRect();
    const device = dialog.getByRole('combobox').element().getBoundingClientRect();
    expect(device.left).toBeGreaterThanOrEqual(search.right);
    expect(Math.abs(device.top - search.top)).toBeLessThan(5);
    expect(mocks.list).toHaveBeenCalledWith(expect.objectContaining({ mode: 'cached', limit: 80 }));
    expect(mocks.list).not.toHaveBeenCalledWith(expect.objectContaining({ limit: 160 }));
    const scroll = dialog.element().querySelector('[data-growing-list]')!;
    scroll.scrollTop = scroll.scrollHeight;
    await vi.waitFor(() => expect(mocks.list).toHaveBeenCalledWith(expect.objectContaining({ limit: 160 })));
    expect(scroll.scrollTop).toBeGreaterThan(0);
  });

  it('keeps folder-only matches pageable, then finds deep and searched rows offline', async () => {
    const rows = Array.from({ length: 170 }, (_, i) => gugu({
      key: 'gugu:r' + i, title: '任务' + i, directory: '/work/atlas', status: 'archived', archivedAt: NOW - i,
    }));
    mocks.list.mockResolvedValue(pageOf([]));
    mocks.remoteList.mockImplementation(async (machine, { query, limit }) => {
      if (machine !== 'dev-d22') return pageOf([]);
      const matched = rows.filter(row => !query || row.directory?.includes(query) || row.title.includes(query));
      return pageOf(matched.slice(0, limit), { matched: matched.length });
    });
    render(undefined, 800, true);
    const dialog = screen.getByTestId('archived-agents-dialog');
    const search = dialog.getByPlaceholder('搜索智能体');
    await expect.element(dialog.getByText('任务0', { exact: true })).toBeVisible();
    await search.fill('atlas');
    await vi.waitFor(() => expect(mocks.remoteList).toHaveBeenCalledWith('dev-d22', expect.objectContaining({ query: 'atlas', limit: 80 })));
    await expect.element(dialog.getByText('任务0', { exact: true })).toBeVisible();
    const scroller = dialog.element().querySelector('[data-growing-list]')!;
    scroller.scrollTop = scroller.scrollHeight;
    await vi.waitFor(() => expect(mocks.remoteList).toHaveBeenCalledWith('dev-d22', expect.objectContaining({ query: 'atlas', limit: 160 })));
    await expect.element(dialog.getByText('任务81', { exact: true })).toBeInTheDocument();
    await search.fill('任务169');
    await expect.element(dialog.getByText('任务169', { exact: true })).toBeVisible();
    const host = remoteHostsStore.hosts.get('dev-d22')!;
    try {
      runInAction(() => remoteHostsStore.hosts.set('dev-d22', { ...host, device: { ...host.device, isOnline: false } }));
      await search.fill('任务81');
      await expect.element(dialog.getByText('任务81', { exact: true })).toBeVisible();
      await search.fill('atlas 任务169');
      await expect.element(dialog.getByText('任务169', { exact: true })).toBeVisible();
      await expect.element(dialog.getByRole('button', { name: '恢复' })).toBeDisabled();
    } finally {
      runInAction(() => remoteHostsStore.hosts.set('dev-d22', host));
    }
  });

  it('ignores an old full page after a newer search and a restore', async () => {
    const old = Promise.withResolvers<SessionHistoryPage>();
    const found = gugu({ key: 'gugu:found', title: 'newhit', status: 'archived', archivedAt: NOW });
    const restored = gugu({ key: 'gugu:restored', title: 'oldhit', status: 'archived', archivedAt: NOW });
    mocks.list.mockResolvedValue(pageOf([]));
    mocks.remoteList.mockImplementation(async (machine, { query }) => {
      if (machine !== 'dev-d22') return pageOf([]);
      return query ? pageOf([found]) : old.promise;
    });
    render(undefined, 800, true);
    const dialog = screen.getByTestId('archived-agents-dialog');
    const search = dialog.getByPlaceholder('搜索智能体');
    await vi.waitFor(() => expect(mocks.remoteList).toHaveBeenCalledWith('dev-d22', expect.objectContaining({ query: '' })));
    await search.fill('hit');
    await expect.element(dialog.getByText('newhit')).toBeVisible();
    emitFrom('dev-d22', 'session:changed', { sessionId: 'restored', projectId: 'p1', changes: { archivedAt: null } });
    old.resolve(pageOf([restored]));
    await new Promise(resolve => setTimeout(resolve, 100));
    const host = remoteHostsStore.hosts.get('dev-d22')!;
    try {
      runInAction(() => remoteHostsStore.hosts.set('dev-d22', { ...host, device: { ...host.device, isOnline: false } }));
      await expect.element(dialog.getByTestId('archived-agent-row').first()).toHaveTextContent('离线');
      await expect.element(dialog.getByText('newhit')).toBeVisible();
      expect(dialog.getByText('oldhit').all()).toHaveLength(0);
    } finally {
      runInAction(() => remoteHostsStore.hosts.set('dev-d22', host));
    }
  });

  it('远程设备离线后保留已缓存归档，禁止恢复和删除', async () => {
    mocks.list.mockResolvedValue(pageOf([]));
    mocks.remoteList.mockImplementation(async machine => pageOf(machine === 'dev-d22' ? [gugu({ key: 'gugu:away', title: '离线归档样例', status: 'archived', archivedAt: NOW })] : []));
    render(undefined, 800, true);
    const dialog = screen.getByTestId('archived-agents-dialog');
    await expect.element(dialog.getByText('离线归档样例')).toBeVisible();
    const host = remoteHostsStore.hosts.get('dev-d22')!;
    try {
      runInAction(() => remoteHostsStore.hosts.set('dev-d22', { ...host, device: { ...host.device, isOnline: false } }));
      await expect.element(dialog.getByTestId('archived-agent-row')).toHaveTextContent('离线');
      await expect.element(dialog.getByRole('button', { name: '恢复' })).toBeDisabled();
      await expect.element(dialog.getByRole('button', { name: '更多' })).toBeDisabled();
    } finally {
      runInAction(() => remoteHostsStore.hosts.set('dev-d22', host));
    }
  });

  it('导入默认不勾选，选择后才能导入', async () => {
    mocks.list.mockResolvedValue(pageOf([local({ key: 'local:test', title: '原会话名' })]));
    render(undefined, 800, true, () => {});
    await tab('import');
    const dialog = screen.getByTestId('agent-import-dialog');
    const item = dialog.getByRole('checkbox', { name: '原会话名' });
    await expect.element(item).not.toBeChecked();
    await expect.element(dialog.getByRole('button', { name: /导入.*0/ })).toBeDisabled();
    await item.click();
    await expect.element(dialog.getByRole('button', { name: /导入.*1/ })).toBeEnabled();
  });

  it('两个分段:恢复默认只看咕咕已归档,导入看全部来源里未导入的', async () => {
    render();
    await vi.waitFor(() => expect(directoryParams().length).toBeGreaterThan(0));
    expect(directoryParams()[0]).toMatchObject({ source: 'gugu', status: 'archived', limit: 50, sessionsPerDirectory: 20 });
    await expect.element(screen.getByTestId('session-history-filter')).toHaveTextContent('已归档');
    await tab('import');
    await vi.waitFor(() => expect(directoryParams().at(-1)).toMatchObject({ status: 'not-imported' }));
    expect(directoryParams().at(-1)?.source).toBeUndefined();
    await expect.element(screen.getByTestId('session-history-filter')).toHaveTextContent('全部来源');
  });

  it('drops a section selection that is still being read when the tab changes', async () => {
    let answer!: (page: SessionHistoryPage) => void;
    mocks.list.mockImplementation(() => new Promise<SessionHistoryPage>((resolve) => { answer = resolve; }));
    render();
    await vi.waitFor(() => expect(screen.getByTestId('session-history-section-check').all().length).toBeGreaterThan(0));
    (screen.getByTestId('session-history-section-check').first().element() as HTMLElement).click();
    await vi.waitFor(() => expect(mocks.list).toHaveBeenCalled());
    await tab('import');
    await vi.waitFor(() => expect(directoryParams().at(-1)).toMatchObject({ status: 'not-imported' }));
    answer(pageOf([WEBAPP_ROWS[0]]));
    await new Promise((resolve) => setTimeout(resolve, 100));
    expect(screen.getByTestId('session-history-bulk').element().getAttribute('aria-hidden')).toBe('true');
  });

  it('only shows the previous tab\'s rows while the new page is on its way: no click and no Enter', async () => {
    render();
    await expandUntil(() => expect(rowKeys()).toEqual(ROWS.map((row) => row.key)), 10_000);
    mocks.listDirectories.mockImplementation(() => new Promise(() => undefined));
    await tab('import');
    await expect.element(screen.getByTestId('session-history-filter')).toHaveTextContent('全部来源');
    expect(screen.getByTestId('session-history-row').all()).toHaveLength(4);
    for (const row of screen.getByTestId('session-history-row').all()) expect(row.element().closest('[inert]')).not.toBeNull();
    keydown(screen.getByTestId('session-history-search').element() as HTMLElement, 'Enter');
    await new Promise((resolve) => setTimeout(resolve, 100));
    expect(mocks.restore).not.toHaveBeenCalled();
    expect(onLeave).not.toHaveBeenCalled();
  });

  it('does not act on a session id found in the previous page of a machine that has not answered', async () => {
    const id = 'abcdef123456';
    const archived = gugu({ key: `gugu:${id}`, title: 'archived on d22', status: 'archived', archivedAt: NOW - 1000 });
    const original = local({ key: 'local:here', title: `notes on ${id}` });
    mocks.listDirectories.mockImplementation((params: SessionHistoryDirectoryParams) => Promise.resolve(
      params.status === 'archived' ? directoryPageOf([], { directories: [] }) : directoryPageOf([dir({ key: BILLING, sessions: [original] })])
    ));
    mocks.remoteListDirectories.mockImplementation((machine: string, params: SessionHistoryDirectoryParams) => {
      if (machine !== 'dev-d22') return Promise.resolve(directoryPageOf([], { directories: [] }));
      return params.status === 'archived'
        ? Promise.resolve(directoryPageOf([dir({ key: WEBAPP_SECTION, sessions: [archived] })]))
        : new Promise(() => undefined);
    });
    mocks.importLocalSession.mockResolvedValue({ projectId: 'p1', sessionId: 'c1', workingDirectory: '/w', alreadyImported: false });
    render();
    const search = screen.getByTestId('session-history-search');
    await search.fill(id);
    await vi.waitFor(() => expect(mocks.remoteListDirectories).toHaveBeenCalledWith('dev-d22', expect.objectContaining({ query: id })));
    await vi.waitFor(() => expect(screen.getByTestId('session-history-row').all()).toHaveLength(1));
    await tab('import');
    await expandUntil(() => expect(screen.getByTestId('session-history-row').all().map((row) => row.element().textContent).join()).toContain('notes on'), 10_000);
    keydown(search.element() as HTMLElement, 'Enter');
    await vi.waitFor(() => expect(mocks.importLocalSession).toHaveBeenCalledOnce());
    expect(mocks.restore).not.toHaveBeenCalled();
    expect(mocks.syncProjects).not.toHaveBeenCalled();
  });

  it('clears the keyboard target immediately while the next search is debouncing', async () => {
    const id = 'abcdef123456';
    const archived = gugu({ key: 'gugu:' + id, status: 'archived', archivedAt: NOW });
    mocks.listDirectories.mockResolvedValue(directoryPageOf([dir({ key: WEBAPP_SECTION, sessions: [archived] })]));
    render();
    const search = screen.getByTestId('session-history-search');
    await search.fill(id);
    await expect.element(search).toHaveAttribute('aria-expanded', 'true');
    const input = search.element() as HTMLInputElement;
    expect(input.getAttribute('aria-activedescendant')).toContain(id);
    await search.fill('other');
    keydown(input, 'Enter');
    expect(directoryParams().at(-1)?.query).toBe(id);
    expect(input.getAttribute('aria-activedescendant')).toBeNull();
    expect(mocks.restore).not.toHaveBeenCalled();
  });

  it('waits for the first visible page before Enter can restore a local ID match', async () => {
    const id = '123456abcdef';
    const archived = gugu({ key: 'gugu:' + id, status: 'archived', archivedAt: NOW });
    const remote = Promise.withResolvers<SessionHistoryDirectoryPage>();
    mocks.remoteListDirectories.mockReturnValue(remote.promise);
    mocks.listDirectories.mockResolvedValue(directoryPageOf([dir({ key: WEBAPP_SECTION, sessions: [archived] })]));
    render();
    const search = screen.getByTestId('session-history-search');
    await search.fill(id);
    await vi.waitFor(() => expect(directoryParams().at(-1)?.query).toBe(id));
    await new Promise<void>(resolve => requestAnimationFrame(() => requestAnimationFrame(() => resolve())));
    const input = search.element() as HTMLInputElement;
    expect(screen.getByTestId('session-history-row').all()).toHaveLength(0);
    expect(screen.getByText('正在查找会话…').all()).toHaveLength(1);
    keydown(input, 'Enter');
    expect(input.getAttribute('aria-activedescendant')).toBeNull();
    expect(mocks.restore).not.toHaveBeenCalled();
    remote.resolve(directoryPageOf([]));
    await vi.waitFor(() => expect(rowKeys()).toEqual(['gugu:' + id]));
    keydown(input, 'Enter');
    await vi.waitFor(() => expect(mocks.restore).toHaveBeenCalledOnce());
  });

  it('reads a page without a local index once', async () => {
    mocks.listDirectories.mockResolvedValue(directoryPageOf(DIRS, { local: null }));
    render();
    await vi.waitFor(() => expect(screen.getByTestId('session-history-section').all().length).toBeGreaterThan(0));
    await new Promise((resolve) => setTimeout(resolve, 700));
    expect(directoryParams().map(({ mode }) => mode)).toEqual(['cached']);
  });

  it('恢复页按已归档请求、主进程不读本机原件时,不说「读不了」;导入页读不了才说', async () => {
    mocks.listDirectories.mockResolvedValue(directoryPageOf(DIRS, { local: null }));
    render();
    await vi.waitFor(() => expect(screen.getByTestId('session-history-section').all().length).toBeGreaterThan(0));
    const unavailable = () => screen.getByText('无法读取这台电脑上各类智能体的会话');
    await expect.element(unavailable()).not.toBeInTheDocument();
    await tab('import');
    await expect.element(unavailable()).toBeInTheDocument();
  });

  it('只画看得见的那一段行', async () => {
    const many = Array.from({ length: 1000 }, (_, i) => gugu({ key: `gugu:m${i}`, title: `m${i}`, status: 'archived', archivedAt: NOW - i }));
    mocks.listDirectories.mockResolvedValue(directoryPageOf([
      dir({ key: WEBAPP_SECTION, sessionCount: 1000, countsByStatus: { active: 0, archived: 1000, 'not-imported': 0 }, sessions: many }),
    ]));
    render();
    await expandUntil(() => expect(rowKeys()).toContain('gugu:m0'));
    expect(screen.getByTestId('session-history-row').all().length).toBeLessThanOrEqual(GROW_CAP);
  });

  it('导入默认不勾选;勾几条一起导入,批量留在面板里报账', async () => {
    mocks.listDirectories.mockResolvedValue(directoryPageOf([DIRS[1]]));
    mocks.importLocalSession.mockResolvedValue({ projectId: 'p1', sessionId: 'c1', workingDirectory: '/w', alreadyImported: false });
    render();
    await tab('import');
    await expandUntil(() => expect(screen.getByTestId('session-history-row').all()).toHaveLength(2));
    for (const box of screen.getByTestId('session-history-checkbox').all()) {
      expect(box.element().getAttribute('data-state')).toBe('off');
    }
    mocks.list.mockResolvedValue(pageOf(BILLING_ROWS));
    (screen.getByTestId('session-history-section-check').element() as HTMLElement).click();
    await expect.element(screen.getByTestId('session-history-bulk-count')).toHaveTextContent('已选 2 条');
    click('session-history-bulk-import');
    await expect.element(screen.getByTestId('import-session-summary')).toBeVisible();
    expect(mocks.importLocalSession).toHaveBeenCalledTimes(2);
    expect(mocks.openLink).not.toHaveBeenCalled();
    expect(onLeave).not.toHaveBeenCalled();
    // 导入的报账只属于「导入」页。
    await tab('restore');
    await expect.element(screen.getByTestId('import-session-summary')).not.toBeInTheDocument();
  });

  it('aggregates offline and failed directory reads, and keeps the offline machine selectable', async () => {
    mocks.remoteListDirectories.mockImplementation((machine: string) => machine === 'dev-d22'
      ? Promise.reject(new Error('raw RPC after 12000 ms'))
      : Promise.resolve(directoryPageOf([], { directories: [] })));
    render();
    const banner = screen.getByTestId('machine-connection-notice');
    await expect.element(banner).toHaveTextContent('2 台机器暂时连不上');
    await expect.element(banner).not.toHaveTextContent('12000');
    await banner.getByRole('button', { expanded: false }).click();
    await expect.element(banner.getByText('off离线。')).toBeVisible();
    await expect.element(banner.getByText('暂时连不上d22。')).toBeVisible();

    click('session-history-machine');
    const offline = screen.getByTestId('session-history-machine-dev-off');
    await expect.element(offline).toBeVisible();
    await expect.element(offline).toHaveTextContent('离线');
    expect(offline.element().matches('[aria-disabled="true"], :disabled')).toBe(false);
    expect(offline.element().parentElement?.lastElementChild).toBe(offline.element());
    await offline.click();
    await expect.element(screen.getByTestId('machine-connection-empty')).toBeVisible();
  });

  it('does not claim an empty agent history when any machine in view is offline', async () => {
    const offline = remoteHostsStore.hosts.get('dev-off');
    if (!offline) throw new Error('Expected the offline machine fixture');
    runInAction(() => remoteHostsStore.hosts.delete('dev-off'));
    try {
      setLocalePreference('en-US');
      mocks.listDirectories.mockResolvedValue(directoryPageOf([], { directories: [] }));
      render();
      const empty = screen.getByTestId('session-history-empty');
      await expect.element(empty).toHaveTextContent('Nothing archived');
      await expect.element(screen.getByTestId('machine-connection-notice')).not.toBeInTheDocument();

      runInAction(() => remoteHostsStore.hosts.set('dev-off', offline));
      await expect.element(screen.getByTestId('machine-connection-notice')).toHaveTextContent('off is offline.');
      await expect.element(empty).not.toBeInTheDocument();
    } finally {
      runInAction(() => remoteHostsStore.hosts.set('dev-off', offline));
    }
  });

  it('k4/k5 routes find by focus while the real history SearchInput stays mounted', async () => {
    const findShortcut = isMacHost() ? '{Meta>}f{/Meta}' : '{Control>}f{/Control}';
    render(<><KeyboardDispatcher /><TranscriptFindControl /></>);
    await expect.element(screen.getByTestId('session-history-search')).toBeVisible();
    const history = screen.getByTestId('session-history-search').element();
    // 搜索框后面是「时间」(第 2 稿筛选栏:搜索 → 时间 → 筛选 → 机器)。
    const filter = screen.getByTestId('session-history-time').element() as HTMLElement;
    await screen.getByTestId('session-history-search').click();
    await userEvent.keyboard('{Tab}');
    expect(document.activeElement).toBe(filter);
    await userEvent.keyboard(findShortcut);
    await vi.waitFor(() => expect(document.activeElement).toBe(history));
    const transcript = screen.getByTestId('transcript-find-focus').element() as HTMLElement;
    await screen.getByTestId('transcript-find-focus').click();
    expect(document.activeElement).toBe(transcript);
    await userEvent.keyboard(findShortcut);
    await vi.waitFor(() => expect(document.activeElement?.getAttribute('placeholder')).toMatch(/Find|查找/));
    expect(document.activeElement).not.toBe(history);
    expect(screen.getByTestId('session-history-search').all()).toHaveLength(1);
  });

  it('默认一目录一节、收起:节头有名字 / agent 图标 / 各状态条数;点开按主进程给的顺序两行一条,动作按状态', async () => {
    render();
    const list = screen.getByTestId('session-history-list');
    await vi.waitFor(() => expect(list.getByTestId('session-history-section').all()).toHaveLength(2));
    const sections = list.getByTestId('session-history-section').all();
    // 咕咕行与原件一样,按「机器 · 目录」一节。
    expect(sections.map((s) => s.element().getAttribute('data-section-key'))).toEqual([`dir:local:${WEBAPP}`, `dir:local:${BILLING}`]);
    await expect.element(list.getByText('webapp', { exact: true })).toBeVisible();
    // 目录一节的名字 = 目录末级名(参照页就是一个词);完整路径在 title 上。
    await expect.element(list.getByText('billing-service', { exact: true })).toBeVisible();
    expect(
      list.getByTestId('session-history-section-name').all().map((el) => el.element().getAttribute('title'))
    ).toEqual([WEBAPP, BILLING]);
    // 第 2 稿:节默认收起,一行都不画;节头一行写各状态几条(当前筛选下)。
    expect(list.getByTestId('session-history-section-head').all().map((h) => h.element().getAttribute('aria-expanded'))).toEqual(['false', 'false']);
    expect(screen.getByTestId('session-history-row').all()).toHaveLength(0);
    expect(list.getByTestId('session-history-section-count').all().map((el) => el.element().textContent)).toEqual([
      '活跃 1 条，已归档 1 条',
      '未导入 2 条',
    ]);
    // 节头的 agent 图标:webapp 那节两个 provider。
    expect(sections[0].getByTestId('session-history-section-agents').getByTestId('agent-icon').all().map((el) => el.element().getAttribute('data-agent-id'))).toEqual(['claude', 'codex']);
    expect(mocks.list).not.toHaveBeenCalled();

    // 点开:节内的行顺序照主进程给的,两行 = 标题 / 时间(模板),动作按状态;session id、父子范围只在详情里。
    await expandUntil(() => expect(rowKeys()).toEqual(ROWS.map((row) => row.key)));
    expect(screen.getByTestId('session-history-row').all().map((row) => row.element().getAttribute('data-status'))).toEqual([
      'archived', 'active', 'not-imported', 'not-imported',
    ]);
    expect(list.getByText('派出 2 个子任务', { exact: false }).all()).toHaveLength(0);
    // 第二行是绝对时间,年份总写(「2026年8月20日 19:46」,与界面其它日期同一种写法)。
    expect(screen.getByTestId('session-history-row').first().element().querySelector('time')?.textContent).toMatch(
      /^\d{4}年\d{1,2}月\d{1,2}日 \d{2}:\d{2}$/
    );
    // 状态不另贴标签(动作钮就是状态)。勾选框在行首那一格,平时透明。
    expect(list.getByText('已归档', { exact: true }).all()).toHaveLength(0);
    const boxes = screen.getByTestId('session-history-checkbox').all();
    expect(boxes).toHaveLength(4);
    expect(boxes.every((box) => box.element().className.includes('opacity-0'))).toBe(true);
    const actions = list.getByTestId('session-history-action').all();
    expect(actions.map((action) => action.element().textContent)).toEqual(['恢复', '打开', '导入', '导入']);
    await expect.element(screen.getByTestId('session-history-total')).toHaveTextContent('共 2 个目录');
    // 再点节头收起。
    (list.getByTestId('session-history-section-head').first().element() as HTMLElement).click();
    await vi.waitFor(() => expect(rowKeys()).toEqual(BILLING_ROWS.map((row) => row.key)));
  });

  it('「咕咕独立智能体」那一节:节名是「咕咕独立智能体」,不把内部 key 当路径露出来', async () => {
    const home = dir({ key: SESSION_HOME_SECTION_KEY, sessionCount: 1, sessions: [local({ key: 'local:th-1', title: '独立任务里跑的', directory: '/Users/me/gugu-a-profile/task-home' })] });
    mocks.listDirectories.mockResolvedValue(
      directoryPageOf([home, DIRS[1]], { directories: [...DIRECTORIES, { directory: SESSION_HOME_SECTION_KEY, projectName: null, count: 1 }] })
    );
    render();
    await vi.waitFor(() => expect(screen.getByTestId('session-history-section').all()).toHaveLength(2));
    const name = screen.getByTestId('session-history-section-name').first();
    await expect.element(name).toHaveTextContent('咕咕独立智能体');
    expect(name.element().getAttribute('title')).toBeNull();
  });

  it('筛选菜单(状态或来源 / 排序)与搜索都传给主进程,渲染层自己不排;触发钮写着生效的筛选', async () => {
    render();
    await vi.waitFor(() => expect(screen.getByTestId('session-history-section').all()).toHaveLength(2));
    // 点开的节换筛选也照旧开着(第 2 稿)。
    await expandUntil(() => expect(rowKeys()).toHaveLength(4));
    await pick('session-history-filter', 'session-history-filter-status-all');
    await vi.waitFor(() => expect(directoryParams().at(-1)?.status).toBeUndefined());
    await tab('import');
    await pick('session-history-filter', 'session-history-filter-source-codex');
    await vi.waitFor(() => expect(directoryParams().some((p) => p.source === 'codex')).toBe(true));
    await pick('session-history-filter', 'session-history-filter-source-all');
    await vi.waitFor(() => expect(directoryParams().at(-1)?.source).toBeUndefined());
    await pick('session-history-filter', 'session-history-filter-sort-title');
    await vi.waitFor(() => expect(directoryParams().some((p) => p.sort === 'title')).toBe(true));
    await screen.getByTestId('session-history-search').fill('幂等');
    await vi.waitFor(() => expect(directoryParams().some((p) => p.query === '幂等')).toBe(true));
    // 排序键换了,DOM 顺序仍是主进程返回的顺序(mock 一直返回同一页)——渲染层没有自己排。
    expect(rowKeys()).toEqual(ROWS.map((row) => row.key));
  });

  it.each(['zh-CN', 'en-US'] as const)('history source labels fit on one line inside the fixed 240px menu (%s)', async locale => {
    setLocalePreference(locale);
    render();
    await tab('import');
    await screen.getByTestId('session-history-filter').click();
    const source = screen.getByTestId('session-history-filter-source-claude-code');
    await expect.element(source).toBeVisible();
    await expect.element(source).toHaveTextContent('Claude Code');
    const popup = source.element().closest<HTMLElement>('[role="menu"]')!;
    await waitForEntranceSettled(popup);
    expect(popup.getBoundingClientRect().width).toBe(240);
    const label = source.element().querySelector<HTMLElement>('.gg-menu-item-label')!;
    expect(getComputedStyle(label).whiteSpace).toBe('nowrap');
    expect(label.scrollWidth).toBeLessThanOrEqual(label.clientWidth);
    expect(source.element().querySelector('[title]')).toBeNull();
    const capture = import.meta.env.VITE_MENU_WIDTH_CAPTURE;
    if (capture) {
      const name = `${locale}-history-source`;
      await page.screenshot({ element: popup, path: `__screenshots__/menu-width-unify/${capture}/${name}.png` });
    }
  });

  const scrollToListEnd = () => (screen.getByTestId('session-history-total').element().parentElement as HTMLElement).scrollIntoView();

  it('滚动加载:目录多于已带回的,滚到底把 limit 放大交给主进程(❌ 翻页、❌ offset)', async () => {
    const many = Array.from({ length: 50 }, (_, i) => dir({ key: `/d/${i}`, sessionCount: 1, sessions: [gugu({ key: `gugu:c${i}`, title: `c${i}`, directory: `/d/${i}`, gugu: { projectId: `p-${i}`, sessionId: `c${i}`, runtime: 'acp' } })] }));
    mocks.listDirectories.mockResolvedValue(directoryPageOf(many, { matched: 250 }));
    render();
    await expect.element(screen.getByTestId('session-history-total')).toHaveTextContent('共 50 个目录');
    expect(directoryParams().every((p) => p.limit === 50 && p.offset === undefined)).toBe(true);
    // Scroll on every check: once rendered, the list puts its cursor row (the first one) into view, and when that lands
    // after our scroll it takes the list back to the top before the end-of-list marker is seen (#2578).
    await vi.waitFor(() => {
      scrollToListEnd();
      expect(directoryParams().some((p) => p.limit === 100 && p.offset === undefined)).toBe(true);
    });
    expect(screen.getByTestId('session-history-page').all()).toHaveLength(0);
  });

  // A slow machine must not hold back scrolling through what the others brought back (it gated on "any machine reading").
  it('滚动加载:另一台机器的第一页还没回来,滚到底照样把 limit 放大', async () => {
    const many = Array.from({ length: 50 }, (_, i) => dir({ key: `/d/${i}`, sessionCount: 1, sessions: [gugu({ key: `gugu:c${i}`, title: `c${i}`, directory: `/d/${i}`, gugu: { projectId: `p-${i}`, sessionId: `c${i}`, runtime: 'acp' } })] }));
    mocks.listDirectories.mockResolvedValue(directoryPageOf(many, { matched: 250 }));
    // The other machines answer only when the test lets them: the order of events is asserted, never a time.
    const held: Array<() => void> = [];
    mocks.remoteListDirectories.mockImplementation(() => new Promise((resolve) => { held.push(() => resolve(directoryPageOf([], { directories: [] }))); }));
    try {
      render();
      // The first draw waits a bounded moment for every machine (FIRST_DRAW_WAIT_MS), then draws what is there.
      await vi.waitFor(() => expect(screen.getByTestId('session-history-total').element().textContent).toContain('50'), { timeout: 10_000 });
      // Another machine was asked and has not answered.
      expect(held.length).toBeGreaterThan(0);
      await vi.waitFor(() => {
        scrollToListEnd();
        expect(directoryParams().some((p) => p.limit === 100)).toBe(true);
      }, { timeout: 10_000 }); // a ceiling on waiting, not a speed claim: the remote stays unanswered until the finally
    } finally {
      for (const answer of held) answer();
    }
  });

  it.each([
    ['zh-CN', '读取失败：imp-8.jsonl 不存在或无法读取'],
    ['en-US', 'Failed to read: imp-8.jsonl is missing or cannot be read'],
  ] as const)('预览读不到文件(%s):按界面语言说人话,只带文件名,❌ 硬编码中文或完整路径(#3447)', async (locale, sentence) => {
    setLocalePreference(locale);
    // 主进程只递原因码 + 文件名(完整路径只进它的日志);本机 IPC 再套外壳和类名(真 Electron 45 实测的整句)。
    mocks.previewLocalSession.mockRejectedValue(
      new Error("Error invoking remote method 'sessionImport.previewLocalSession': TranscriptAccessError: transcript-unreadable:imp-8.jsonl")
    );
    render();
    await expandUntil(() => expect(screen.getByTestId('session-history-row').all()).toHaveLength(4));
    // 第三行是 not-imported:点开就读预览。
    (screen.getByTestId('session-history-row').all()[2].element() as HTMLElement).click();
    const detail = screen.getByTestId('session-history-detail');
    await expect.element(detail.getByText(sentence)).toBeVisible();
    const error = detail.getByText(sentence).element().textContent ?? '';
    expect(error).not.toContain('/');
    if (locale === 'en-US') expect(error).not.toMatch(/[㐀-鿿]/u);
  });

  it.each([
    ['zh-CN', '导入失败：无法打开文件夹 webapp：咕咕没有读取它的权限'],
    ['en-US', 'Import failed: The folder webapp could not be opened: Gugu does not have permission to read it'],
  ] as const)('导入时文件夹读不了(%s):界面说「文件夹 X 无法作为项目打开：<本地化原因>」,❌ 完整路径或原始报错(#3447)', async (locale, sentence) => {
    setLocalePreference(locale);
    // 主进程抛 `<码>:<文件夹名>`,本机 IPC 再套外壳(完整目录与原始 EACCES 只进它的日志)。
    mocks.importLocalSession.mockRejectedValue(
      new Error("Error invoking remote method 'sessionImport.importLocalSession': Error: project-permission-denied:webapp")
    );
    render();
    await expandUntil(() => expect(screen.getByTestId('session-history-row').all()).toHaveLength(4));
    // 第三行是 not-imported:它的动作是「导入」。
    (screen.getByTestId('session-history-action').all()[2].element() as HTMLElement).click();
    await expect.element(screen.getByText(sentence)).toBeVisible();
    expect(screen.getByText(sentence).element().textContent).not.toMatch(/EACCES|\/work|\/Users/);
  });

  it('点一行展开详情(咕咕行含 session id),再点收起;已归档的行:恢复走唯一路径并刷新', async () => {
    // 主进程的 restoreSession 每放回一条都发一次 archivedAt: null 的 session:changed;面板靠它刷新(#6956)。
    mocks.restore.mockImplementation(async (ref: { projectId: string; sessionId: string }) => {
      emitFrom(null, 'session:changed', { ...ref, changes: { archivedAt: null } });
    });
    mocks.listDirectories.mockResolvedValue(
      directoryPageOf([{ ...DIRS[0], sessions: [{ ...WEBAPP_ROWS[0], providerSessionId: 'sess-zebra-42' }, WEBAPP_ROWS[1]] }, DIRS[1]])
    );
    render();
    await expandUntil(() => expect(screen.getByTestId('session-history-row').all()).toHaveLength(4));
    const first = screen.getByTestId('session-history-row').first();
    (first.element() as HTMLElement).click();
    await expect.element(screen.getByTestId('session-history-detail')).toBeVisible();
    await expect.element(screen.getByTestId('session-history-detail').getByText('sess-zebra-42')).toBeVisible();
    await expect.element(screen.getByTestId('session-history-detail').getByText('会话 ID', { exact: true })).toBeVisible();
    await expect.element(screen.getByTestId('session-history-search')).toHaveAttribute('placeholder', '搜索智能体或会话 ID');
    (first.element() as HTMLElement).click();
    await vi.waitFor(() => expect(screen.getByTestId('session-history-detail').all()).toHaveLength(0));

    const callsBefore = mocks.listDirectories.mock.calls.length;
    (screen.getByTestId('session-history-action').first().element() as HTMLElement).click();
    await vi.waitFor(() =>
      expect(mocks.restore).toHaveBeenCalledWith({ projectId: 'p1', sessionId: 'zebra' })
    );
    await vi.waitFor(() => expect(mocks.listDirectories.mock.calls.length).toBeGreaterThan(callsBefore));
  });

  it('shows the verification count instead of an empty list until the claim check finishes', async () => {
    const offline = remoteHostsStore.hosts.get('dev-off')!;
    runInAction(() => remoteHostsStore.hosts.delete('dev-off'));
    try {
      setLocalePreference('en-US');
      let pending = 320;
      mocks.listDirectories.mockImplementation(async (params: SessionHistoryDirectoryParams) => {
        if (params.source !== 'codex') return directoryPageOf([DIRS[0]]);
        return directoryPageOf(pending ? [] : [dir({ key: BILLING, sessionCount: 1, sessions: [BILLING_ROWS[0]] })], {
          local: { discovered: 320, indexed: 320, pending, codexPending: pending, stale: params.mode === 'cached' },
        });
      });
      render();
      await vi.waitFor(() => expect(screen.getByTestId('session-history-section').all()).toHaveLength(1));
      await tab('import');
      await pick('session-history-filter', 'session-history-filter-source-codex');
      await expect.element(screen.getByTestId('session-history-verifying')).toHaveTextContent('Verifying 320 Codex sessions');
      expect(screen.getByTestId('session-history-empty').all()).toHaveLength(0);
      pending = 0;
      emitFrom(null, 'session-import:codex-claims-changed', undefined);
      await expandUntil(() => expect(rowKeys()).toHaveLength(1));
      expect(screen.getByTestId('session-history-verifying').all()).toHaveLength(0);
    } finally {
      runInAction(() => remoteHostsStore.hosts.set('dev-off', offline));
    }
  });

  it('refreshes the open history when background verification rejects a Codex claim', async () => {
    render();
    await expandUntil(() => expect(screen.getByTestId('session-history-row').all()).toHaveLength(4));
    await vi.waitFor(() => expect(mocks.listDirectories.mock.calls.map(([params]) => params.mode)).toEqual(['cached', 'fresh']));
    const before = mocks.listDirectories.mock.calls.length;
    emitFrom(null, 'session-import:codex-claims-changed', undefined);
    await vi.waitFor(() => expect(mocks.listDirectories.mock.calls.length).toBeGreaterThan(before));
  });

  it('#6956 面板开着时在别处归档(手机、侧栏、agent):跟着问得到的每台机器的 session:changed 重拉;别的字段、离线的机器不重拉', async () => {
    render();
    await expandUntil(() => expect(screen.getByTestId('session-history-row').all()).toHaveLength(4));
    const calls = () => mocks.listDirectories.mock.calls.length;
    // Opening reads twice by itself: the cache first, then one scan of the disk (gugu-dev#1487).
    await vi.waitFor(() => expect(mocks.listDirectories.mock.calls.map(([params]) => params.mode)).toEqual(['cached', 'fresh']));
    const before = calls();
    // 只改了标题;离线的那台(没有订它):都不重拉。
    emitFrom(null, 'session:changed', { sessionId: 'alpha', projectId: 'p1', changes: { title: '改了个名' } });
    emitFrom('dev-off', 'session:changed', { sessionId: 'r1', projectId: 'rp', changes: { archivedAt: '2026-10-06 15:10:05' } });
    await new Promise((resolve) => setTimeout(resolve, 300));
    expect(calls()).toBe(before);

    // 手机把 alpha 归档了:主进程发 archivedAt ⇒ 面板重拉,那一行的动作从「打开」换成「恢复」(❌ 还写着打开,点下去等满超时)。
    mocks.listDirectories.mockResolvedValue(
      directoryPageOf([
        { ...DIRS[0], sessions: [WEBAPP_ROWS[0], { ...WEBAPP_ROWS[1], status: 'archived', archivedAt: NOW }] },
        DIRS[1],
      ])
    );
    emitFrom(null, 'session:changed', { sessionId: 'alpha', projectId: 'p1', changes: { archivedAt: '2026-10-06 15:10:05' } });
    await vi.waitFor(() => expect(calls()).toBeGreaterThan(before));
    await vi.waitFor(() =>
      expect(screen.getByTestId('session-history-action').all().map((a) => a.element().textContent)).toEqual([
        '恢复', '恢复', '导入', '导入',
      ])
    );
    // 别的机器上归档的:那台问得到,它的那一路也重拉。
    const d22Calls = () => mocks.remoteListDirectories.mock.calls.filter(([machine]) => machine === 'dev-d22').length;
    const d22Before = d22Calls();
    emitFrom('dev-d22', 'session:changed', { sessionId: 'r1', projectId: 'rp', changes: { archivedAt: '2026-10-06 15:10:05' } });
    await vi.waitFor(() => expect(d22Calls()).toBeGreaterThan(d22Before));
  });

  it('活跃的行:打开 = 进这条会话并打开它', async () => {
    render();
    await expandUntil(() => expect(screen.getByTestId('session-history-action').all()).toHaveLength(4));
    (screen.getByTestId('session-history-action').nth(1).element() as HTMLElement).click();
    await vi.waitFor(() =>
      expect(mocks.openLink).toHaveBeenCalledWith({ kind: 'session', sessionId: 'alpha', projectId: 'p1' })
    );
  });

  it.each([['Enter', 13], ['Enter', 229], ['ArrowUp', 38]] as const)('leaves %s (%i) to the IME without opening or importing a session', async (key, keyCode) => {
    render();
    await expandUntil(() => expect(screen.getByTestId('session-history-row').all()).toHaveLength(4));
    mocks.importLocalSession.mockResolvedValue({ projectId: 'p1', sessionId: 'c1', workingDirectory: '/w', alreadyImported: false });
    const search = screen.getByTestId('session-history-search').element() as HTMLInputElement;
    search.focus();
    for (const target of ['gugu:alpha', 'local:codex-1']) {
      keydown(search, 'ArrowDown');
      await vi.waitFor(() => expect(search.getAttribute('aria-activedescendant')).toContain(target));
    }
    const event = new KeyboardEvent('keydown', { key, keyCode, isComposing: keyCode !== 229, bubbles: true, cancelable: true });
    await act(async () => { search.dispatchEvent(event); });
    expect(mocks.importLocalSession).not.toHaveBeenCalled();
    expect(mocks.openLink).not.toHaveBeenCalled();
    expect(search.getAttribute('aria-activedescendant')).toContain('local:codex-1');
    expect(event.defaultPrevented).toBe(false);
  });

  it('未导入的行:方向键 + 回车导入光标那条', async () => {
    render();
    await expandUntil(() => expect(screen.getByTestId('session-history-row').all()).toHaveLength(4));
    mocks.importLocalSession.mockImplementation((_params: { providerSessionId: string }) =>
      Promise.resolve({
        projectId: 'p1', sessionId: 'c1', workingDirectory: '/w', alreadyImported: false,
      })
    );
    const searchEl = screen.getByTestId('session-history-search').element() as HTMLInputElement;
    searchEl.focus();
    // 光标从第一行(zebra)起:两下到 codex-1,两下之间等一帧 —— 同一帧里第二下读到的还是旧光标。
    keydown(searchEl, 'ArrowDown');
    await vi.waitFor(() => expect(searchEl.getAttribute('aria-activedescendant')).toContain('gugu:alpha'));
    keydown(searchEl, 'ArrowDown');
    await vi.waitFor(() => expect(searchEl.getAttribute('aria-activedescendant')).toContain('local:codex-1'));
    keydown(searchEl, 'Enter');
    await vi.waitFor(() =>
      expect(mocks.importLocalSession).toHaveBeenCalledWith(expect.objectContaining({ providerSessionId: 'codex-1', engine: 'codex' }))
    );
    await vi.waitFor(() => expect(mocks.openLink).toHaveBeenCalledWith({ kind: 'session', sessionId: 'c1', projectId: 'p1' }));

  });

  it('搜索词是某条的 session id 前缀:光标直接落在那条并上色', async () => {
    render();
    await expandUntil(() => expect(screen.getByTestId('session-history-row').all()).toHaveLength(4));
    const searchEl = screen.getByTestId('session-history-search').element() as HTMLInputElement;
    await screen.getByTestId('session-history-search').fill('codex-2');
    await vi.waitFor(() => expect(directoryParams().some((p) => p.query === 'codex-2')).toBe(true));
    await vi.waitFor(() => expect(searchEl.getAttribute('aria-activedescendant')).toContain('local:codex-2'));
    const hit = screen.getByTestId('session-history-row').nth(3).element();
    expect(hit.getAttribute('data-row-key')).toBe('local:codex-2');
    expect(hit.className).toContain('bg-row-selected');
    // 短词只是普通关键词,不抢光标。
    await screen.getByTestId('session-history-search').fill('cod');
    await vi.waitFor(() => expect(directoryParams().some((p) => p.query === 'cod')).toBe(true));
    await vi.waitFor(() => expect(searchEl.getAttribute('aria-activedescendant')).toContain('gugu:zebra'));
  });

  // owner 2026-11-24「每次点进去都跳」: the pages live in the replica, so coming back draws the last complete page on the
  // first frame, while the new read is still on its way (❌ a loading frame, then one machine, then the next).
  it('再进页:首帧就是上次那份完整的页,不等这一次的读', async () => {
    render();
    await expandUntil(() => expect(rowKeys()).toEqual(ROWS.map((row) => row.key)), 10_000);
    root?.unmount();
    container?.remove();
    // This visit's reads never answer: whatever is drawn comes from the last visit.
    mocks.listDirectories.mockImplementation(() => new Promise(() => undefined));
    mocks.remoteListDirectories.mockImplementation(() => new Promise(() => undefined));
    render();
    // The list's first commit already carries the rows (❌ a loading frame first).
    await vi.waitFor(() => expect(container?.querySelector('[data-testid="session-history-list"]')).not.toBeNull());
    // 节默认收起:首帧就是上次那两节(❌ 先一帧空的),点开就是上次的行。
    expect(screen.getByTestId('session-history-section').all().map((s) => s.element().getAttribute('data-section-key'))).toEqual([
      `dir:local:${WEBAPP}`, `dir:local:${BILLING}`,
    ]);
    await expandUntil(() => expect(rowKeys()).toEqual(ROWS.map((row) => row.key)));
    expect(screen.getByTestId('session-history-machine-reading').all()).toHaveLength(0);
  });

  // gugu-dev#1487: the gugu rows are a ~3ms read of the local database; the disk-scanning index round over ~10k native
  // transcripts took ~520ms. The first round reads only the cache, so the list is drawn without waiting for the scan.
  it('冷进页:第 0 轮只读缓存先画,❌ 等本机索引扫盘那一轮', async () => {
    mocks.listDirectories.mockImplementation((params: SessionHistoryDirectoryParams) =>
      params.mode === 'cached'
        ? Promise.resolve(directoryPageOf(DIRS, { local: { discovered: 0, indexed: 0, pending: 0, stale: false } }))
        : new Promise(() => undefined)
    );
    render();
    await expandUntil(() => expect(rowKeys()).toEqual(ROWS.map((row) => row.key)), 10_000);
    expect(mocks.listDirectories.mock.calls[0]?.[0]).toMatchObject({ mode: 'cached' });
    // The scan follows; until it answers there is no progress to count.
    await vi.waitFor(() => expect(mocks.listDirectories.mock.calls.some(([params]) => params.mode === 'fresh')).toBe(true));
    expect(screen.getByTestId('session-history-progress').element().textContent).not.toMatch(/\d+\/\d+/);
  });

  it('reopening a fully indexed list goes to the disk at once and never says it is indexing', async () => {
    render();
    await vi.waitFor(() => expect(directoryParams().map(({ mode }) => mode)).toEqual(['cached', 'fresh']));
    await vi.waitFor(() => expect(screen.getByTestId('session-history-progress').all()).toHaveLength(0));
    root?.unmount();
    container?.remove();
    mocks.listDirectories.mockClear();
    const progressSeen: boolean[] = [];
    const observer = new MutationObserver(() => { progressSeen.push(!!document.querySelector('[data-testid="session-history-progress"]')) });
    observer.observe(document.body, { subtree: true, childList: true });
    render();
    await vi.waitFor(() => expect(directoryParams().map(({ mode }) => mode)).toEqual(['fresh']));
    await new Promise((resolve) => setTimeout(resolve, 600));
    observer.disconnect();
    expect(directoryParams().map(({ mode }) => mode)).toEqual(['fresh']);
    expect(progressSeen).not.toContain(true);
  });

  it('晚到的机器:已画的节不动,它带来的新节接在最后,先写一句在读哪台', async () => {
    const held: Array<() => void> = [];
    const remoteRow = gugu({ key: 'gugu:late', title: 'd22 上晚到的任务', directory: '/home/alice/late', updatedAt: NOW, gugu: { projectId: 'rlate', sessionId: 'late', runtime: 'acp' } });
    mocks.remoteListDirectories.mockImplementation((machine: string) =>
      machine === 'dev-d22'
        ? new Promise((resolve) => { held.push(() => resolve(directoryPageOf([dir({ key: '/home/alice/late', sessionCount: 1, updatedAt: NOW, sessions: [remoteRow] })]))); })
        : Promise.resolve(directoryPageOf([], { directories: [] }))
    );
    try {
      render();
      // a ceiling on waiting, not a speed claim: d22 stays unanswered past the first-draw wait.
      await vi.waitFor(() => expect(screen.getByTestId('session-history-machine-reading').all()).toHaveLength(1), { timeout: 10_000 });
      const drawn = screen.getByTestId('session-history-section').all().map((s) => s.element().getAttribute('data-section-key'));
      expect(drawn).toEqual([`dir:local:${WEBAPP}`, `dir:local:${BILLING}`]);
      for (const answer of held.splice(0)) answer();
      // d22's section is the newest by time, yet it lands after the sections already on screen.
      await vi.waitFor(() =>
        expect(screen.getByTestId('session-history-section').all().map((s) => s.element().getAttribute('data-section-key'))).toEqual([
          ...drawn, 'dir:dev-d22:/home/alice/late',
        ])
      );
      expect(screen.getByTestId('session-history-machine-reading').all()).toHaveLength(0);
    } finally {
      for (const answer of held) answer();
    }
  });

  it('恢复 / 导入作用在行所在的机器上:d22 的已归档行先挂上 d22 再恢复,本机的不挂;d22 的原件导入建在 d22', async () => {
    const archived = gugu({ key: 'gugu:remote-z', title: 'd22 上归档的', status: 'archived', archivedAt: NOW, directory: '/home/alice/api', projectName: 'api', updatedAt: NOW - 60 * 1000, gugu: { projectId: 'rp2', sessionId: 'remote-z', runtime: 'acp' } });
    const original = local({ key: 'local:remote-1', title: 'd22 上聊过的一条', directory: '/home/alice/scratch' });
    mocks.remoteListDirectories.mockImplementation((machine: string) =>
      Promise.resolve(
        machine === 'dev-d22'
          ? directoryPageOf([
              dir({ key: '/home/alice/api', projectName: 'api', sessionCount: 1, updatedAt: archived.updatedAt, sessions: [archived] }),
              dir({ key: '/home/alice/scratch', sessionCount: 1, sessions: [original] }),
            ])
          : directoryPageOf([], { directories: [] })
      )
    );
    render();
    await expandUntil(() => expect(rowKeys()).toContain('dev-d22/gugu:remote-z'));
    const rowAction = (key: string) =>
      screen.getByTestId('session-history-row').all().find((row) => row.element().getAttribute('data-row-key') === key)!
        .getByTestId('session-history-action').element() as HTMLElement;
    // 另一台机器上的目录一节:节头标着它的机器。
    await expect.element(screen.getByTestId('session-history-section-machine').first()).toHaveTextContent('d22');

    rowAction('dev-d22/gugu:remote-z').click();
    await vi.waitFor(() => expect(mocks.restore).toHaveBeenCalledWith({ projectId: 'rp2', sessionId: 'remote-z' }));
    expect(mocks.syncProjects).toHaveBeenCalledWith('dev-d22');

    mocks.syncProjects.mockClear();
    rowAction('gugu:zebra').click();
    await vi.waitFor(() => expect(mocks.restore).toHaveBeenCalledWith({ projectId: 'p1', sessionId: 'zebra' }));
    expect(mocks.syncProjects).not.toHaveBeenCalled();

    rowAction('dev-d22/local:remote-1').click();
    await vi.waitFor(() =>
      expect(mocks.remoteImport).toHaveBeenCalledWith('dev-d22', expect.objectContaining({ providerSessionId: 'remote-1' }))
    );
    expect(mocks.importLocalSession).not.toHaveBeenCalled();
    // With its machine: the one way mounts d22's projects before the task opens (remote-hosts-store.reachProject).
    await vi.waitFor(() => expect(mocks.openLink).toHaveBeenCalledWith({ kind: 'session', sessionId: 'rc', projectId: 'rp', deviceId: 'dev-d22' }));
  });

  it('#6264 只经远程隧道连着的机器:导入的会话进「通用」(那种机器没有终端)', async () => {
    mocks.remoteListDirectories.mockImplementation((machine: string) =>
      Promise.resolve(
        machine === 'dev-tunnel'
          ? directoryPageOf([dir({ key: '/home/alice/api', sessions: [local({ key: 'local:remote-1', title: 'tunnel 上聊过的一条' })] })])
          : directoryPageOf([], { directories: [] })
      )
    );
    render();
    await expandUntil(() => expect(rowKeys()).toContain('dev-tunnel/local:remote-1'));
    await pick('session-history-machine', 'session-history-machine-dev-tunnel');
    await vi.waitFor(() => expect(rowKeys()).toEqual(['dev-tunnel/local:remote-1']));
    click('session-history-action');
    await vi.waitFor(() =>
      expect(mocks.remoteImport).toHaveBeenCalledWith('dev-tunnel', expect.objectContaining({ sessionView: 'general' }))
    );
  });

  // ── 批量(设计稿第 2 稿「范围 × 行为」,owner 2026-11-27 01:16 认可) ──
  /** webapp 一节:30 条已归档 + 2 条活跃;目录页只带回头 20 条(节头勾选要连没展开的一起拿)。 */
  function seedBigSection(activeCount = 2) {
    const archived = Array.from({ length: 30 }, (_, i) =>
      gugu({ key: `gugu:a${i}`, title: `归档的 ${i}`, status: 'archived', archivedAt: NOW - i, updatedAt: NOW - (i + 1) * 60_000 })
    );
    const active = Array.from({ length: activeCount }, (_, i) => gugu({ key: 'gugu:live-' + (i + 1), title: '活跃的 ' + (i + 1) }));
    const all = [...active, ...archived];
    mocks.listDirectories.mockImplementation((params: SessionHistoryDirectoryParams) => {
      const pick = all.filter((row) => !params.status || row.status === params.status);
      const per = params.sessionsPerDirectory ?? 0;
      const counts = { active: pick.filter((r) => r.status === 'active').length, archived: pick.filter((r) => r.status === 'archived').length, 'not-imported': 0 };
      return Promise.resolve(
        directoryPageOf([
          dir({ key: WEBAPP_SECTION, projectName: 'webapp', sessionCount: pick.length, countsBySource: { gugu: pick.length, 'claude-code': 0, codex: 0 }, countsByStatus: counts, providers: ['claude'], sessions: pick.slice(0, per) }),
        ])
      );
    });
    mocks.list.mockImplementation((params: { status?: string; limit?: number }) => {
      const pick = all.filter((row) => !params.status || row.status === params.status);
      return Promise.resolve(pageOf(pick.slice(0, params.limit ?? 50), { matched: pick.length }));
    });
    return { archived, active };
  }
  const bar = () => screen.getByTestId('session-history-bulk');
  const sectionCheck = () => screen.getByTestId('session-history-section-check').first();

  it('节头勾选:收起着也能勾,连没展开的一起选(按当前筛选);底部条按状态给动作,混着选只给两个收窄按钮', async () => {
    seedBigSection();
    render(undefined, 2400);
    await pick('session-history-filter', 'session-history-filter-status-all');
    await vi.waitFor(() => expect(screen.getByTestId('session-history-section-count').first().element().textContent).toBe('活跃 2 条，已归档 30 条'));
    // 只看已归档 ⇒ 节头勾选 = 这一节已归档的 30 条(目录页只带回了 20 条,剩下的按这一节去要)。
    await pick('session-history-filter', 'session-history-filter-status-archived');
    await vi.waitFor(() => expect(screen.getByTestId('session-history-section-count').first().element().textContent).toBe('已归档 30 条'));
    (sectionCheck().element() as HTMLElement).click();
    await expect.element(screen.getByTestId('session-history-bulk-count')).toHaveTextContent('已选 30 条');
    expect(mocks.list).toHaveBeenCalledWith(expect.objectContaining({ directory: WEBAPP_SECTION, status: 'archived', limit: 100_000 }));
    expect(sectionCheck().element().getAttribute('data-state')).toBe('on');
    await expect.element(screen.getByTestId('session-history-section-picked')).toHaveTextContent('已选 30');
    // 全是已归档:恢复 | 永久删除;没有归档、没有「移到项目」。
    expect(bar().element().getAttribute('data-mode')).toBe('single');
    expect(screen.getByTestId('session-history-bulk-restore').all()).toHaveLength(1);
    expect(screen.getByTestId('session-history-bulk-delete').all()).toHaveLength(1);
    expect(screen.getByTestId('session-history-bulk-archive').all()).toHaveLength(0);
    // 点开这一节、取消勾一行 ⇒ 节头横杠(选了一部分);再点节头 = 整节全选。
    await expandUntil(() => expect(screen.getByTestId('session-history-row').all()).toHaveLength(20));
    await expect.element(screen.getByTestId('session-history-section-load-more')).toHaveTextContent('再加载 10 条（还有 10 条没展开）');
    (screen.getByTestId('session-history-checkbox').first().element() as HTMLElement).click();
    await vi.waitFor(() => expect(sectionCheck().element().getAttribute('data-state')).toBe('mixed'));
    (sectionCheck().element() as HTMLElement).click();
    await vi.waitFor(() => expect(sectionCheck().element().getAttribute('data-state')).toBe('on'));
    // Esc 退出多选。
    keydown(screen.getByTestId('session-history-search').element() as HTMLElement, 'Escape');
    await vi.waitFor(() => expect(bar().element().getAttribute('aria-hidden')).toBe('true'));

    // 回到全部状态,勾一条活跃 + 一条已归档 ⇒ 混着选:什么动作都没有,只有说明和两个收窄按钮。
    await pick('session-history-filter', 'session-history-filter-status-all');
    await expandUntil(() => expect(rowKeys()).toContain('gugu:live-1'));
    const rowBox = (key: string) =>
      screen.getByTestId('session-history-row').all().find((row) => row.element().getAttribute('data-row-key') === key)!
        .getByTestId('session-history-checkbox').element() as HTMLElement;
    rowBox('gugu:live-1').click();
    await vi.waitFor(() => expect(bar().element().getAttribute('data-mode')).toBe('single'));
    expect(screen.getByTestId('session-history-bulk-archive').all()).toHaveLength(1);
    rowBox('gugu:a0').click();
    await vi.waitFor(() => expect(bar().element().getAttribute('data-mode')).toBe('mixed'));
    await expect.element(screen.getByTestId('session-history-bulk-mixed')).toHaveTextContent('其中 1 条已归档，没有两边都能做的操作');
    expect(screen.getByTestId('session-history-bulk-archive').all()).toHaveLength(0);
    expect(screen.getByTestId('session-history-bulk-delete').all()).toHaveLength(0);
    click('session-history-bulk-keep-archived');
    await vi.waitFor(() => expect(bar().element().getAttribute('data-mode')).toBe('single'));
    await expect.element(screen.getByTestId('session-history-bulk-count')).toHaveTextContent('已选 1 条');
    expect(screen.getByTestId('session-history-bulk-delete').all()).toHaveLength(1);
    // 「选中筛选出的全部 32 条」:当前筛选下能勾的一共几条(每台数一次,不带行)。
    await expect.element(screen.getByTestId('session-history-bulk-all')).toHaveTextContent('选中筛选出的全部 32 条');
  });

  it('永久删除一条:行上垃圾桶,不弹框,8 秒内可撤销;两条以上问一次(只有取消 / 永久删除),确认后同样先给撤销', async () => {
    const { archived } = seedBigSection();
    mocks.permanentlyDeleteSessions.mockImplementation(async (_machine: string | null, targets: Array<{ projectId: string; sessionId: string }>) => ({
      deleted: targets, failed: [], unreached: [],
    }));
    render(undefined, 2400);
    await expandUntil(() => expect(rowKeys()).toContain('gugu:a0'));
    const trashOf = (key: string) =>
      screen.getByTestId('session-history-row').all().find((row) => row.element().getAttribute('data-row-key') === key)!
        .getByTestId('session-history-trash').element() as HTMLElement;
    trashOf('gugu:a0').click();
    // 不弹框;那一行当场收起,提示条带「撤销」。
    expect(mocks.showModal).not.toHaveBeenCalled();
    await vi.waitFor(() => expect(rowKeys()).not.toContain('gugu:a0'));
    const undoToast = mocks.toast.mock.calls.map(([arg]) => arg).find((arg) => arg.key === 'session-history-permanent-delete');
    expect(undoToast.title).toBe(`已永久删除「${archived[0].title}」`);
    expect(undoToast.action.label).toBe('撤销');
    undoToast.action.onClick();
    await vi.waitFor(() => expect(rowKeys()).toContain('gugu:a0'));
    expect(mocks.permanentlyDeleteSessions).not.toHaveBeenCalled();

    // 两条:问一次,只写条数。
    mocks.toast.mockClear();
    keydown(screen.getByTestId('session-history-search').element() as HTMLElement, 'Escape');
    const rowBox = (key: string) =>
      screen.getByTestId('session-history-row').all().find((row) => row.element().getAttribute('data-row-key') === key)!
        .getByTestId('session-history-checkbox').element() as HTMLElement;
    rowBox('gugu:a1').click();
    rowBox('gugu:a2').click();
    await vi.waitFor(() => expect(screen.getByTestId('session-history-bulk-delete').all()).toHaveLength(1));
    click('session-history-bulk-delete');
    await vi.waitFor(() => expect(mocks.showModal).toHaveBeenCalledWith('permanentDeleteSessionsModal', expect.objectContaining({ count: 2 })));
    const [, args] = mocks.showModal.mock.calls.at(-1)! as [string, { onSuccess: () => void }];
    args.onSuccess();
    await vi.waitFor(() => expect(rowKeys()).not.toContain('gugu:a1'));
    expect(mocks.permanentlyDeleteSessions).not.toHaveBeenCalled();
    // 撤销窗口里又删一条:上一次的不再等,当场删(同一时间只等一个撤销)。
    trashOf('gugu:a3').click();
    await vi.waitFor(() =>
      expect(mocks.permanentlyDeleteSessions).toHaveBeenCalledWith(null, [
        { projectId: 'p1', sessionId: 'a1' },
        { projectId: 'p1', sessionId: 'a2' },
      ], { withChildren: false })
    );
  });

  it('归档:沿用现有归档确认框(带范围标题),确认后逐条归档,整批只发一条撤销提示', async () => {
    seedBigSection();
    mocks.confirmArchive.mockImplementation(({ proceed }: { proceed: (withChildren: boolean, removeSocialIdentity: boolean) => void }) => proceed(false, true));
    mocks.archiveSession.mockImplementation((_device, projectId: string, sessionId: string) =>
      Promise.resolve({ archived: [{ projectId, sessionId }], unreached: [] }));
    render();
    await expect.element(screen.getByTestId('session-history-filter')).toBeVisible();
    await pick('session-history-filter', 'session-history-filter-status-active');
    await vi.waitFor(() => expect(screen.getByTestId('session-history-section-count').first().element().textContent).toBe('活跃 2 条'));
    (sectionCheck().element() as HTMLElement).click();
    await expect.element(screen.getByTestId('session-history-bulk-count')).toHaveTextContent('已选 2 条');
    click('session-history-bulk-archive');
    await vi.waitFor(() => expect(mocks.confirmArchive).toHaveBeenCalledWith(expect.objectContaining({ title: '归档 webapp 里的 2 个智能体' })));
    await vi.waitFor(() => expect(mocks.archiveSession).toHaveBeenCalledTimes(2));
    expect(mocks.archiveSession).toHaveBeenCalledWith(null, 'p1', 'live-1', expect.objectContaining({ removeSocialIdentity: true }));
    await vi.waitFor(() => expect(mocks.toast).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({
      title: '已归档 2 个智能体',
      action: expect.objectContaining({ onClick: expect.any(Function) }),
    })));
  });

  it.each([2, 50, 51])('keeps Back disabled while %i rows are running', async size => {
    seedBigSection(size);
    const gate = Promise.withResolvers<void>();
    mocks.confirmArchive.mockImplementation(({ proceed }) => proceed(false, true));
    mocks.archiveSession.mockImplementation(async (_device, projectId, sessionId) => {
      await gate.promise;
      return { archived: [{ projectId, sessionId }], unreached: [] };
    });
    render(undefined, 800, true);
    await screen.getByRole('button', { name: '按目录筛选和批量操作' }).click();
    await pick('session-history-filter', 'session-history-filter-status-active');
    await expect.element(screen.getByTestId('session-history-section-count').first()).toHaveTextContent(`活跃 ${size} 条`);
    (sectionCheck().element() as HTMLElement).click();
    await expect.element(screen.getByTestId('session-history-bulk-count')).toHaveTextContent(`已选 ${size} 条`);
    click('session-history-bulk-archive');
    const back = screen.getByRole('button', { name: '返回', exact: true });
    try {
      await vi.waitFor(() => expect(mocks.archiveSession).toHaveBeenCalled());
      await expect.element(back).toBeDisabled();
      (back.element() as HTMLButtonElement).click();
      if (size > 50) {
        await expect.element(screen.getByTestId('session-history-job-progress')).toBeVisible();
        await screen.getByTestId('session-history-job-stop').click();
      }
    } finally {
      gate.resolve();
    }
    await expect.element(back).toBeEnabled();
    if (size > 50) expect(mocks.archiveSession.mock.calls.length).toBeLessThan(size);
  });

  it('keeps one batch archive toast and uses only host-confirmed receipts when Undo is clicked twice', async () => {
    seedBigSection();
    mocks.confirmArchive.mockImplementation(({ proceed }: { proceed: (withChildren: boolean, removeSocialIdentity: boolean) => void }) => proceed(false, true));
    mocks.archiveSession.mockImplementation((_device, projectId: string, sessionId: string) => Promise.resolve({
      archived: sessionId === 'live-1' ? [{ projectId, sessionId }] : [],
      unreached: [],
    }));
    render();
    await expect.element(screen.getByTestId('session-history-filter')).toBeVisible();
    await pick('session-history-filter', 'session-history-filter-status-active');
    await vi.waitFor(() => expect(screen.getByTestId('session-history-section-count').first().element().textContent).toBe('活跃 2 条'));
    (sectionCheck().element() as HTMLElement).click();
    await expect.element(screen.getByTestId('session-history-bulk-count')).toHaveTextContent('已选 2 条');
    await expect.element(screen.getByTestId('session-history-bulk-archive')).toBeVisible();
    mocks.toast.mockClear();
    click('session-history-bulk-archive');
    await vi.waitFor(() => expect(mocks.toast).toHaveBeenCalledTimes(1));
    const [{ action }] = mocks.toast.mock.calls[0];
    action.onClick();
    action.onClick();
    await vi.waitFor(() => expect(mocks.restore).toHaveBeenCalledTimes(1));
    expect(mocks.restore).toHaveBeenCalledWith({ projectId: 'p1', sessionId: 'live-1' });
  });

  it('bulk archive of a collapsed section skips rows newer than the time filter even when the machine ignores `before`', async () => {
    // A machine that passes the handshake but whose matcher ignores `before` returns every row.
    const rows = [
      gugu({ key: 'gugu:old-1', updatedAt: NOW - 60 * 24 * 60 * 60 * 1000 }),
      gugu({ key: 'gugu:recent-1', updatedAt: NOW - 60_000 }),
    ];
    const counts = { active: rows.length, archived: 0, 'not-imported': 0 };
    mocks.listDirectories.mockImplementation((params: SessionHistoryDirectoryParams) => Promise.resolve(directoryPageOf([
      dir({ key: WEBAPP_SECTION, projectName: 'webapp', sessionCount: rows.length, countsBySource: { gugu: rows.length, 'claude-code': 0, codex: 0 }, countsByStatus: counts, providers: ['claude'], sessions: rows.slice(0, params.sessionsPerDirectory ?? 0) }),
    ])));
    mocks.list.mockImplementation(() => Promise.resolve(pageOf(rows, { matched: rows.length })));
    mocks.confirmArchive.mockImplementation(({ proceed }: { proceed: (withChildren: boolean, removeSocialIdentity: boolean) => void }) => proceed(false, true));
    mocks.archiveSession.mockImplementation((_device, projectId: string, sessionId: string) =>
      Promise.resolve({ archived: [{ projectId, sessionId }], unreached: [] }));
    render();
    await expect.element(screen.getByTestId('session-history-time')).toBeVisible();
    await pick('session-history-time', 'session-history-time-30');
    await vi.waitFor(() => expect(directoryParams().some((p) => p.before !== undefined)).toBe(true));
    await vi.waitFor(() => expect(screen.getByTestId('session-history-section-count').first().element().textContent).toBe('活跃 2 条'));
    (sectionCheck().element() as HTMLElement).click();
    await expect.element(screen.getByTestId('session-history-bulk-count')).toHaveTextContent('已选 1 条');
    click('session-history-bulk-archive');
    await vi.waitFor(() => expect(mocks.archiveSession).toHaveBeenCalledTimes(1));
    expect(mocks.archiveSession).toHaveBeenCalledWith(null, 'p1', 'old-1', expect.anything());
    expect(mocks.archiveSession).not.toHaveBeenCalledWith(null, 'p1', 'recent-1', expect.anything());
  });

  it('时间筛选:最后更新在那之前,交给主进程(与来源 / 状态叠加);触发钮写着那一档', async () => {
    render();
    await vi.waitFor(() => expect(directoryParams().length).toBeGreaterThan(0));
    const before = Date.now();
    await pick('session-history-time', 'session-history-time-30');
    await vi.waitFor(() => expect(directoryParams().some((p) => p.before !== undefined)).toBe(true));
    const cutoff = directoryParams().find((p) => p.before !== undefined)!.before!;
    expect(Math.abs(cutoff - (before - 30 * 24 * 60 * 60 * 1000))).toBeLessThan(2 * 60_000);
    expect(directoryParams().at(-1)).toMatchObject({ source: 'gugu', status: 'archived' });
    await expect.element(screen.getByTestId('session-history-time')).toHaveTextContent('一个月前');
    await pick('session-history-time', 'session-history-time-any');
    await vi.waitFor(() => expect(directoryParams().at(-1)?.before).toBeUndefined());
  });

  it('still lists the conversation of an agent removed while its computer is off, so it stays reachable', async () => {
    mocks.listDirectories.mockResolvedValue(directoryPageOf([], { directories: [] }));
    world.digests = { 'dev-off': [{ conversationId: 'gone', title: 'Weekly release notes', projectId: 'away', harness: 'codex', runtime: 'acp', cwd: '/home/me/notes', lastInteractedAt: '2026-01-02T00:00:00Z', agent: { userId: 'removed' } }] };
    render();
    // 恢复页默认只看已归档;这条没归档过,切到「全部」才看得到。
    await pick('session-history-filter', 'session-history-filter-status-all');
    await expandUntil(() => expect(rowKeys()).toEqual(['dev-off/gugu:gone']));
    await expect.element(screen.getByText('Weekly release notes')).toBeVisible();
  });
});
