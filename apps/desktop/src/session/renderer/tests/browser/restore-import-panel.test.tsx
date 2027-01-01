import { page, userEvent } from '@vitest/browser/context';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { SessionHistoryPage, SessionHistoryRow } from '@shared/core/session-history/session-history';
import '@/styles/tokens.css';
import '@renderer/index.css';

vi.mock('@renderer/features/settings/use-app-settings-key', async () => { const { fakeAppSettings } = await import('../../../../../../../tests/support/appSettingsDouble'); return { useAppSettingsKey: () => fakeAppSettings({}) } });

const mocks = vi.hoisted(() => ({
  list: vi.fn(),
  previewLocalSession: vi.fn(),
  importLocalSession: vi.fn(),
  navigate: vi.fn(),
  openSession: vi.fn(),
  ensureProjectLoaded: vi.fn(),
  restore: vi.fn(),
  remoteList: vi.fn(),
  remoteImport: vi.fn(),
  syncProjects: vi.fn(),
  openLink: vi.fn(async () => true),
  showModal: vi.fn(),
  permanentlyDeleteSessions: vi.fn(),
  toast: vi.fn(),
  dismissNotice: vi.fn(),
  cloudArchived: vi.fn(async (_deviceId?: string): Promise<unknown[]> => []),
  cloudRestore: vi.fn(async (_agentUserId: string) => {}),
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
    sessionHistory: { archivedPreview: async () => [{ id: '1', mine: true, text: '会话预览正文' }], list: mocks.list },
    sessionImport: {
      previewLocalSession: mocks.previewLocalSession,
      importLocalSession: mocks.importLocalSession,
    },
    sessions: {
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
            },
            sessionImport: {
              previewLocalSession: mocks.previewLocalSession,
              importLocalSession: (params: unknown) => mocks.remoteImport(machine, params),
            },
            sessions: {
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
vi.mock('@/lib/agents/cloudArchival', () => ({ listArchivedAgentsInCloud: mocks.cloudArchived, restoreAgentInCloud: mocks.cloudRestore }));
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
vi.mock('@renderer/features/sessions/leave-session-view', () => ({ leaveSessionView: () => {} }));
vi.mock('@renderer/lib/modal/modal-provider', () => ({ showModal: mocks.showModal }));
// 保留单条删除的撤销操作。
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

let root: Root | null = null;
let container: HTMLDivElement | null = null;
function render(close: () => void = () => {}): void {
  container = document.createElement('div');
  container.className = 'emlight gugu-skin bg-background';
  container.style.height = '800px';
  container.style.display = 'flex';
  container.style.flexDirection = 'column';
  document.body.appendChild(container);
  setPortalContainer(container);
  root = createRoot(container);
  root.render(
    <SessionLocalizationProvider>
      <QueryClientProvider client={new QueryClient()}>
        <Dialog open><DialogContent><RestoreImportDialog onClose={close} /></DialogContent></Dialog>
      </QueryClientProvider>
    </SessionLocalizationProvider>
  );
}

/** An archived agent as the cloud holds it, and what the cloud answers when asked for one computer's. */
const cloudRow = (agentUserId: string, name: string, deviceId: string) => ({ agentUserId, name, deviceId, archivedAt: new Date(NOW).toISOString() });
const cloudHolds = (rows: ReturnType<typeof cloudRow>[]) =>
  mocks.cloudArchived.mockImplementation(async deviceId => rows.filter(agent => agent.deviceId === deviceId));

const screen = page;
const click = (testId: string) => (screen.getByTestId(testId).element() as HTMLElement).click();
describe('恢复 / 导入智能体', () => {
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
    for (const fn of Object.values(mocks)) fn.mockReset();
    mocks.list.mockResolvedValue(pageOf(ROWS));
    mocks.ensureProjectLoaded.mockResolvedValue(undefined);
    mocks.restore.mockResolvedValue(undefined);
    mocks.syncProjects.mockResolvedValue(undefined);
    // 别的机器默认什么都没有(它们一直和本机一起被问);要它们有行的用例自己摆。
    mocks.remoteList.mockResolvedValue(pageOf([]));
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
    render();
    return screen.getByTestId('archived-agents-dialog');
  }

  it('keeps tabs and close on one line with equal top and right insets', async () => {
    archiveDialog();
    for (const name of ['restore', 'import'] as const) {
      if (name === 'import') await tab(name);
      const tabButton = screen.getByTestId('restore-import-tab-' + name);
      await expect.element(tabButton).toBeVisible();
      const dialog = tabButton.element().closest('[role="dialog"]')!;
      expect(dialog.textContent).not.toContain('按目录筛选和批量操作');
      expect(dialog.querySelector('[data-slot="dialog-title"]')!.getBoundingClientRect().height).toBeLessThan(2);
      await vi.waitFor(() => {
        const box = dialog.getBoundingClientRect();
        const close = dialog.querySelector('[data-slot="dialog-close"]')!.getBoundingClientRect();
        expect(Math.abs(close.top - box.top - (box.right - close.right))).toBeLessThan(1);
        expect(Math.abs(tabButton.element().getBoundingClientRect().top - close.top)).toBeLessThan(6);
      });
    }
  });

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
    await dialog.getByRole('button', { name: '永久删除' }).click();
    await expect.element(screen.getByTestId('permanent-delete-title')).toHaveTextContent('后归档');
    await screen.getByTestId('permanent-delete-cancel').click();
    await expect.element(dialog.getByText('后归档')).toBeVisible();
    expect(mocks.permanentlyDeleteSessions).not.toHaveBeenCalled();
  });

  it('确认单条删除后，撤销会直接恢复该行，不发出删除请求', async () => {
    const dialog = archiveDialog();
    await expect.element(dialog.getByText('后归档')).toBeVisible();
    await dialog.getByRole('button', { name: '永久删除' }).first().click();
    await screen.getByTestId('permanent-delete-confirm').click();
    await vi.waitFor(() => expect(dialog.getByText('后归档').all()).toHaveLength(0));
    const notice = mocks.toast.mock.calls.find(([options]) => options.action?.label === '撤销');
    expect(notice).toBeDefined();
    notice![0].action.onClick();
    await expect.element(dialog.getByText('后归档')).toBeVisible();
    expect(mocks.permanentlyDeleteSessions).not.toHaveBeenCalled();
  });

  it('导入切换设备后展示对应主机的会话', async () => {
    mocks.list.mockResolvedValue(pageOf([]));
    mocks.remoteList.mockResolvedValue(pageOf([local({ key: 'local:remote', title: '远程会话示例' })]));
    render(() => {});
    await tab('import');
    const dialog = screen.getByTestId('agent-import-dialog');
    await dialog.getByTestId('agent-import-machine').click();
    await screen.getByRole('menuitem', { name: /d22/ }).click();
    await expect.element(dialog.getByText('远程会话示例')).toBeVisible();
  });

  it('简洁列表首屏读缓存，滚到底才加载下一批，设备与搜索框同行', async () => {
    const rows = Array.from({ length: 180 }, (_, i) => local({ key: 'local:r' + i, title: '外部会话 ' + i }));
    mocks.remoteList.mockResolvedValue(pageOf([]));
    mocks.list.mockImplementation(async ({ limit, status }) => status === 'archived' ? pageOf([]) : pageOf(rows.slice(0, limit), { matched: rows.length }));
    render();
    await tab('import');
    const dialog = screen.getByTestId('agent-import-dialog');
    await expect.element(dialog.getByText('外部会话 0', { exact: true })).toBeVisible();
    const search = dialog.getByPlaceholder('搜索会话名称或文件夹').element().getBoundingClientRect();
    const device = dialog.getByTestId('agent-import-machine').element().getBoundingClientRect();
    expect(device.left).toBeGreaterThanOrEqual(search.right);
    expect(Math.abs(device.top - search.top)).toBeLessThan(5);
    expect(mocks.list).toHaveBeenCalledWith(expect.objectContaining({ mode: 'cached', limit: 80 }));
    expect(mocks.list).not.toHaveBeenCalledWith(expect.objectContaining({ limit: 160 }));
    const scroll = dialog.element().querySelector('[data-growing-list]')!;
    // The scrollbar stands for all 180 from the start; dragged to its end, the pages up to there are asked for.
    expect(scroll.scrollHeight).toBeGreaterThan(180 * 30);
    scroll.scrollTop = scroll.scrollHeight;
    await vi.waitFor(() => expect(mocks.list).toHaveBeenCalledWith(expect.objectContaining({ limit: 240 })));
    expect(scroll.scrollTop).toBeGreaterThan(0);
  });

  it('keeps the list its full length while the last page is still being read', async () => {
    const rows = Array.from({ length: 170 }, (_, i) => gugu({ key: 'gugu:s' + i, title: '旧任务' + i, status: 'archived', archivedAt: NOW - i }));
    mocks.remoteList.mockResolvedValue(pageOf([]));
    mocks.list.mockImplementation(async ({ limit }) => limit > 80 ? new Promise(() => {}) : pageOf(rows.slice(0, limit), { matched: rows.length }));
    render();
    const dialog = screen.getByTestId('archived-agents-dialog');
    await expect.element(dialog.getByText('旧任务0', { exact: true })).toBeVisible();
    const scroller = dialog.element().querySelector('[data-growing-list]')!;
    scroller.scrollTop = scroller.scrollHeight;
    const end = scroller.scrollTop;
    await vi.waitFor(() => expect(mocks.list).toHaveBeenCalledWith(expect.objectContaining({ limit: 240 })));
    await new Promise(resolve => setTimeout(resolve, 200));
    expect(scroller.scrollHeight).toBeGreaterThan(170 * 40);
    expect(scroller.scrollTop).toBeGreaterThanOrEqual(end - 200);
  });

  it('keeps folder-only matches pageable, and shows the rows already read while a search is answered', async () => {
    const rows = Array.from({ length: 170 }, (_, i) => gugu({
      key: 'gugu:r' + i, title: '任务' + i, directory: '/work/atlas', status: 'archived', archivedAt: NOW - i,
    }));
    mocks.list.mockResolvedValue(pageOf([]));
    mocks.remoteList.mockImplementation(async (machine, { query, limit }) => {
      if (machine !== 'dev-d22') return pageOf([]);
      const matched = rows.filter(row => !query || row.directory?.includes(query) || row.title.includes(query));
      return pageOf(matched.slice(0, limit), { matched: matched.length });
    });
    render();
    const dialog = screen.getByTestId('archived-agents-dialog');
    const search = dialog.getByPlaceholder('搜索智能体');
    await expect.element(dialog.getByText('任务0', { exact: true })).toBeVisible();
    await search.fill('atlas');
    await vi.waitFor(() => expect(mocks.remoteList).toHaveBeenCalledWith('dev-d22', expect.objectContaining({ query: 'atlas', limit: 80 })));
    await expect.element(dialog.getByText('任务0', { exact: true })).toBeVisible();
    const scroller = dialog.element().querySelector('[data-growing-list]')!;
    // Until the search answers, the list is only the rows already known; scroll once it stands for all 170.
    await vi.waitFor(() => expect(scroller.scrollHeight).toBeGreaterThan(170 * 40));
    scroller.scrollTop = scroller.scrollHeight;
    await vi.waitFor(() => expect(mocks.remoteList).toHaveBeenCalledWith('dev-d22', expect.objectContaining({ query: 'atlas', limit: 240 })));
    await expect.element(dialog.getByText('任务169', { exact: true })).toBeInTheDocument();
    mocks.remoteList.mockImplementation(() => new Promise(() => {}));
    await search.fill('任务169');
    await expect.element(dialog.getByText('任务169', { exact: true })).toBeVisible();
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
    render();
    const dialog = screen.getByTestId('archived-agents-dialog');
    const search = dialog.getByPlaceholder('搜索智能体');
    await vi.waitFor(() => expect(mocks.remoteList).toHaveBeenCalledWith('dev-d22', expect.objectContaining({ query: '' })));
    await search.fill('hit');
    await expect.element(dialog.getByText('newhit')).toBeVisible();
    emitFrom('dev-d22', 'session:changed', { sessionId: 'restored', projectId: 'p1', changes: { archivedAt: null } });
    old.resolve(pageOf([restored]));
    await new Promise(resolve => setTimeout(resolve, 100));
    // Another search in flight shows what is known: the stale page added nothing to it.
    mocks.remoteList.mockImplementation(() => new Promise(() => {}));
    await search.fill('h');
    await expect.element(dialog.getByText('newhit')).toBeVisible();
    expect(dialog.getByText('oldhit').all()).toHaveLength(0);
  });

  // The cache is what the computer said before it went; only the cloud knows what was done to its agents since.
  it('lists an away device from the cloud alone: what was restored elsewhere since is gone, nothing is listed twice', async () => {
    mocks.list.mockResolvedValue(pageOf([]));
    mocks.remoteList.mockImplementation(async machine => pageOf(machine === 'dev-d22' ? [
      gugu({ key: 'gugu:kept', title: '仍归档样例', status: 'archived', archivedAt: NOW, gugu: { agentUserId: 'agent-kept', sessionId: 'kept', projectId: 'p1', runtime: 'acp' } }),
      gugu({ key: 'gugu:back', title: '别处已恢复样例', status: 'archived', archivedAt: NOW, gugu: { agentUserId: 'agent-back', sessionId: 'back', projectId: 'p1', runtime: 'acp' } }),
    ] : []));
    cloudHolds([cloudRow('agent-kept', '仍归档样例', 'dev-d22')]);
    render();
    const dialog = screen.getByTestId('archived-agents-dialog');
    await expect.element(dialog.getByText('别处已恢复样例')).toBeVisible();
    const host = remoteHostsStore.hosts.get('dev-d22')!;
    try {
      runInAction(() => remoteHostsStore.hosts.set('dev-d22', { ...host, device: { ...host.device, isOnline: false } }));
      await expect.element(dialog.getByTestId('archived-agent-row')).toHaveTextContent('离线');
      await expect.element(dialog.getByTestId('archived-agent-row')).toHaveTextContent('仍归档样例');
      expect(dialog.getByText('别处已恢复样例').all()).toHaveLength(0);
      await expect.element(dialog.getByRole('button', { name: '永久删除' })).toBeDisabled();
    } finally {
      runInAction(() => remoteHostsStore.hosts.set('dev-d22', host));
    }
  });

  // What is read from the cloud follows which computers are away, not whether any is: one leaving after another was read too.
  it('reads the cloud for a computer that goes away while another is already away, keeping the other rows meanwhile', async () => {
    const held = [cloudRow('agent-a', 'A 上归档样例', 'dev-off')];
    cloudHolds(held);
    mocks.list.mockResolvedValue(pageOf([]));
    mocks.remoteList.mockImplementation(async () => pageOf([]));
    render();
    const dialog = screen.getByTestId('archived-agents-dialog');
    const rows = () => dialog.getByTestId('archived-agent-row').all().map(found => found.element().textContent ?? '');
    await vi.waitFor(() => expect(rows()).toHaveLength(1));
    const host = remoteHostsStore.hosts.get('dev-d22')!;
    const online = (isOnline: boolean) => runInAction(() => remoteHostsStore.hosts.set('dev-d22', { ...host, device: { ...host.device, isOnline } }));
    // The read begun as B first leaves is still on its way when B is back, archives an agent and leaves again.
    const early = Promise.withResolvers<unknown[]>();
    try {
      mocks.cloudArchived.mockImplementation(deviceId => deviceId === 'dev-off' ? Promise.resolve([held[0]]) : early.promise);
      const calls = mocks.cloudArchived.mock.calls.length;
      online(false);
      await vi.waitFor(() => expect(mocks.cloudArchived.mock.calls.length).toBeGreaterThan(calls));
      expect(rows().join()).toContain('A 上归档样例');
      online(true);
      await new Promise(resolve => setTimeout(resolve, 100));
      held.push(cloudRow('agent-b', 'B 上归档样例', 'dev-d22'));
      cloudHolds(held);
      online(false);
      early.resolve([]);
      await vi.waitFor(() => expect(rows().join()).toContain('B 上归档样例'));
      expect(rows()).toHaveLength(2);
    } finally {
      online(true);
    }
  });

  it('says the list is unavailable, not empty, when the cloud cannot be read for an away device', async () => {
    mocks.list.mockResolvedValue(pageOf([]));
    mocks.remoteList.mockImplementation(async () => pageOf([]));
    mocks.cloudArchived.mockRejectedValue(new Error('offline'));
    render();
    const dialog = screen.getByTestId('archived-agents-dialog');
    await expect.element(dialog.getByRole('alert')).toBeVisible();
    cloudHolds([cloudRow('agent-away', '云端归档样例', 'dev-off')]);
    await dialog.getByRole('button', { name: '重试' }).click();
    await expect.element(dialog.getByTestId('archived-agent-row')).toHaveTextContent('云端归档样例');
  });

  it('lists what the cloud holds archived on an offline device and restores it there', async () => {
    mocks.list.mockResolvedValue(pageOf([]));
    mocks.remoteList.mockImplementation(async () => pageOf([]));
    cloudHolds([cloudRow('agent-away', '云端归档样例', 'dev-off')]);
    render();
    const dialog = screen.getByTestId('archived-agents-dialog');
    await expect.element(dialog.getByTestId('archived-agent-row')).toHaveTextContent('云端归档样例');
    await expect.element(dialog.getByRole('button', { name: '永久删除' })).toBeDisabled();
    mocks.cloudArchived.mockResolvedValue([]);
    await dialog.getByRole('button', { name: '恢复' }).click();
    await vi.waitFor(() => expect(mocks.cloudRestore).toHaveBeenCalledWith('agent-away'));
    await vi.waitFor(() => expect(dialog.getByTestId('archived-agent-row').all()).toHaveLength(0));
    expect(mocks.restore).not.toHaveBeenCalled();
  });

  it('预览保留用户原文、整理智能体标记，返回保留列表位置，选中不直接导入', async () => {
    await page.viewport(390, 700);
    const rows = Array.from({ length: 30 }, (_, i) => local({ key: 'local:preview-' + i, title: '对话记录 ' + i }));
    mocks.list.mockResolvedValue(pageOf(rows));
    mocks.previewLocalSession.mockResolvedValue({
      turnCount: null, head: [{ role: 'user', content: '[STATUS] 能帮我整理这份清单吗？' }],
      tail: [
        { role: 'assistant', content: '[STATUS] 已按日期分好类，正在检查重复项目。' },
        { role: 'assistant', content: '::browser-complete{title="已完成检查"}' },
        { role: 'assistant', content: '[COMPLETE] 清单已整理好。需要我把下周要办的事项单独列出来吗？' + 'X'.repeat(250) },
      ],
    });
    render(() => {});
    await tab('import');
    const dialog = screen.getByTestId('agent-import-dialog');
    const item = dialog.getByRole('button', { name: /对话记录 29/ });
    await vi.waitFor(() => {
      const scroll = dialog.element().querySelector('[data-growing-list]')!;
      scroll.scrollTop = scroll.scrollHeight;
      expect(item.all()).toHaveLength(1);
    });
    await item.click();
    await expect.element(dialog.getByText('已完成检查')).toBeVisible();
    await expect.element(dialog.getByText('[STATUS] 能帮我整理这份清单吗？')).toBeVisible();
    await expect.element(dialog.getByText('智能体', { exact: true })).toBeVisible();
    await expect.element(dialog).not.toHaveTextContent('[COMPLETE]');
    const header = dialog.element().querySelector('[data-slot="dialog-header"]')!;
    const icon = header.querySelector('[data-agent-harness="codex"]')!.getBoundingClientRect();
    const title = header.querySelector('[data-slot="dialog-title"]')!.getBoundingClientRect();
    const directory = header.querySelector('[title$="billing-service"]')!.getBoundingClientRect();
    expect(header.textContent).not.toContain('Codex ·');
    expect(icon.right).toBeLessThanOrEqual(title.left);
    expect(title.right).toBeLessThanOrEqual(directory.left);
    expect(Math.abs(title.top + title.height / 2 - directory.top - directory.height / 2)).toBeLessThan(2);
    const surface = dialog.element();
    expect(surface.scrollWidth).toBeLessThanOrEqual(surface.clientWidth);
    const message = dialog.getByText(/清单已整理好/).element();
    expect(message.scrollWidth).toBeLessThanOrEqual(message.clientWidth);
    await dialog.getByRole('button', { name: '返回' }).click();
    await expect.element(item).toBeInViewport();
    await item.click();
    await dialog.getByRole('button', { name: '选中此会话' }).click();
    await expect.element(dialog.getByRole('checkbox', { name: '对话记录 29' })).toBeChecked();
    expect(mocks.importLocalSession).not.toHaveBeenCalled();
  });

  it('单条导入收起选择器，成功后只打开一次新会话', async () => {
    const pending = Promise.withResolvers<{ sessionId: string; projectId: string; alreadyImported: boolean }>();
    mocks.list.mockResolvedValue(pageOf([BILLING_ROWS[0]]));
    mocks.importLocalSession.mockReturnValue(pending.promise);
    const close = vi.fn();
    render(close);
    await tab('import');
    const dialog = screen.getByTestId('agent-import-dialog');
    await dialog.getByRole('checkbox', { name: BILLING_ROWS[0].title }).click();
    await dialog.getByRole('button', { name: /导入.*1/ }).click();
    await expect.element(dialog).toHaveTextContent('正在导入智能体');
    await expect.element(dialog.getByTestId('agent-import-machine')).not.toBeInTheDocument();
    await userEvent.keyboard('{Escape}');
    expect(close).not.toHaveBeenCalled();
    await vi.waitFor(() => expect(dialog.element().getBoundingClientRect().height).toBeLessThan(300));
    pending.resolve({ sessionId: 'new-session', projectId: 'p1', alreadyImported: false });
    await expect.element(dialog).toHaveTextContent('已成功导入');
    await vi.waitFor(() => expect(close).toHaveBeenCalledOnce(), { timeout: 3500 });
    expect(mocks.openLink).toHaveBeenCalledExactlyOnceWith({ kind: 'session', sessionId: 'new-session', projectId: 'p1' });
  });

  it('批量进度按真实结果推进，只重试失败项，已有会话不重复计入成功数', async () => {
    await page.viewport(390, 710);
    const pending = Promise.withResolvers<void>();
    const imported = { sessionId: 'new-id', projectId: 'p1', alreadyImported: false };
    mocks.list.mockResolvedValue(pageOf(BILLING_ROWS.slice(0, 2)));
    mocks.importLocalSession.mockResolvedValueOnce(imported).mockReturnValueOnce(pending.promise)
      .mockResolvedValueOnce({ ...imported, alreadyImported: true });
    const close = vi.fn();
    render(close);
    await tab('import');
    const dialog = screen.getByTestId('agent-import-dialog');
    await dialog.getByRole('checkbox', { name: '全选当前列表' }).click();
    await dialog.getByRole('button', { name: /导入.*2/ }).click();
    await expect.element(dialog.getByRole('progressbar')).toHaveAttribute('aria-valuenow', '1');
    await expect.element(dialog).toHaveTextContent(BILLING_ROWS[1].title);
    pending.reject(new Error('transcript-unreadable:record.jsonl'));
    await expect.element(dialog).toHaveTextContent('部分导入成功');
    await expect.element(dialog).toHaveTextContent('record.jsonl');
    await dialog.getByRole('button', { name: '重试失败项' }).click();
    await expect.element(dialog).toHaveTextContent('已成功导入 1 个智能体，已存在 1 条');
    expect(mocks.importLocalSession).toHaveBeenCalledTimes(3);
    expect(mocks.importLocalSession.mock.calls[2]).toEqual(mocks.importLocalSession.mock.calls[1]);
    await dialog.getByRole('button', { name: '完成' }).click();
    await vi.waitFor(() => expect(close).toHaveBeenCalledOnce());
    expect(mocks.openLink).not.toHaveBeenCalled();
  });

  it('远端批量导入使用原设备，全部成功等待确认', async () => {
    mocks.list.mockResolvedValue(pageOf(BILLING_ROWS));
    mocks.remoteList.mockResolvedValue(pageOf(BILLING_ROWS));
    const close = vi.fn();
    render(close);
    await tab('import');
    const dialog = screen.getByTestId('agent-import-dialog');
    await dialog.getByTestId('agent-import-machine').click();
    await screen.getByRole('menuitem', { name: /d22/ }).click();
    await dialog.getByRole('checkbox', { name: '全选当前列表' }).click();
    await dialog.getByRole('button', { name: /导入.*2/ }).click();
    await expect.element(dialog).toHaveTextContent('已成功导入 2 个智能体');
    expect(mocks.remoteImport).toHaveBeenCalledTimes(2);
    expect(mocks.remoteImport.mock.calls.every(([device]) => device === 'dev-d22')).toBe(true);
    expect(mocks.importLocalSession).not.toHaveBeenCalled();
    expect(close).not.toHaveBeenCalled();
    await dialog.getByRole('button', { name: '完成' }).click();
    await vi.waitFor(() => expect(close).toHaveBeenCalledOnce());
    expect(mocks.openLink).not.toHaveBeenCalled();
  });

  it('两种来源的图标放在会话名前，目录和时间在同一行末尾', async () => {
    const codex = local({ key: 'local:c', title: '周报' });
    const claude = local({ key: 'local:a', title: '分析报告'.repeat(20) });
    claude.local!.engine = 'claude-code';
    claude.local!.cwd = '/work/' + 'long-folder'.repeat(8);
    mocks.list.mockResolvedValue(pageOf([codex, claude]));
    await page.viewport(390, 700);
    render();
    await tab('import');
    for (const row of [codex, claude]) {
      const label = screen.getByText(row.title, { exact: true });
      await expect.element(label).toBeVisible();
      const button = label.element().closest('button')!;
      const icon = button.querySelector('[data-agent-harness="' + row.local!.engine + '"]')!;
      expect(icon.querySelector('svg')).toBeTruthy();
      const folder = button.querySelector('[title="' + row.local!.cwd + '"]')!;
      const time = button.lastElementChild!;
      const boxes = [icon, label.element(), folder, time].map(node => node.getBoundingClientRect());
      for (let i = 1; i < boxes.length; i++) {
        expect(boxes[i].left).toBeGreaterThanOrEqual(boxes[i - 1].right);
        expect(Math.abs(boxes[i].top - boxes[0].top)).toBeLessThan(5);
      }
      expect(button.scrollWidth).toBeLessThanOrEqual(button.clientWidth);
    }
  });

  it('导入默认不勾选，选择后才能导入', async () => {
    mocks.list.mockResolvedValue(pageOf([local({ key: 'local:test', title: '原会话名' })]));
    render(() => {});
    await tab('import');
    const dialog = screen.getByTestId('agent-import-dialog');
    const item = dialog.getByRole('checkbox', { name: '原会话名' });
    await expect.element(item).not.toBeChecked();
    await expect.element(dialog.getByRole('button', { name: /导入.*0/ })).toBeDisabled();
    await item.click();
    await expect.element(dialog.getByRole('button', { name: /导入.*1/ })).toBeEnabled();
  });
});
