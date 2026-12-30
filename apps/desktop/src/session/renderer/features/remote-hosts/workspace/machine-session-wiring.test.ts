import type { SessionpagePaneOpenRequest } from '@gugu/session-core/session-record/contract';
import { beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { ensureMachineSessionWiring } from './machine-session-wiring';
import { openExternalFromMachine } from './remote-open-external';
import { startRemotePaneViewer } from './remote-pane-viewer';

const fixture = vi.hoisted(() => ({
  openLink: vi.fn<(url: string) => Promise<boolean> | null>(),
  openFile: vi.fn(),
  showPage: vi.fn(),
  paneTabs: vi.fn(() => []),
  tab: { kind: 'text', args: { filePath: '/workspace/report.txt' } },
  onScreen: true,
  tabWindow: false,
  kind: 'ready',
  openBeside: vi.fn(),
  showSession: vi.fn(),
}));

vi.mock('@/lib/guguLinks', () => ({ openLink: fixture.openLink }));
vi.mock('@renderer/features/sessions/file-view/file-view-kinds', () => ({ fileTabTarget: () => fixture.tab }));
vi.mock('@renderer/features/sessions/view/session-pane-policy', () => ({ sessionConversationTabId: () => 'conversation' }));
vi.mock('@renderer/features/sessions/stores/session-pane-tabs', () => ({ sessionPaneTabs: fixture.paneTabs, closeSessionPaneTab: vi.fn() }));
vi.mock('@renderer/features/sessions/stores/open-file-in-file-editor', () => ({ openHostRequestedAppInSessionWhenReady: vi.fn() }));
vi.mock('@renderer/features/sessions/stores/session-registry', () => ({
  sessionRegistry: { get: () => ({ sessions: new Map([['agent-session', {}]]) }) },
}));
vi.mock('@renderer/features/sessions/stores/session-selectors', () => ({
  getSessionPageStore: () => ({ viewModel: { paneLayout: { open: fixture.openFile, openBeside: fixture.openBeside }, showPage: fixture.showPage } }),
  sessionViewKind: () => fixture.kind,
  asProvisioned: (store: unknown) => store,
}));
vi.mock('@renderer/lib/hooks/use-toast', () => ({ toast: vi.fn() }));
vi.mock('@renderer/lib/ipc', () => ({ invokeOnMachine: vi.fn(), onMachineEvent: vi.fn(), rpc: {}, rpcOn: vi.fn() }));
vi.mock('@renderer/lib/machine-clients', () => ({ onMachineReconnected: vi.fn() }));
vi.mock('@renderer/lib/machine-routing', () => ({ machineRegistry: { machineOf: () => 'remote-device' } }));
vi.mock('@renderer/lib/remote-link-target', () => ({ setRemoteLinkTargetProvider: vi.fn() }));
vi.mock('@renderer/lib/session-output-observers', () => ({ observeCommittedTurns: vi.fn(), observePtyOutput: vi.fn() }));
vi.mock('@renderer/app/sessions-on-screen', () => ({
  sessionPageOnScreen: () => fixture.onScreen,
  sessionPagesOnScreen: () => (fixture.onScreen || fixture.tabWindow ? [{ projectId: 'project', sessionId: 'task' }] : []),
}));
vi.mock('@renderer/app/screen-layout-actions', () => ({ raiseWindowOf: vi.fn() }));
vi.mock('@renderer/features/sidebar/sidebar-session-item', () => ({ openSidebarSession: fixture.showSession }));
vi.mock('@renderer/features/sessions/session-pane-ready', () => ({ sessionPaneReady: () => () => true }));
vi.mock('@renderer/lib/stores/app-state', () => ({ appState: {} }));
vi.mock('@renderer/localization/locale-store', () => ({ translateSessionMessage: vi.fn() }));
vi.mock('@renderer/utils/logger', () => ({ log: { warn: vi.fn() } }));
vi.mock('../remote-hosts-store', () => ({ remoteHostsStore: { device: () => null } }));
vi.mock('./machine-port-scanner', () => ({ createMachinePortScanner: () => ({}) }));
vi.mock('./remote-open-external', () => ({ openExternalFromMachine: vi.fn() }));
vi.mock('./remote-pane-viewer', async (original) => ({
  ...await original<typeof import('./remote-pane-viewer')>(),
  startRemotePaneViewer: vi.fn(() => ({ stop: vi.fn(), setBrowser: vi.fn() })),
}));

function openRemoteTarget(target: SessionpagePaneOpenRequest['target']) {
  const viewer = vi.mocked(startRemotePaneViewer).mock.lastCall?.[0];
  if (!viewer) throw new Error('The visible remote session was not subscribed');
  return viewer.open({ requestId: 'request', sessionId: 'agent-session', intent: 'preview', target });
}

describe('visible remote session pane requests', () => {
  beforeAll(() => {
    ensureMachineSessionWiring();
  });

  beforeEach(() => {
    fixture.openLink.mockReset().mockReturnValue(null);
    fixture.openFile.mockClear();
    fixture.showPage.mockClear();
  });

  it('opens a workspace file beside its conversation without giving away focus', async () => {
    expect(await openRemoteTarget({ kind: 'file', path: '/workspace/report.txt' })).toEqual({ ok: true, tabs: [] });
    expect(fixture.openFile).toHaveBeenCalledExactlyOnceWith('text', fixture.tab.args, {
      from: 'conversation', intent: 'navigate', activate: false,
    });
  });

  it('hands a recognized chat link to the chat even without a browser slot', async () => {
    const url = 'https://example.test/chat';
    fixture.openLink.mockResolvedValueOnce(false);
    expect(await openRemoteTarget({ kind: 'browser', url })).toEqual({ ok: false, failure: 'open_failed' });
    expect(await openRemoteTarget({ kind: 'browser', url })).toEqual({ ok: false, failure: 'no_browser' });
    expect(fixture.showPage).not.toHaveBeenCalled();
  });

  describe('a page the person opens from a notice', () => {
    beforeEach(() => {
      fixture.onScreen = true;
      fixture.tabWindow = false;
      fixture.kind = 'ready';
      fixture.openBeside.mockClear();
      fixture.showSession.mockClear();
    });

    async function askedTarget() {
      await openRemoteTarget({ kind: 'external', url: 'http://localhost:5173/' });
      return vi.mocked(openExternalFromMachine).mock.lastCall![0];
    }

    it('brings back a session that has left the screen, then opens the tab in it', async () => {
      const target = await askedTarget();
      fixture.onScreen = false;
      expect(await target.showInBrowserTab('http://localhost:5173/')).toBe(true);
      expect(fixture.showSession).toHaveBeenCalledExactlyOnceWith('project', 'task');
      expect(fixture.openBeside).toHaveBeenCalledExactlyOnceWith('browser', { initialUrl: 'http://localhost:5173/' });
    });

    it('brings up a session of which only a tab is in its own window', async () => {
      const target = await askedTarget();
      fixture.onScreen = false;
      fixture.tabWindow = true;
      expect(await target.showInBrowserTab('http://localhost:5173/')).toBe(true);
      expect(fixture.showSession).toHaveBeenCalledExactlyOnceWith('project', 'task');
    });

    it('leaves a session that is on screen where it is', async () => {
      const target = await askedTarget();
      expect(await target.showInBrowserTab('http://localhost:5173/')).toBe(true);
      expect(fixture.showSession).not.toHaveBeenCalled();
    });

    it('answers that it could not for a session that is gone', async () => {
      const target = await askedTarget();
      fixture.onScreen = false;
      fixture.kind = 'missing';
      expect(await target.showInBrowserTab('http://localhost:5173/')).toBe(false);
      expect(fixture.showSession).not.toHaveBeenCalled();
      expect(fixture.openBeside).not.toHaveBeenCalled();
    });
  });
});
