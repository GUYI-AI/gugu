import type { AgentAppDetailLink } from '@gugu/core/shared/ui/guguLink';
import type { ReactNode } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { beforeEach, describe, expect, it, vi } from 'vitest';

// An App opened from the far-left rail (统筹 10-01): the page it shows is the one its last task's session tab shows —
// the same place, so the same live page moved here, not a second one. What the dock claims is what this reads.
const mocks = vi.hoisted(() => ({
  claims: [] as Record<string, unknown>[],
  params: {} as { appId?: string; tab?: string; agentDetail?: AgentAppDetailLink; agentDetailFrom?: 'apps' },
  setParams: vi.fn(),
  navigate: vi.fn(),
  configureDevice: undefined as ((id?: string) => void) | undefined,
  openAgent: undefined as ((id: string) => void) | undefined,
  closeAgent: undefined as (() => void) | undefined,
  createWithAgent: undefined as (() => void) | undefined,
  lastSession: undefined as { projectId: string; sessionId: string } | undefined,
  main: null as { kind: string; enabled: boolean; extensionName: string; extensionId?: string } | null,
  manifest: undefined as { contributes: Record<string, unknown> } | undefined,
  frames: [] as Record<string, unknown>[],
  tabs: [] as { kind: string; enabled: boolean; extensionName: string; extensionId: string }[],
  said: { title: null, badge: null, error: null } as { title: string | null; badge: string | number | null; error: string | null },
  saidFor: [] as [string | null, string][],
  toggle: null as null | (() => void),
  loaded: true,
  updates: { state: 'unknown' } as { state: 'unknown' } | { state: 'value'; value: { summary?: Record<string, unknown> } },
}));

vi.mock('@renderer/features/extensions/extension-surface-store', async (original) => ({
  ...await original<typeof import('@renderer/features/extensions/extension-surface-store')>(),
  extensionSurfaceStore: {
    said: (sessionId: string | null, tabId: string) => {
      mocks.saidFor.push([sessionId, tabId]);
      return mocks.said;
    },
  },
}));

vi.mock('@renderer/features/extensions/extension-shared-slot', () => ({
  ExtensionSharedSlot: (props: Record<string, unknown>) => {
    mocks.claims.push(props);
    return null;
  },
}));
// What the market says of the installed Apps (`marketUpdates`), as the replica reads it.
vi.mock('@/lib/replica', async (original) => ({ ...(await original<object>()), useReplica: () => mocks.updates }));
// What is installed here, as the replica reads it (`loaded` false: not read yet).
vi.mock('@renderer/features/extensions/installed-extensions', () => {
  const apps = { mainTabOf: () => mocks.main, manifestFor: () => mocks.manifest, get allTabContributions() { return mocks.tabs; } };
  return {
    LOCAL_HOST: 'local',
    marketUpdates: {},
    installedExtensions: { refresh: async () => undefined },
    useInstalledApps: () => (mocks.loaded ? { state: 'value', value: apps, stale: false, error: null } : { state: 'unknown' }),
  };
});
// #1925 The frame beside a bound conversation is app-conversation-frame.test.tsx's: here, only whether it is chosen.
vi.mock('./app-conversation-frame', () => ({
  AppConversationFrame: (props: Record<string, unknown>) => { mocks.frames.push(props); return null; },
}));
vi.mock('@renderer/lib/layout/navigation-provider', () => ({
  useParams: () => ({ params: mocks.params, setParams: mocks.setParams }),
  useNavigate: () => ({ navigate: mocks.navigate }),
}));
vi.mock('@renderer/lib/components/nav-buttons', () => ({ navigateBack: vi.fn() }));
vi.mock('@renderer/lib/stores/app-state', () => ({
  appState: { navigation: { viewParamsStore: { get session() { return mocks.lastSession; } } } },
}));
vi.mock('@renderer/features/sessions/stores/session-selectors', () => ({
  getSessionPageStore: (projectId: string, sessionId: string) =>
    projectId === 'project-1' && sessionId === 'task-1' ? { workspaceId: 'workspace-1', viewModel: { paneLayout: {} } } : undefined,
}));
vi.mock('@renderer/features/sessions/stores/workspace-registry', () => ({
  workspaceRegistry: { get: () => ({ path: '/repo/task-1' }) },
}));
vi.mock('@renderer/features/sessions/view/session-pane-policy', () => ({ activeChatSessionId: () => 'conversation-1' }));
vi.mock('@renderer/localization/use-session-messages', () => ({ useSessionMessages: () => ({ translate: (key: string) => key }) }));
// The 「App」 page's own pieces: not what this file judges.
vi.mock('@renderer/features/extensions/installed/InstalledManager', () => ({ InstalledManager: () => null }));
vi.mock('@renderer/features/library/extensions-library-page', () => ({
  ExtensionsLibraryPage: ({ onOpenAgentDetail }: { onOpenAgentDetail: (id: string) => void }) => {
    mocks.openAgent = onOpenAgentDetail;
    return <div data-testid="app-list" />;
  },
}));
vi.mock('./agent-app-detail-dialog', () => ({
  AgentAppDetailDialog: ({ agentId, onClose, onCreate, onConfigureDevice }: { agentId: string; onClose(): void; onCreate(): void; onConfigureDevice(id?: string): void }) => {
    mocks.closeAgent = onClose;
    mocks.configureDevice = onConfigureDevice;
    mocks.createWithAgent = onCreate;
    return <div role="dialog" data-testid="agent-detail">{agentId}</div>;
  },
}));
vi.mock('@renderer/features/library/library-host', () => ({
  LibraryHostProvider: ({ children }: { children: ReactNode }) => children,
  LOCAL_LIBRARY_HOST: { key: 'local', remote: null },
  machineLibraryHost: vi.fn(),
}));
vi.mock('@renderer/lib/components/page-layout', () => ({
  PageContent: ({ children }: { children: ReactNode }) => children,
  PageLayout: ({ children }: { children: ReactNode }) => children,
}));
vi.mock('@renderer/lib/components/titlebar/shell-titlebar', async () => ({
  ShellTitlebar: ({ leftSlot, children }: { leftSlot?: ReactNode; children?: ReactNode }) => <>{leftSlot}{children}</>,
  PageModalClose: (await import('react')).createContext(null),
}));
// The chat panel's own mark (AppErrorMark): this file judges where it is put and that it opens, not how it looks.
vi.mock('@/components/appSlot/AppErrorMark', () => ({
  AppErrorMark: (props: { error: string; onToggle: () => void; testId: string }) => {
    mocks.toggle = props.onToggle;
    return <button type="button" data-testid={props.testId} title={props.error} />;
  },
  AppErrorDetails: (props: { error: string; testId: string }) => <div data-testid={props.testId}>{props.error}</div>,
}));

const { appView, appsView } = await import('./apps-views');
const { WINDOW_CONTROL_BAR_HEIGHT_PX } = await import('@/lib/window-chrome');

describe('an App opened from the far-left rail', () => {
  beforeEach(() => {
    mocks.claims.length = 0;
    mocks.frames.length = 0;
    mocks.tabs = [];
    mocks.manifest = { contributes: {} };
    mocks.saidFor.length = 0;
    mocks.said = { title: null, badge: null, error: null };
    mocks.params = { appId: 'clock' };
    mocks.main = { kind: 'clock.main', enabled: true, extensionName: 'Clock' };
    mocks.lastSession = { projectId: 'project-1', sessionId: 'task-1' };
    mocks.loaded = true;
    mocks.updates = { state: 'unknown' };
  });

  it('uses the same live page title as its task tab and keeps the App name as the initial title', () => {
    expect(renderToStaticMarkup(<appView.TitlebarSlot />)).toContain('>Clock</span>');
    mocks.said = { title: 'Timer running', badge: null, error: null };
    const markup = renderToStaticMarkup(<appView.TitlebarSlot />);
    expect(markup).toContain('>Timer running</span>');
    expect(markup).not.toContain('>Clock</span>');
    expect(mocks.saidFor).toContainEqual([null, 'dock']);
  });

  // 真源原则 13: the rail's App sits nowhere — what the person is looking at is `getAppState()`'s. Control (the parent
  // commit cbe5b6fd36): it claimed the last session looked at, and its context said that session (before L11 复核 49,
  // a made-up 'draft').
  it('claims its page in no session, a session looked at or not: no session id, no working copy', () => {
    renderToStaticMarkup(<appView.MainPanel />);
    expect(mocks.claims).toEqual([{ tabKind: 'clock.main', tabId: 'dock' }]);
  });

  // 125 10-06 (R's A/B): an App whose page draws from its top edge sat beneath its own name — 「R dice」 over 「Score 17」.
  // The title bar is a zero-height band over the main area; the page starts under it, as a session's tabs do. Control
  // (the parent commit): the slot filled the main area from its top, no room left.
  it('its page starts under the title band (the App\'s name, the window\'s handle), as a session\'s tabs do', () => {
    const markup = renderToStaticMarkup(<appView.MainPanel />);
    expect(markup).toContain(`padding-top:${WINDOW_CONTROL_BAR_HEIGHT_PX}px`);
    expect(mocks.claims).toEqual([{ tabKind: 'clock.main', tabId: 'dock' }]);
  });

  // 125 10-06 (R's A/B): reportError lit the chat panel's red dot and a session tab, but the App's own page — where a notify
  // or link naming no place opens — showed nothing. The same mark as the chat panel's (AppErrorMark), read from the page's
  // own slot. Control (the parent commit): no mark at all.
  // 125 10-06 04:51: where the chat panel puts it — in the title row beside the name, not a row of its own with a line
  // under it; pressed, the whole of it opens over the page.
  it('a page that reported an error shows the chat panel\'s mark beside its name in the title row; pressed, the whole of it', () => {
    mocks.said = { title: null, badge: null, error: 'Could not save: the disk is full' };
    const title = renderToStaticMarkup(<appView.TitlebarSlot />);
    expect(mocks.saidFor).toContainEqual([null, 'dock']);
    expect(title).toMatch(/Clock<\/span><button[^>]*data-testid="app-page-error"[^>]*title="Could not save: the disk is full"/);
    // The page itself has no row of its own for it, and no text until the mark is pressed.
    expect(renderToStaticMarkup(<appView.MainPanel />)).not.toContain('app-page-error');
    mocks.toggle!();
    expect(renderToStaticMarkup(<appView.MainPanel />)).toContain('<div data-testid="app-page-error-details">Could not save: the disk is full</div>');
    mocks.toggle!();
    expect(renderToStaticMarkup(<appView.MainPanel />)).not.toContain('app-page-error-details');
    mocks.said = { title: null, badge: null, error: null };
    expect(renderToStaticMarkup(<appView.TitlebarSlot />)).not.toContain('app-page-error');
  });

  it('switched off, it claims nothing and says where it is switched back on — under the title bar, as the page would sit', () => {
    mocks.main = { kind: 'clock.main', enabled: false, extensionName: 'Clock' };
    // The title bar is a band over the top of the main area: the line sits in the page's own frame, which starts under
    // it — before, a bare line drew from the top edge, over the App's name and the window's buttons.
    expect(renderToStaticMarkup(<appView.MainPanel />)).toMatch(/data-testid="app-page"[^>]*>[^]*extensions\.turnOnInSettings/);
    expect(renderToStaticMarkup(<appView.MainPanel />)).toContain(`padding-top:${WINDOW_CONTROL_BAR_HEIGHT_PX}px`);
    expect(mocks.claims).toEqual([]);
  });

  // Reload, then the rail's App clicked before what is installed is read — the page said 「已停用」 and the title was
  // empty, then the App and its name appeared. Not read yet: the page held whole, the name's place held, nothing claimed.
  it('before what is installed is read, it never says switched off: the page and the name\'s place are held', () => {
    mocks.loaded = false;
    const page = renderToStaticMarkup(<appView.MainPanel />);
    expect(page).toContain('data-testid="app-page-unknown"');
    expect(page).not.toContain('extensions.turnOnInSettings');
    expect(mocks.claims).toEqual([]);
    expect(renderToStaticMarkup(<appView.TitlebarSlot />)).toContain('data-unknown');
  });

  // Removed, or installed and not loading: nothing to switch on — it says the App does not run, and what the market says of it.
  it('an App not here or not loading is not told to be switched on: it does not run, with the market\'s word on it', () => {
    mocks.main = null;
    let page = renderToStaticMarkup(<appView.MainPanel />);
    expect(page).toContain('data-testid="app-page-not-running"');
    expect(page).toContain('extensions.activationFailed');
    expect(page).not.toContain('extensions.turnOnInSettings');
    expect(mocks.claims).toEqual([]);
    mocks.updates = { state: 'value', value: { summary: { checkedAt: '', updates: {}, yanked: {}, deprecated: { clock: { note: 'Retired; remove it.', replacedBy: null } }, gone: [] } } };
    page = renderToStaticMarkup(<appView.MainPanel />);
    expect(page).toContain('extensions.activationFailed');
    expect(page).toContain('Retired; remove it.');
  });

  // #1925 Only an App placing its main page beside its binding gets the conversation's frame; every other page is as before.
  it('an App whose main page is placed beside its bound conversation gets that frame; any other page is drawn as before', () => {
    mocks.main = { kind: 'today.main', enabled: true, extensionName: 'Today', extensionId: 'today' };
    mocks.manifest = { contributes: { conversationSurface: { binding: 'main', placement: 'side-panel' } } };
    renderToStaticMarkup(<appView.MainPanel />);
    expect(mocks.frames).toEqual([{ extensionId: 'today', tabKind: 'today.main' }]);
    expect(mocks.claims).toEqual([]);
    // Another of its tabs, opened by name, is not the main page: it is drawn alone, as before.
    mocks.frames.length = 0;
    mocks.params = { appId: 'today', tab: 'notes' };
    mocks.tabs = [{ kind: 'today.notes', enabled: true, extensionName: 'Today', extensionId: 'today' }];
    renderToStaticMarkup(<appView.MainPanel />);
    expect(mocks.frames).toEqual([]);
    expect(mocks.claims).toEqual([{ tabKind: 'today.notes', tabId: 'dock' }]);
  });

  it('keeps the list mounted while an agent detail is open and creates with the same agent', () => {
    mocks.params = {};
    expect(renderToStaticMarkup(<appsView.MainPanel />)).toContain('data-testid="app-list"');
    mocks.openAgent?.('claude');
    const agentDetail = { kind: 'agent-app-detail', agentId: 'claude', deviceId: undefined } as const;
    expect(mocks.setParams).toHaveBeenCalledWith({ agentDetail, agentDetailFrom: 'apps' });

    mocks.params = { agentDetail, agentDetailFrom: 'apps' };
    const detail = renderToStaticMarkup(<appsView.MainPanel />);
    expect(detail).toContain('<div class="contents"><div data-testid="app-list"');
    expect(detail).not.toContain('hidden=""');
    expect(detail).toContain('role="dialog"');
    expect(detail).toContain('data-testid="agent-detail">claude');
    mocks.createWithAgent?.();
    expect(mocks.navigate).toHaveBeenCalledWith('new-session', { agentId: 'claude', deviceId: undefined });
    mocks.closeAgent?.();
    expect(mocks.setParams).toHaveBeenLastCalledWith({ agentDetail: undefined, agentDetailFrom: undefined });
  });

  it.each([undefined, 'studio'])('opens settings and Installed on the same selected device (%s)', deviceId => {
    mocks.params = { agentDetail: { kind: 'agent-app-detail', agentId: 'claude' }, agentDetailFrom: 'apps' };
    renderToStaticMarkup(<appsView.MainPanel />);
    mocks.configureDevice!(deviceId);
    expect(mocks.navigate).toHaveBeenLastCalledWith('apps', {
      location: { tab: 'agents', installed: { deviceId, focusId: 'claude', layout: undefined } },
      agentDetail: { kind: 'agent-app-detail', agentId: 'claude', deviceId },
      agentDetailFrom: 'apps',
    });
  });

  it('an agent detail link keeps its device when the dialog creates a session', () => {
    mocks.params = { agentDetail: { kind: 'agent-app-detail', agentId: 'codex', deviceId: 'studio' }, agentDetailFrom: 'apps' };
    const detail = renderToStaticMarkup(<appsView.MainPanel />);
    expect(detail).toContain('role="dialog"');
    mocks.createWithAgent?.();
    expect(mocks.setParams).toHaveBeenLastCalledWith({ agentDetail: undefined, agentDetailFrom: undefined });
    expect(mocks.navigate).toHaveBeenLastCalledWith('new-session', { agentId: 'codex', deviceId: 'studio' });
  });

  it('the Apps page and an App\'s page are modals over the page you were on', () => {
    expect(appView.modal).toBe(true);
    expect(appsView.modal).toBe(true);
  });
});
