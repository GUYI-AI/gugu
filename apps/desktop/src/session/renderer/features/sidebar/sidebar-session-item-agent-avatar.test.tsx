// @vitest-environment jsdom
// #2548 inner column agent rows: with `agentAvatar`, the session row's leading slot draws the agent's own face (the chat
// list's Avatar, at the slot's 14px) instead of the harness logo; the trailing status mark stays. Without an agent
// identity, or without the prop, the harness logo stays.
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { presentAgentStatus, type AgentStatusPresentation } from '@gugu/core/shared/agentStatusPresentation';

(globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const state = vi.hoisted(() => ({
  agentUserId: 'agent-1' as string | null,
  presentation: null as AgentStatusPresentation | null,
  view: 'chat',
  cursorFromPointer: vi.fn(),
  navigate: vi.fn(),
  openWhenReady: vi.fn(),
  showBeside: vi.fn(),
  showInWindow: vi.fn(),
  raiseWindow: vi.fn(),
}));
vi.mock('@renderer/features/sessions/stores/session-agent-bindings', () => ({
  sessionAgentBindings: { bindingFor: () => (state.agentUserId ? { agentUserId: state.agentUserId } : undefined) },
}));
vi.mock('@/lib/avatarIdentity', () => ({
  useAvatarIdentity: (id: string) => (id ? { id, type: 'agent', display_name: '定价页搭建', avatar: null, created_at: null } : null),
}));
vi.mock('@/hooks/useShownAgentName', () => ({ useShownAgentName: ({ name }: { name: string }) => name }));
vi.mock('@/components/chat/useAgentsOnCloudComputer', () => ({ useShownAgentStatus: () => ({ presentation: () => state.presentation }) }));
vi.mock('@/hooks/useConversationSessionSummary', () => ({ useConversationSessionSummary: (_id: unknown, _device: unknown, pick: (summary: undefined) => unknown) => pick(undefined) }));
vi.mock('@renderer/features/automations/use-session-schedules', () => ({ useSessionSchedules: () => ({ state: 'value', value: [], stale: false, error: null }) }));
vi.mock('@renderer/lib/stores/use-agents', () => ({
  useAgents: () => ({ state: 'value', stale: false, error: null, value: [{ id: 'claude', name: 'Claude Code', capabilities: { hooks: { kind: 'native' }, sessions: { fork: [] } } }] }),
}));
vi.mock('@renderer/lib/components/agent-icon', () => ({ AgentIcon: ({ id }: { id: string }) => <span data-harness-icon={id} /> }));
vi.mock('./sidebar-session-title', () => ({ SidebarSessionTitle: ({ title }: { title: string }) => <span>{title}</span> }));
vi.mock('./sidebar-identity-card', async () => ({
  SidebarIdentityCard: () => null,
  sidebarIdentityCard: new (await import('@/components/ui/rowHoverCardController')).RowHoverCardController('sidebar-session'),
}));
vi.mock('./sidebar-store', () => ({ mountedSessionPresentation: () => null }));
vi.mock('./session-drop-target', () => ({ sessionDropTarget: () => ({}), nestVerdict: () => true }));
vi.mock('./session-keyboard-nav', () => ({ sessionKeyboardNav: { cursor: null, pendingArchiveSessionId: null, syncCursorFromPointer: state.cursorFromPointer } }));
vi.mock('./with-mounted-session', () => ({ withMountedSession: () => {} }));
vi.mock('@renderer/features/sessions/stores/session-registry', () => ({
  sessionRegistry: {
    get: () => ({
      sessions: {
        get: () => ({
          data: { providerId: 'claude', title: '定价页搭建', isPinned: false, isPinnedToSidebar: false, parentSessionId: null, lastInteractedAt: null },
          status: 'idle',
          detail: null,
          seen: true,
          statusSourceFault: null,
        }),
      },
    }),
  },
}));
vi.mock('@renderer/features/sessions/stores/session-selectors', () => ({ getSessionView: () => undefined }));
vi.mock('@renderer/lib/stores/app-state', () => ({
  appState: { navigation: { get currentViewId() { return state.view; }, viewParamsStore: {}, navigate: state.navigate } },
  sidebarStore: {
    remoteSession: () => undefined,
    rowOfSession: () => 'project-row',
    agentNameOnHoverEnabled: false,
    launchedByAssistant: () => false,
    nestedProjectLabel: () => null,
    parentOf: () => null,
    isWithin: () => false,
  },
}));
// Modules app-state's construction loads read the singleton through app-state-ref: route it to the stand-in above.
vi.mock('@renderer/lib/stores/app-state-ref', async () => {
  const actual = await import('@renderer/lib/stores/app-state');
  return { appState: actual.appState, sidebarStore: actual.sidebarStore, bindAppState: () => {} };
});
vi.mock('@renderer/lib/machine-routing', () => ({ machineRegistry: { machineOf: () => null } }));
vi.mock('@renderer/lib/layout/navigation-provider', () => ({
  useNavigate: () => ({ navigate: () => {} }),
  useParams: () => ({ params: {} }),
  useWorkspaceSlots: () => ({ currentView: 'chat' }),
}));
vi.mock('@/lib/shellIdentity', async (original) => ({ ...(await original<object>()), useShellIdentity: () => null }));
vi.mock('@renderer/features/apps/installed-apps', () => ({ LOCAL_HOST: 'local', useInstalledApps: () => ({ state: 'value', value: { appName: () => undefined }, stale: false, error: null }) }));
vi.mock('@renderer/features/sessions/archive-session-flow', () => ({ requestArchiveSession: () => {} }));
vi.mock('@renderer/features/sessions/set-session-parent-flow', () => ({ moveSessionUnder: () => {} }));
vi.mock('@renderer/features/sessions/fork-session', () => ({ startSessionFork: () => {} }));
vi.mock('@renderer/features/sessions/open-session-in-session', () => ({ openSessionInSessionWhenReady: state.openWhenReady }));
vi.mock('@renderer/app/screen-layout-actions', () => ({
  closeScreenBlock: () => {},
  isScreenView: (view: string) => view === 'screen',
  showSessionBeside: state.showBeside,
  showInWindow: state.showInWindow,
  raiseWindowOf: state.raiseWindow,
}));
vi.mock('@renderer/lib/commands/registry', () => ({ commandRegistry: { dispatch: () => {} } }));
vi.mock('@/platform', () => ({ platform: { writeClipboardText: () => Promise.resolve() } }));
vi.mock('@renderer/localization/use-session-messages', () => ({
  useSessionMessages: () => ({ translate: (key: string) => key }),
}));

const { SidebarSessionItem, openSidebarSession } = await import('./sidebar-session-item');

let host: HTMLDivElement;
let root: Root;
beforeEach(() => {
  vi.clearAllMocks();
  Object.assign(state, { agentUserId: 'agent-1', presentation: null, view: 'chat' });
  host = document.createElement('div');
  document.body.append(host);
  root = createRoot(host);
});
afterEach(async () => {
  await act(async () => root.unmount());
  host.remove();
});

const render = (agentAvatar: boolean) =>
  act(async () => root.render(<SidebarSessionItem projectId="proj-1" sessionId="conv-1" rowVariant="section" agentAvatar={agentAvatar} />));
const leading = () => host.querySelector('[data-session-id="conv-1"] [aria-label="sidebar.openConversation"]')!.firstElementChild as HTMLElement;
const avatar = () => host.querySelector<HTMLElement>('[data-row-agent-avatar]');
const harnessIcon = () => host.querySelector('[data-harness-icon]');

it('the leading slot is the agent avatar at 14px, not the harness logo', async () => {
  await render(true);
  expect(avatar()?.dataset.rowAgentAvatar).toBe('agent-1');
  expect(leading()).toBe(avatar());
  const face = avatar()!.firstElementChild as HTMLElement;
  expect([face.style.width, face.style.height]).toEqual(['14px', '14px']);
  // No harness badge or status badge on the face: the row's own status mark stays the only one.
  expect(avatar()!.querySelectorAll('.av-status')).toHaveLength(0);
  expect(harnessIcon()).toBeNull();
});

it('keeps the existing trailing status mark next to the avatar', async () => {
  state.presentation = presentAgentStatus({ reading: { status: 'needs_user', detail: 'question' } });
  await render(true);
  expect(avatar()).not.toBeNull();
  expect(host.querySelector('[aria-label^="agentStatus."]')).not.toBeNull();
});

it('without an agent identity the harness logo stays', async () => {
  state.agentUserId = null;
  await render(true);
  expect(avatar()).toBeNull();
  expect(harnessIcon()?.getAttribute('data-harness-icon')).toBe('claude');
});

it('a row that does not ask for it keeps the harness logo', async () => {
  await render(false);
  expect(avatar()).toBeNull();
  expect(harnessIcon()).not.toBeNull();
});

it('moves the keyboard cursor to the clicked conversation and opens it in its owning task', () => {
  const target = { projectId: 'project-1', sessionId: 'conv-1' };
  openSidebarSession(target.projectId, target.sessionId, true);
  expect(state.cursorFromPointer).toHaveBeenCalledExactlyOnceWith({ kind: 'conversation', ...target });
  expect(state.navigate).toHaveBeenCalledExactlyOnceWith('session', target);
  expect(state.openWhenReady).toHaveBeenCalledExactlyOnceWith(target);
  expect(state.showBeside).not.toHaveBeenCalled();
});

it('opens alongside the current screen only after the selected conversation becomes ready', () => {
  state.view = 'screen';
  const target = { projectId: 'project-2', sessionId: 'conv-2' };
  openSidebarSession(target.projectId, target.sessionId, true);
  expect(state.cursorFromPointer).toHaveBeenCalledExactlyOnceWith({ kind: 'conversation', ...target });
  expect(state.navigate).not.toHaveBeenCalled();
  expect(state.openWhenReady).toHaveBeenCalledExactlyOnceWith({ ...target, onReady: expect.any(Function) });
  expect(state.showBeside).not.toHaveBeenCalled();
  state.openWhenReady.mock.calls[0]![0].onReady();
  expect(state.showBeside).toHaveBeenCalledExactlyOnceWith(target);
});

it('opens from a standalone column only in that window after preparation', () => {
  const target = { projectId: 'project-2', sessionId: 'conv-2' };
  openSidebarSession(target.projectId, target.sessionId, false, 'w1');
  expect(state.navigate).not.toHaveBeenCalled();
  expect(state.cursorFromPointer).not.toHaveBeenCalled();
  state.openWhenReady.mock.calls[0]![0].onReady();
  expect(state.showInWindow).toHaveBeenCalledExactlyOnceWith('w1', { kind: 'session', ...target });
});
