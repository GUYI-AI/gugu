// @vitest-environment jsdom
import { observable, runInAction } from 'mobx';
import { act, type ReactNode } from 'react';
import { createRoot } from 'react-dom/client';
import { expect, it, vi } from 'vitest';

const ports = vi.hoisted(() => ({
  navigate: vi.fn(),
  revalidate: vi.fn(),
  cursorFromPointer: vi.fn(),
  publishView: vi.fn(),
  setRetiredAssistant: vi.fn(),
  setAgentNameOnHover: vi.fn(),
  startBindings: vi.fn(),
  startHosts: vi.fn(),
}));
const pages = observable.box<Array<{projectId: string; sessionId: string}>>([]);
vi.mock('@renderer/app/sessions-on-screen', () => ({ sessionPagesOnScreen: () => pages.get() }));
vi.mock('@renderer/features/sessions/stores/session-selectors', () => ({
  getSessionPageStore: () => ({ state: 'unprovisioned', failure: { kind: 'raw', detail: 'directory missing' } }),
}));
const pageView = observable.box('session');
const assistant = observable.box<{ id: string } | null>(null);
vi.mock('@renderer/lib/stores/app-state', () => ({
  appState: { navigation: { revalidate: ports.revalidate, viewParamsStore: { session: { sessionId: 'session-1' }, chat: { chatId: 'dm-1' } } } },
  sidebarStore: { joinedGroups: [], setRetiredAssistantId: ports.setRetiredAssistant, setAgentNameOnHoverEnabled: ports.setAgentNameOnHover },
}));
vi.mock('@renderer/lib/layout/navigation-provider', () => ({
  useNavigate: () => ({ navigate: ports.navigate }),
  useWorkspaceSlots: () => ({ pageView: pageView.get() }),
}));
vi.mock('@renderer/lib/layout/layout-provider', () => ({
  useWorkspaceLayoutContext: () => ({ isLeftOpen: true }), useLeftRailLayout: () => false,
  useSidebarProgressFollow: () => () => {}, sidebarRailTextOpacity: () => 1, SIDEBAR_MAX_WIDTH_PX: 520,
}));
vi.mock('@renderer/features/sessions/stores/session-agent-bindings', () => ({
  sessionAgentBindings: { start: ports.startBindings, bindingFor: () => ({ agentUserId: 'agent-1' }) },
}));
vi.mock('@renderer/features/remote-hosts/remote-hosts-store', () => ({ remoteHostsStore: { start: ports.startHosts } }));
vi.mock('@renderer/features/settings/use-app-settings-key', () => ({ useAppSettingsKey: () => ({ settings: { state: 'loading' } }) }));
vi.mock('@renderer/app/screen-layout', () => ({ screenLayout: { splitKeys: ['chat:group-1', 'session:session-1'] } }));
vi.mock('@renderer/localization/use-session-messages', () => ({ useSessionMessages: () => ({ translate: (key: string) => key }) }));
vi.mock('@/lib/shellIdentity', () => ({ useShellIdentity: () => ({ retiredAssistant: assistant.get() }) }));
vi.mock('@/lib/sidebarChatsBridge', async (importOriginal) => ({
  ...await importOriginal<typeof import('@/lib/sidebarChatsBridge')>(),
  publishSidebarChatView: ports.publishView,
}));
vi.mock('@/hooks/useNativeConversationChat', () => ({ useNativeConversationChat: (id?: string) => id === 'session-1' ? 'session-chat-1' : null }));
vi.mock('./inner-sidebar', () => ({
  innerSidebarChat: { get: () => ({ chatId: 'group-1' }) },
}));
vi.mock('./sidebar-primitives', () => ({
  SidebarContainer: ({ children }: { children: ReactNode }) => <div>{children}</div>,
  SidebarContent: ({ children }: { children: ReactNode }) => <div>{children}</div>,
}));
vi.mock('./session-keyboard-nav', () => ({ sessionKeyboardNav: { syncCursorFromPointer: ports.cursorFromPointer } }));
vi.mock('./use-sidebar-drop', () => ({ useSidebarDrop: () => ({ isDragOver: false }) }));
vi.mock('./sidebar-one-list', () => ({ SidebarOneList: () => null }));
vi.mock('./sidebar-one-list-empty', () => ({ SidebarOneListEmpty: () => null }));
vi.mock('./rail-row-hint', () => ({ RailRowHint: () => null }));
vi.mock('./sidebar-one-list-chrome', () => ({
  SidebarOneListTop: ({ onCreateAgent }: { onCreateAgent: () => void }) => <button type="button" onClick={onCreateAgent}>Create agent</button>,
  SidebarOneListHead: () => null, SidebarOneListFoot: () => null, followListOffset: vi.fn(), ONE_LIST_ROW_SIZE_PX: 52,
}));

const { LeftSidebar } = await import('./left-sidebar');

it('tracks the active sidebar chat and moves the cursor before opening the creation page', async () => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  const host = document.body.appendChild(document.createElement('div'));
  const root = createRoot(host);
  try {
    await act(async () => root.render(<LeftSidebar />));
    expect(ports.startBindings).toHaveBeenCalledTimes(1);
    expect(ports.startHosts).toHaveBeenCalledTimes(1);
    expect(ports.publishView).toHaveBeenLastCalledWith({ focusedChatId: 'group-1', groups: [], explainedErrors: [], split: ['chat:group-1', 'session:session-1'], oneList: true });
    expect(ports.setAgentNameOnHover).toHaveBeenCalledExactlyOnceWith(true);
    expect(ports.revalidate).not.toHaveBeenCalled();

    act(() => runInAction(() => pages.set([{ projectId: 'project-1', sessionId: 'session-1' }])));
    expect(ports.publishView).toHaveBeenLastCalledWith(expect.objectContaining({ explainedErrors: ['agent-1'] }));
    act(() => runInAction(() => pages.set([])));

    act(() => runInAction(() => assistant.set({ id: 'agent-1' })));
    expect(ports.setRetiredAssistant).toHaveBeenLastCalledWith('agent-1');
    expect(ports.revalidate).toHaveBeenCalledTimes(1);

    act(() => runInAction(() => pageView.set('chat')));
    expect(ports.publishView).toHaveBeenLastCalledWith({ focusedChatId: 'dm-1', groups: [], explainedErrors: [], split: ['chat:group-1', 'session:session-1'], oneList: true });

    act(() => host.querySelector('button')!.click());
    expect(ports.cursorFromPointer).toHaveBeenCalledExactlyOnceWith({ kind: 'new-session' });
    expect(ports.navigate).toHaveBeenCalledExactlyOnceWith('new-session');
    expect(ports.cursorFromPointer.mock.invocationCallOrder[0]).toBeLessThan(ports.navigate.mock.invocationCallOrder[0]!);
  } finally {
    act(() => root.unmount());
    host.remove();
    vi.unstubAllGlobals();
  }
});
