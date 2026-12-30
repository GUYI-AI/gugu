import { act, useSyncExternalStore } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, expect, it, vi } from 'vitest';
import { observable, runInAction } from 'mobx';
import { cdp, page } from 'vitest/browser';
import '@/styles/tokens.css';
import '@renderer/index.css';
import { DesktopLiveWindowConversation } from '../../features/live-window/DesktopLiveWindowConversation';
import { LiveWindowModel } from '../../features/live-window/model';
import { AgentConversationView } from '@renderer/lib/chat/agent-conversation-view';
import { loadChatUi } from '@renderer/lib/chat/chat-transcript';

const state = vi.hoisted(() => ({ model: null as unknown as LiveWindowModel, page: undefined as { state: string } | undefined, shown: false }));
vi.mock('@renderer/lib/machine-routing', async (importOriginal) => ({ ...await importOriginal<object>(), machineRegistry: { machineOf: () => null } }));
vi.mock('../../features/sessions/stores/session-agent-bindings', () => ({ sessionAgentBindings: { bindingFor: () => ({ agentUserId: 'agent' }) } }));
vi.mock('../../features/sessions/stores/session-selectors', () => ({ getSessionPageStore: () => state.page }));
vi.mock('../../features/remote-hosts/remote-hosts-store', () => ({ remoteHostsStore: { connectionState: () => 'connected' } }));
vi.mock('../../features/live-window/desktop-context', () => ({ bindDesktopLiveWindowActivity: () => {} }));
vi.mock('../../features/browser/agent-browser-state', () => ({ agentBrowserState: (browserId: string) => browserId.startsWith('agent-page') ? 'lent' : 'idle' }));
vi.mock('../../features/live-window/desktop-transport', () => ({ desktopLiveWindowTransport: () => ({}), desktopSourceTab: (_device: unknown, _session: unknown, kind: string) => ({ kind: kind === 'computer' ? 'computer-use.preview' : 'browser', args: {} }) }));
vi.mock('../../features/live-window/use-live-window-conversation', () => ({
  liveWindowConversationKey: () => 'chat',
  useLiveWindowConversation: ({ context }: { context: { shown: boolean } }) => {
    state.shown = context.shown;
    const snapshot = useSyncExternalStore(state.model.subscribe, state.model.getSnapshot);
    return { ...snapshot, sources: snapshot.sources.map(source => ({ ...source, picture: <div>Live picture</div> })),
      conversation: Object.assign(state.model, { setSourceTab: () => {} }), dispatch: state.model.dispatch.bind(state.model) };
  },
}));
const chatPane = vi.hoisted(() => ({ paneId: 'pane', pane: {
  ctx: { projectId: 'project' },
  entries: new Map([['chat', { tabId: 'chat', kind: 'acp-chat', state: { sessionId: 'task' } }]]),
  resolvedTabs: [{ tabId: 'chat', kind: 'acp-chat', isActive: true }],
} }));
vi.mock('../../features/tabs/pane-context', () => ({ usePaneContext: () => chatPane }));
type TestTab = { tabId: string; kind: string; isActive: boolean; resource?: { browserId: string } };
// The layout is observable: the chat's window reads its tabs as the real panes do, without being mounted again.
const besidePane = vi.hoisted(() => ({ paneId: 'beside', pane: { tabs: null as unknown as { get(): TestTab[]; set(tabs: TestTab[]): void },
  get resolvedTabs(): TestTab[] { return this.tabs.get(); }, set resolvedTabs(tabs: TestTab[]) { runInAction(() => this.tabs.set(tabs)); },
  closed: [] as string[], requestCloseTab(tabId: string) { this.closed.push(tabId); }, setActiveTab() {} } }));
besidePane.pane.tabs = observable.box<TestTab[]>([], { deep: false });
vi.mock('../../features/tabs/pane-layout-context', () => ({ usePaneLayoutContext: () => ({ groups: [chatPane, besidePane],
  windowPanes: new Map(), isPaneShown: () => true, open() {} }) }));

// CDP takes top-page coordinates; Vitest renders this test in an iframe.
const topPage = (x: number, y: number) => {
  for (let frameWindow: Window = window; frameWindow.frameElement; frameWindow = frameWindow.parent) {
    const frame = frameWindow.frameElement as HTMLElement, outer = frame.getBoundingClientRect(), factor = outer.width / frame.offsetWidth;
    x = outer.left + (frame.clientLeft + x) * factor; y = outer.top + (frame.clientTop + y) * factor;
  }
  return { x, y };
};
let root: Root | undefined, host: HTMLDivElement | undefined;
let dispose = () => {};
afterEach(() => { state.page = undefined; besidePane.pane.resolvedTabs = []; besidePane.pane.closed = []; act(() => root?.unmount()); dispose(); host?.remove(); root = undefined; host = undefined; });

it('asks for the live picture of a session this page is creating only once its host has the row', async () => {
  state.model = new LiveWindowModel('desktop');
  const creating = observable({ state: 'unregistered' });
  state.page = creating;
  host = document.body.appendChild(document.createElement('div'));
  root = createRoot(host);
  await act(async () => root!.render(<DesktopLiveWindowConversation kind="acp-chat"><div /></DesktopLiveWindowConversation>));
  expect(state.shown).toBe(false);
  await act(async () => runInAction(() => { creating.state = 'unprovisioned'; }));
  expect(state.shown).toBe(true);
});

it('paints the desktop small window above a real long user message', async () => {
  await page.viewport(1280, 960);
  state.model = new LiveWindowModel('desktop');
  const context = { conversationId: 'task', deviceId: 'local', sessionId: 'task', agentId: 'agent', privateAgentChat: true, shown: true };
  state.model.activate(context);
  state.model.observe(context, [{ ...context, id: 'screen', kind: 'browser', title: 'Browser', status: 'operating', size: { width: 1280, height: 900 } }]);
  const { createChatContext, createChatState } = await loadChatUi();
  const chatContext = createChatContext({ locale: () => 'en-US', layout: { preset: 'double', userGutter: 0 } });
  const chat = createChatState(chatContext);
  chat.transcript.history.seed([{ id: 'turn', seq: 1, initiator: 'user', outcome: { kind: 'done' }, items: [
    { kind: 'message', id: 'long-input', seq: 0, role: 'user', text: 'A long user message that spans the live picture.\n\n'.repeat(22) },
  ] }]);
  dispose = () => { chat.dispose(); chatContext.dispose(); };
  host = document.body.appendChild(document.createElement('div'));
  host.className = 'gugu-skin emlight'; host.style.cssText = 'position:relative;width:1000px;height:800px';
  root = createRoot(host);
  await act(async () => root!.render(<DesktopLiveWindowConversation kind="acp-chat">
    <AgentConversationView context={chatContext} state={chat} style={{ position: 'absolute', inset: 0 }} />
  </DesktopLiveWindowConversation>));
  await vi.waitFor(() => {
    const window = host!.querySelector<HTMLElement>('[data-live-window]')!;
    const message = host!.querySelector<HTMLElement>('[data-user-card]')!;
    expect(window).not.toBeNull(); expect(message).not.toBeNull();
    const a = window.getBoundingClientRect(), b = message.getBoundingClientRect();
    const left = Math.max(a.left, b.left), right = Math.min(a.right, b.right);
    const top = Math.max(a.top, b.top), bottom = Math.min(a.bottom, b.bottom, 800);
    expect(right - left).toBeGreaterThan(20); expect(bottom - top).toBeGreaterThan(20);
    expect(document.elementFromPoint((left + right) / 2, (top + bottom) / 2)?.closest('[data-live-window]')).toBe(window);
  });
  if (import.meta.env.VITE_OWNER_CAPTURE_PHASE) await page.screenshot({ element: host,
    path: `__screenshots__/live-window-3081-floating-${import.meta.env.VITE_OWNER_CAPTURE_PHASE}.png` });
});

it.each(['browser', 'computer'] as const)('resizes the %s small window from a corner without changing message width or covering the composer', async kind => {
  await page.viewport(1280, 960);
  state.model = new LiveWindowModel('desktop');
  const context = { conversationId: 'task', deviceId: 'local', sessionId: 'task', agentId: 'agent', privateAgentChat: true, shown: true };
  state.model.activate(context);
  state.model.observe(context, [{ ...context, id: 'screen', kind, title: 'Screen', status: 'operating', size: { width: 650, height: 600 } }]);
  host = document.body.appendChild(document.createElement('div'));
  host.className = 'gugu-skin emlight'; host.style.cssText = 'position:relative;width:800px;height:500px';
  root = createRoot(host);
  await act(async () => root!.render(<DesktopLiveWindowConversation kind="acp-chat">
    <div data-test-message-list style={{ height: 350 }}>Conversation</div>
    <textarea data-region="composer" aria-label="Test composer" />
  </DesktopLiveWindowConversation>));
  const box = (selector: string) => host!.querySelector<HTMLElement>(selector)!.getBoundingClientRect();
  await vi.waitFor(() => expect(host!.querySelector('[data-live-window="floating"]')).not.toBeNull());
  const before = box('[data-test-message-list]');
  const small = box('[data-live-window]');
  const mouse = (type: 'mouseMoved' | 'mousePressed' | 'mouseReleased', x: number, y: number) =>
    cdp().send('Input.dispatchMouseEvent', { type, ...topPage(x, y), button: 'left', buttons: type === 'mouseReleased' ? 0 : 1, clickCount: 1 });
  await mouse('mouseMoved', small.left + 3, small.top + 3); await mouse('mousePressed', small.left + 3, small.top + 3);
  for (const step of [1, 2, 3, 4]) await mouse('mouseMoved', small.left + 3 - 200 * step, small.top + 3 - 200 * step);
  await mouse('mouseReleased', small.left - 797, small.top - 797);
  await vi.waitFor(() => expect(box('[data-live-window]').width).toBeGreaterThan(small.width + 50));
  const after = box('[data-test-message-list]'), grown = box('[data-live-window]');
  expect(after.width).toBe(before.width);
  expect(after.left).toBe(before.left);
  expect(grown.right).toBeLessThanOrEqual(after.right);
  expect(grown.bottom).toBeLessThan(box('[data-region="composer"]').top);
  await page.getByRole('textbox', { name: 'Test composer' }).click();
  await new Promise(resolve => setTimeout(resolve, 100));
  expect(box('[data-live-window="floating"]').width).toBe(grown.width);
});

it('hides the small window while the page\'s own tab is on screen beside the chat, and shows it again when that tab is not', async () => {
  state.model = new LiveWindowModel('desktop');
  const context = { conversationId: 'task', deviceId: 'local', sessionId: 'task', agentId: 'agent', privateAgentChat: true, shown: true };
  state.model.activate(context);
  state.model.observe(context, [{ ...context, id: 'screen', kind: 'browser', title: 'Browser', status: 'operating', size: { width: 1280, height: 900 } }]);
  host = document.body.appendChild(document.createElement('div'));
  host.className = 'gugu-skin emlight'; host.style.cssText = 'position:relative;width:1000px;height:800px';
  const render = async () => {
    act(() => root?.unmount());
    root = createRoot(host!);
    await act(async () => root!.render(<DesktopLiveWindowConversation kind="acp-chat"><div /></DesktopLiveWindowConversation>));
  };
  besidePane.pane.resolvedTabs = [{ tabId: 'page', kind: 'browser', isActive: true, resource: { browserId: 'agent-page' } }];
  await render();
  expect(host.querySelector('[data-live-window]')).toBeNull();
  besidePane.pane.resolvedTabs = [{ tabId: 'page', kind: 'browser', isActive: false, resource: { browserId: 'agent-page' } }, { tabId: 'notes', kind: 'file', isActive: true }];
  await render();
  await vi.waitFor(() => expect(host!.querySelector('[data-live-window]')).not.toBeNull());
  besidePane.pane.resolvedTabs = [{ tabId: 'page', kind: 'browser', isActive: true, resource: { browserId: 'agent-page' } }];
  await render();
  await new Promise(resolve => setTimeout(resolve, 100));
  expect(host.querySelector('[data-live-window]')).toBeNull();
});

it('has one switch: closing the page\'s tab closes the view, and closing the view closes its tab', async () => {
  state.model = new LiveWindowModel('desktop');
  const context = { conversationId: 'task', deviceId: 'local', sessionId: 'task', agentId: 'agent', privateAgentChat: true, shown: true };
  state.model.activate(context);
  state.model.observe(context, [{ ...context, id: 'screen', kind: 'browser', title: 'Browser', status: 'operating', size: { width: 1280, height: 900 } }]);
  host = document.body.appendChild(document.createElement('div'));
  host.className = 'gugu-skin emlight'; host.style.cssText = 'position:relative;width:1000px;height:800px';
  root = createRoot(host);
  const render = () => act(async () => root!.render(<DesktopLiveWindowConversation kind="acp-chat"><div /></DesktopLiveWindowConversation>));
  const agentTab = { tabId: 'page', kind: 'browser', isActive: true, resource: { browserId: 'agent-page' } };
  const ownTab = { tabId: 'mine', kind: 'browser', isActive: false, resource: { browserId: 'person-page' } };
  besidePane.pane.resolvedTabs = [agentTab, ownTab];
  await render();
  expect(host.querySelector('[data-live-window]')).toBeNull();
  // The person closes the page's tab: the small window does not take over.
  besidePane.pane.resolvedTabs = [ownTab];
  await render();
  await vi.waitFor(() => expect(state.model.getSnapshot().presentation?.mode).toBe('closed'));
  await render();
  expect(host.querySelector('[data-live-window]')).toBeNull();
  // Opened again (details card / header icon) with no tab on screen: the small window shows it.
  act(() => state.model.dispatch({ type: 'toggle-window' }));
  await render();
  await vi.waitFor(() => expect(host!.querySelector('[data-live-window]')).not.toBeNull());
  // The page's tab comes back beside the chat, not in front; closing the view there closes that tab too, never the person's own.
  besidePane.pane.resolvedTabs = [{ ...agentTab, isActive: false }, ownTab];
  await render();
  act(() => state.model.dispatch({ type: 'toggle-window' }));
  await render();
  await vi.waitFor(() => expect(besidePane.pane.closed).toEqual(['page']));
  expect(host.querySelector('[data-live-window]')).toBeNull();
});

it('leaves the other page an Agent holds when one of its two tabs closes', async () => {
  state.model = new LiveWindowModel('desktop');
  const context = { conversationId: 'task', deviceId: 'local', sessionId: 'task', agentId: 'agent', privateAgentChat: true, shown: true };
  state.model.activate(context);
  state.model.observe(context, [{ ...context, id: 'screen', kind: 'browser', title: 'Browser', status: 'operating', size: { width: 1280, height: 900 } }]);
  host = document.body.appendChild(document.createElement('div'));
  host.className = 'gugu-skin emlight'; host.style.cssText = 'position:relative;width:1000px;height:800px';
  root = createRoot(host);
  const render = () => act(async () => root!.render(<DesktopLiveWindowConversation kind="acp-chat"><div /></DesktopLiveWindowConversation>));
  const tab = (tabId: string, isActive: boolean) => ({ tabId, kind: 'browser', isActive, resource: { browserId: `agent-page-${tabId}` } });
  const mode = () => state.model.getSnapshot().presentation?.mode;
  besidePane.pane.resolvedTabs = [tab('one', false), tab('two', true)];
  await render();
  besidePane.pane.resolvedTabs = [tab('one', true)];
  await render();
  await new Promise(resolve => setTimeout(resolve, 100));
  expect(besidePane.pane.closed).toEqual([]);
  expect(mode()).not.toBe('closed');
  // The last one closes the view: the small window does not take over.
  besidePane.pane.resolvedTabs = [];
  await render();
  await vi.waitFor(() => expect(mode()).toBe('closed'));
  await render();
  expect(host.querySelector('[data-live-window]')).toBeNull();
});

it('closes every page the Agent holds when the view is closed', async () => {
  state.model = new LiveWindowModel('desktop');
  const context = { conversationId: 'task', deviceId: 'local', sessionId: 'task', agentId: 'agent', privateAgentChat: true, shown: true };
  state.model.activate(context);
  state.model.observe(context, [{ ...context, id: 'screen', kind: 'browser', title: 'Browser', status: 'operating', size: { width: 1280, height: 900 } }]);
  host = document.body.appendChild(document.createElement('div'));
  root = createRoot(host);
  const render = () => act(async () => root!.render(<DesktopLiveWindowConversation kind="acp-chat"><div /></DesktopLiveWindowConversation>));
  besidePane.pane.resolvedTabs = ['one', 'two'].map(tabId => ({ tabId, kind: 'browser', isActive: tabId === 'two', resource: { browserId: `agent-page-${tabId}` } }));
  await render();
  act(() => state.model.dispatch({ type: 'toggle-window' }));
  await render();
  await vi.waitFor(() => expect(besidePane.pane.closed).toEqual(['one', 'two']));
});

it.each([['computer', 'browser'], ['browser', 'computer']] as const)('with the %s tab closed, only its small window goes and the %s stays', async (closed, kept) => {
  state.model = new LiveWindowModel('desktop');
  const context = { conversationId: 'task', deviceId: 'local', sessionId: 'task', agentId: 'agent', privateAgentChat: true, shown: true };
  const observe = (activity: number) => state.model.observe(context, (['browser', 'computer'] as const).map(kind => ({ ...context, id: kind, kind, title: kind,
    status: 'operating' as const, size: { width: 1280, height: 900 }, activity: kind === closed ? activity : 1 })));
  state.model.activate(context);
  observe(2);
  host = document.body.appendChild(document.createElement('div'));
  host.className = 'gugu-skin emlight'; host.style.cssText = 'position:relative;width:1000px;height:800px';
  root = createRoot(host);
  const render = () => act(async () => root!.render(<DesktopLiveWindowConversation kind="acp-chat"><div /></DesktopLiveWindowConversation>));
  const tabs = { browser: { tabId: 'page', kind: 'browser', isActive: false, resource: { browserId: 'agent-page' } },
    computer: { tabId: 'screen', kind: 'computer-use.preview', isActive: false } };
  const front = { tabId: 'notes', kind: 'file', isActive: true };
  const shown = () => { const { visible, sources } = state.model.getSnapshot(); return visible ? sources.map(source => source.kind) : []; };
  besidePane.pane.resolvedTabs = [tabs.browser, tabs.computer, front];
  await render();
  expect(shown()).toEqual(['browser', 'computer']);
  besidePane.pane.resolvedTabs = [tabs[kept], front];
  await render();
  await vi.waitFor(() => expect(shown()).toEqual([kept]));
  // The Agent's next step on the closed one does not bring it back, and the other tab stays.
  await act(async () => observe(3));
  await render();
  expect(shown()).toEqual([kept]);
  expect(besidePane.pane.closed).toEqual([]);
  expect(host.querySelector('[data-live-window]')).not.toBeNull();
  // Its tab opened again does.
  besidePane.pane.resolvedTabs = [tabs.browser, tabs.computer, front];
  await render();
  await vi.waitFor(() => expect(shown()).toEqual(['browser', 'computer']));
});

it('opens with one click after one source was closed and the other ended', () => {
  const model = new LiveWindowModel('desktop');
  const context = { conversationId: 'task', deviceId: 'local', sessionId: 'task', agentId: 'agent', privateAgentChat: true, shown: true };
  const source = (kind: 'browser' | 'computer') => ({ ...context, id: kind, kind, title: kind, status: 'operating' as const, size: null });
  model.activate(context);
  model.observe(context, [source('browser'), source('computer')]);
  model.dispatch({ type: 'close', kind: 'computer' });
  model.observe(context, [source('computer')]);
  expect(model.getSnapshot().visible).toBe(false);
  model.dispatch({ type: 'toggle-window' });
  expect(model.getSnapshot().visible).toBe(true);
});
