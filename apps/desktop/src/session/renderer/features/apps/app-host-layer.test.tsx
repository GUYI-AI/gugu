// @vitest-environment jsdom
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });

// #1925 The session page's half of the host pages over an App's panel (app-host-layer.tsx).
const CHAT = '33000000-0000-4000-8000-000000000003';
const OWNER = '11000000-0000-4000-8000-000000000001';
const OTHER = '22000000-0000-4000-8000-000000000002';
const state = vi.hoisted(() => ({ pages: [] as Record<string, unknown>[] }));
vi.mock('@renderer/features/extensions/extension-shared-slot', () => ({
  ExtensionSharedSlot: (props: Record<string, unknown>) => { state.pages.push(props); return <div data-testid="app-page" />; },
}));
vi.mock('@renderer/features/global-search/search-session', () => ({ searchInChat: vi.fn() }));
vi.mock('@renderer/lib/ipc', () => ({ rpc: { extensions: { reportConversationSurface: async () => ({ success: true }) } } }));
vi.mock('@renderer/lib/stores/app-state', () => ({ appState: { navigation: { navigate: vi.fn() } } }));

// The panel's own pages and their reads (app-host-layer.tsx): not this test's; their modules read the cloud on import.
vi.mock('@renderer/features/assistant/assistant-data', () => ({ useAssistantMachine: () => ({ data: undefined }) }));
vi.mock('@/components/assistant/AssistantProjectsLibrary', () => ({ AssistantProjectsLibrary: () => null }));
vi.mock('@renderer/features/apps/assistant-app-counts', () => ({ AssistantAppCountsSource: () => null }));
const { AppHostLayerFrame: AppDockPage, resetMountedAppPagesForTest } = await import('./app-host-layer');
const { applyExtensionHostAction } = await import('@renderer/features/extensions/host-action-handlers');
const { installShellSlots, readShellSlots } = await import('@/lib/shellSlots');
const { installAppConversationSurfaceBridge, publishAppConversationSurfaces } = await import('@/lib/appConversationSurfaceBridge');
const { installAppHostLayerBridge, readAppHostLayerBridge, resetAppHostLayersForTest, setAppHostLayerAccount } = await import('@/lib/appHostLayerBridge');
const { installAssistantShellBridge, publishAssistantShell } = await import('@/lib/assistantShellBridge');
installShellSlots();
installAssistantShellBridge();
installAppConversationSurfaceBridge();
installAppHostLayerBridge();

let root: Root;
let element: HTMLDivElement;
const find = (testId: string) => element.querySelector(`[data-testid="${testId}"]`);

beforeEach(() => {
  state.pages.length = 0;
  localStorage.clear();
  resetAppHostLayersForTest();
  resetMountedAppPagesForTest();
  setAppHostLayerAccount(OWNER);
  // The window shows this account's assistant (a panel page is drawn only then).
  publishAssistantShell({ cloudAvailable: true, canHostHere: true, cloud: null, loadError: null, ownerName: 'Me', ownerId: OWNER, chatId: CHAT, chatReadFailed: false,
    assistant: { id: 'assistant-1', display_name: 'Dot', avatar: null, created_at: null }, assistantState: 'found', home: null, setup: null, member: true, preparing: false, deviceCount: 1, ownerAvatar: null } as never);
  element = document.createElement('div'); document.body.append(element); root = createRoot(element);
});
afterEach(async () => {
  await act(async () => root.unmount());
  await act(async () => publishAppConversationSurfaces({}));
  element.remove();
});


/**
 * Owner 11-12「设置里面不应该有咕咕设置吧?」: the assistant's setup, its settings (资料) and its connected apps open over its
 * App's panel when the App asks (`gugu.assistant.open`, the host action main sends after its checks), never in Settings.
 */
describe('the assistant\'s own pages over the App\'s panel, asked by the App', () => {
  const shown = (over: Record<string, unknown>) => publishAssistantShell({ cloudAvailable: true, canHostHere: true, cloud: null, loadError: null, ownerName: 'Me',
    ownerId: OWNER, chatId: null, chatReadFailed: false, assistant: null, assistantState: 'none', home: null, setup: 'shell', member: true, preparing: false,
    deviceCount: 1, ownerAvatar: null, ...over } as never);
  const ask = (screen: string, ownerId = OWNER) => act(async () => {
    await applyExtensionHostAction({ origin: { pageId: null, extensionId: 'today', sessionId: null, tabId: 'dock', chatId: null }, action: { kind: 'openAssistantScreen', screen, ownerId } as never });
  });
  const opened = () => readAppHostLayerBridge()!.getSnapshot().today?.kind ?? null;

  it('开通 with no assistant yet: the setup guide over the App\'s intro; back gives the intro again', async () => {
    shown({});
    await act(async () => root.render(<AppDockPage extensionId="today" tabKind="today.main" />));
    await ask('setup');
    expect(opened()).toBe('assistant-setup');
    const page = find('app-host-layer')!;
    expect(page.getAttribute('data-layer')).toBe('assistant-setup');
    // The guide's own card heads it: no panel title, the shell's cell centred where the intro was.
    expect(find('app-host-layer-assistant-setup')).not.toBeNull();
    expect(page.querySelector('.ta-page-title')).toBeNull();
    expect(readShellSlots()!.getSlots().get('app-host-layer:today')).toBe(find('app-host-layer-cell'));
    expect(find('app-page')).toBeNull();
    await act(async () => (find('app-host-layer-back') as HTMLButtonElement).click());
    expect(opened()).toBeNull();
    expect(find('app-page')).not.toBeNull();
  });

  it('the setup guide closes once the assistant is there: the App draws the steps after it', async () => {
    shown({});
    await act(async () => root.render(<AppDockPage extensionId="today" tabKind="today.main" />));
    await ask('setup');
    expect(opened()).toBe('assistant-setup');
    await act(async () => shown({ assistant: { id: 'assistant-1', display_name: 'Dot', avatar: null, created_at: null }, assistantState: 'found', chatId: CHAT, setup: 'connect' }));
    expect(opened()).toBeNull();
    expect(find('app-page')).not.toBeNull();
  });

  it('while it is still being read the guide waits (the page says so), it is not closed as gone', async () => {
    shown({ assistantState: 'loading', setup: null });
    await act(async () => root.render(<AppDockPage extensionId="today" tabKind="today.main" />));
    await ask('setup');
    expect(opened()).toBe('assistant-setup');
  });

  it('with the assistant there: setup and move are its settings page, connected apps its own titled page', async () => {
    await act(async () => root.render(<AppDockPage extensionId="today" tabKind="today.main" />));
    for (const [screen, kind] of [['setup', 'assistant-settings'], ['move', 'assistant-settings'], ['settings', 'assistant-settings'], ['connected-apps', 'assistant-connected-apps']] as const) {
      await ask(screen);
      expect(opened()).toBe(kind);
      expect(find(`app-host-layer-${kind}`)?.querySelector('.ta-page-title')?.textContent).toBeTruthy();
      expect(readShellSlots()!.getSlots().get('app-host-layer:today')).toBe(find('app-host-layer-cell'));
    }
  });

  it('a page of the assistant needs it there; another account, or the App\'s page not on screen, opens nothing', async () => {
    shown({});
    await act(async () => root.render(<AppDockPage extensionId="today" tabKind="today.main" />));
    for (const screen of ['settings', 'move', 'connected-apps', 'projects']) await expect(ask(screen)).rejects.toThrow(/assistant/);
    await expect(ask('setup', OTHER)).rejects.toThrow(/account/);
    await act(async () => root.render(<div />));
    await expect(ask('setup')).rejects.toThrow(/not on screen/);
    expect(readAppHostLayerBridge()!.getSnapshot()).toEqual({});
  });
});
