import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { AppModalPresentation } from '@/components/appModal/appModal';
import { APP_FORWARD_FILES_EVENT, APP_OPEN_WITH_EVENT } from '@shared/extensions/app-runtime-protocol';
import { EXTENSION_BRIDGE_CHANNEL } from '@shared/extensions/bridge-protocol';
import type { AppHostAction, AppHostActionOrigin } from '@shared/extensions/host-actions';

/**
 * What the window does for an action main has already allowed (`applyAppHostAction`): a page's (`perform`, with the
 * page's origin) and a link's or a banner's click (`openForClick`, no origin). Pins today's behaviour of each action kind,
 * its result and its refusals; the collaborators it calls are stand-ins.
 */

const fn = vi.hoisted(() => ({
  findSessionAnywhere: vi.fn(),
  openFolderInTab: vi.fn(),
  composeChatDraft: vi.fn(),
  openLinkTarget: vi.fn(),
  openWebLink: vi.fn(),
  followLink: vi.fn(),
  toast: vi.fn(),
  sendMessage: vi.fn(),
  reportLayout: vi.fn(),
  propose: vi.fn(),
  openFolderProject: vi.fn(),
  machineCodec: vi.fn(),
  invoke: vi.fn(),
  openApp: vi.fn(),
  peekInstalledApps: vi.fn(),
  fetchInstalledApps: vi.fn(),
  say: vi.fn(),
  reportDirty: vi.fn(),
  clearDirtyOfPage: vi.fn(),
  peekOpen: vi.fn(),
  blockOfSession: vi.fn(),
  documents: vi.fn(),
  layerOf: vi.fn(),
  focusScreenBlock: vi.fn(),
  isEmbedVisible: vi.fn(),
  revealSessionpage: vi.fn(),
  showAppModal: vi.fn(),
  closeAppModal: vi.fn(),
  focusAppModalClose: vi.fn(),
  chatPageOrigin: vi.fn(),
  panelTabsOf: vi.fn(),
  showChatTab: vi.fn(),
  updateFileNames: vi.fn(),
  composeWhenOpen: vi.fn(),
  prepareSessionPane: vi.fn(),
  openFileInSessionEditor: vi.fn(),
}));
const navigation = vi.hoisted(() => ({ currentViewId: 'session' as string }));

vi.mock('@renderer/features/sessions/stores/session-selectors', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@renderer/features/sessions/stores/session-selectors')>()),
  findSessionAnywhere: fn.findSessionAnywhere,
}));
vi.mock('@renderer/features/sessions/file-view/file-view-kinds', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@renderer/features/sessions/file-view/file-view-kinds')>()),
  openFolderInTab: fn.openFolderInTab,
}));
vi.mock('@renderer/lib/open-web-link', () => ({ openWebLink: fn.openWebLink }));
vi.mock('@/lib/composeDraft', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/lib/composeDraft')>()),
  composeChatDraft: fn.composeChatDraft,
}));
vi.mock('@/lib/guguLinks', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/lib/guguLinks')>()),
  openLinkTarget: fn.openLinkTarget,
  followLink: fn.followLink,
}));
vi.mock('@renderer/lib/hooks/use-toast', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@renderer/lib/hooks/use-toast')>()),
  toast: fn.toast,
}));
vi.mock('@renderer/localization/locale-store', () => ({
  translateSessionMessage: (key: string, params?: Record<string, string>) =>
    params ? `${key}:${Object.values(params).join('|')}` : key,
}));
vi.mock('@renderer/lib/ipc', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@renderer/lib/ipc')>()),
  rpc: { sessions: { sendMessage: fn.sendMessage }, extensions: { reportLayout: fn.reportLayout } },
}));
vi.mock('@renderer/lib/machine-routing', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@renderer/lib/machine-routing')>()),
  machineRegistry: { propose: fn.propose },
  machineCodec: fn.machineCodec,
}));
vi.mock('@renderer/features/sessions/open-folder-project', () => ({ openFolderProject: fn.openFolderProject }));
vi.mock('@/platform/desktopIpc', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/platform/desktopIpc')>()),
  desktopIpc: () => ({ invoke: fn.invoke }),
}));
vi.mock('./app-dock', async (importOriginal) => ({
  ...(await importOriginal<typeof import('./app-dock')>()),
  openApp: fn.openApp,
}));
vi.mock('./installed-apps', async (importOriginal) => ({
  ...(await importOriginal<typeof import('./installed-apps')>()),
  peekInstalledApps: fn.peekInstalledApps,
  fetchInstalledApps: fn.fetchInstalledApps,
}));
vi.mock('./app-surface-store', () => ({
  appSurfaceStore: { say: fn.say, reportDirty: fn.reportDirty, clearDirtyOfPage: fn.clearDirtyOfPage },
}));
vi.mock('./peek-store', async (importOriginal) => ({
  ...(await importOriginal<typeof import('./peek-store')>()),
  peekStore: { open: fn.peekOpen },
}));
vi.mock('@renderer/app/screen-layout', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@renderer/app/screen-layout')>()),
  screenLayout: { blockOfSession: fn.blockOfSession },
}));
vi.mock('@renderer/app/aux-windows', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@renderer/app/aux-windows')>()),
  auxWindows: { documents: fn.documents, layerOf: fn.layerOf },
}));
vi.mock('@renderer/app/screen-layout-actions', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@renderer/app/screen-layout-actions')>()),
  focusScreenBlock: fn.focusScreenBlock,
}));
vi.mock('@renderer/lib/stores/app-state', () => ({ appState: { navigation } }));
// Modules app-state's construction loads read the singleton through app-state-ref: route it to the stand-in above.
vi.mock('@renderer/lib/stores/app-state-ref', async () => ({ appState: (await import('@renderer/lib/stores/app-state')).appState, bindAppState: () => {} }));
vi.mock('@renderer/lib/portal-container', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@renderer/lib/portal-container')>()),
  isEmbedVisible: fn.isEmbedVisible,
}));
vi.mock('@/hooks/useSessionpageReveal', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/hooks/useSessionpageReveal')>()),
  revealSessionpage: fn.revealSessionpage,
}));
vi.mock('@/components/appModal/appModal', () => ({
  showAppModal: fn.showAppModal,
  closeAppModal: fn.closeAppModal,
  focusAppModalClose: fn.focusAppModalClose,
}));
vi.mock('@renderer/features/chats/chat-tabs/chat-layouts', () => ({
  chatPageOrigin: fn.chatPageOrigin,
  panelTabsOf: fn.panelTabsOf,
  showChatTab: fn.showChatTab,
  updateFileNames: fn.updateFileNames,
}));
vi.mock('./compose-in-session', () => ({ composeWhenOpen: fn.composeWhenOpen }));
vi.mock('@renderer/features/sessions/session-pane-ready', () => ({ prepareSessionPane: fn.prepareSessionPane }));
vi.mock('@renderer/features/sessions/stores/open-file-in-file-editor', () => ({ openFileInSessionEditor: fn.openFileInSessionEditor }));
// As app-install-consent.test.ts: these do not load outside the window.
vi.mock('@renderer/features/projects/stores/project-selectors', () => ({
  getProjectManagerStore: () => ({ projects: new Map() }),
}));
vi.mock('@renderer/features/sessions/acp/acp-chat-tab-resource', () => ({
  AcpChatTabResource: class {},
}));

const { applyAppHostAction } = await import('./host-action-handlers');
const { OpenSuperseded } = await import('@/lib/guguLinks');

const page = (over: Partial<AppHostActionOrigin> = {}): AppHostActionOrigin => ({
  extensionId: 'notes', sessionId: 'S1', tabId: 'T1', pageId: null, chatId: null, ...over,
});
const run = (action: unknown, origin: AppHostActionOrigin | null = page()) =>
  applyAppHostAction({ origin, action: action as AppHostAction });
const click = (action: unknown) => run(action, null);
const flush = () => new Promise((resolve) => setTimeout(resolve, 0));

type Entry = { kind: string; state?: unknown };
function pane(entries: Record<string, Entry> = {}, history: { pages?: unknown[]; index?: number; opener?: { kind: string }; conversation?: boolean; went?: boolean } = {}) {
  return {
    entries: new Map(Object.entries(entries)),
    navigationOf: vi.fn(() => ({ pages: history.pages ?? [], index: history.index ?? 0 })),
    openerOf: vi.fn(() => history.opener),
    registry: { has: (kind: string) => kind === history.opener?.kind, get: () => ({ conversation: history.conversation }) },
    go: vi.fn(async () => history.went ?? true),
    setPageViewState: vi.fn(),
    open: vi.fn(),
  };
}
type Pane = ReturnType<typeof pane>;
function view(groups: Pane[] = [], windowPanes: Pane[] = []) {
  return {
    paneLayout: { groups: groups.map((each) => ({ pane: each })), windowPanes: new Map(windowPanes.map((each, i) => [`w${i}`, { pane: each }])) },
    showPage: vi.fn(),
    setFocusedRegion: vi.fn(),
  };
}
const sessions = new Map<string, { projectId: string; viewModel: ReturnType<typeof view> }>();
const openSession = (sessionId: string, viewModel = view(), projectId = 'P1') => {
  sessions.set(sessionId, { projectId, viewModel });
  return viewModel;
};

class FakeElement {
  shadowRoot: { activeElement: FakeElement | null } | null = null;
}
function fakeDocument(webviews: unknown[] = []) {
  return { activeElement: null as FakeElement | null, body: new FakeElement(), defaultView: { HTMLElement: FakeElement }, querySelectorAll: () => webviews };
}
const observers: { callback: () => void; observed: unknown[]; disconnected: boolean }[] = [];
class FakeResizeObserver {
  observed: unknown[] = [];
  disconnected = false;
  constructor(readonly callback: () => void) { observers.push(this); }
  observe(element: unknown) { this.observed.push(element); }
  disconnect() { this.disconnected = true; }
}

let win: EventTarget;
let doc: ReturnType<typeof fakeDocument>;
let frames = 0;
const events: { type: string; detail: unknown }[] = [];
beforeEach(() => {
  vi.resetAllMocks();
  sessions.clear();
  observers.length = 0;
  events.length = 0;
  frames = 0;
  navigation.currentViewId = 'session';
  fn.findSessionAnywhere.mockImplementation((sessionId: string) => sessions.get(sessionId));
  fn.documents.mockReturnValue([]);
  fn.layerOf.mockReturnValue('layer');
  fn.sendMessage.mockResolvedValue({ status: 'sent' });
  fn.invoke.mockResolvedValue({ ok: true });
  fn.reportLayout.mockResolvedValue(undefined);
  fn.openLinkTarget.mockResolvedValue('opened');
  fn.chatPageOrigin.mockReturnValue(null);
  fn.panelTabsOf.mockReturnValue([]);
  fn.prepareSessionPane.mockResolvedValue(undefined);
  fn.openFileInSessionEditor.mockResolvedValue(undefined);
  fn.composeWhenOpen.mockResolvedValue(undefined);
  fn.peekInstalledApps.mockReturnValue(null);
  fn.isEmbedVisible.mockReturnValue(true);
  win = new EventTarget();
  for (const type of [APP_OPEN_WITH_EVENT, APP_FORWARD_FILES_EVENT]) {
    win.addEventListener(type, (event) => events.push({ type, detail: (event as CustomEvent).detail }));
  }
  doc = fakeDocument();
  vi.stubGlobal('window', win);
  vi.stubGlobal('document', doc);
  vi.stubGlobal('ResizeObserver', FakeResizeObserver);
  vi.stubGlobal('requestAnimationFrame', (callback: (time: number) => void) => { frames++; queueMicrotask(() => callback(0)); return frames; });
});
afterEach(() => {
  vi.unstubAllGlobals();
});

describe('taskMessage', () => {
  it('sends the text into the task the page is in', async () => {
    openSession('S1', view(), 'P7');
    await expect(run({ kind: 'taskMessage', text: 'hello' })).resolves.toBeUndefined();
    expect(fn.sendMessage).toHaveBeenCalledWith({ projectId: 'P7', sessionId: 'S1', clientMessageId: expect.any(String), text: 'hello' });
  });

  it('a delivery whose outcome is unknown is a failure', async () => {
    openSession('S1');
    fn.sendMessage.mockResolvedValue({ status: 'outcome-unknown' });
    await expect(run({ kind: 'taskMessage', text: 'hello' })).rejects.toThrow('Task message delivery is unknown');
  });

  it('from no task, or a task no longer open, throws at once', () => {
    expect(() => run({ kind: 'taskMessage', text: 'x' }, page({ sessionId: null }))).toThrow('This task is no longer open');
    expect(() => run({ kind: 'taskMessage', text: 'x' }, page({ sessionId: 'gone' }))).toThrow('This task is no longer open');
    expect(fn.sendMessage).not.toHaveBeenCalled();
  });
});

describe('navigateTab', () => {
  it('a delta other than -1 or 1 throws at once, coded invalid', () => {
    let thrown: unknown;
    try { void run({ kind: 'navigateTab', delta: 2 }); } catch (error) { thrown = error; }
    expect(thrown).toMatchObject({ message: 'Navigation delta must be -1 or 1', code: 'invalid' });
  });

  it('goes through the page tab\'s own history, and only to a page that is there', async () => {
    const held = pane({ T1: { kind: 'notes.main' } }, { pages: ['a', 'b'], index: 1, went: true });
    openSession('S1', view([held]));
    await expect(run({ kind: 'navigateTab', delta: -1 })).resolves.toEqual({ navigated: true });
    expect(held.go).toHaveBeenCalledWith('T1', -1);
    await expect(run({ kind: 'navigateTab', delta: 1 })).resolves.toEqual({ navigated: false });
    expect(held.go).toHaveBeenCalledTimes(1);
  });

  it('a tab of another App, or a tab no pane holds, does not move', async () => {
    const other = pane({ T1: { kind: 'other.main' } }, { pages: ['a', 'b'], index: 1 });
    openSession('S1', view([other]));
    await expect(run({ kind: 'navigateTab', delta: -1 })).resolves.toEqual({ navigated: false });
    await expect(run({ kind: 'navigateTab', delta: -1 }, page({ sessionId: 'gone' }))).resolves.toEqual({ navigated: false });
    expect(other.go).not.toHaveBeenCalled();
  });

  it('back to the conversation that opened the tab counts as a page', async () => {
    const opened = pane({ T1: { kind: 'notes.main' } }, { pages: ['a'], index: 0, opener: { kind: 'chat' }, conversation: true });
    openSession('S1', view([opened]));
    await expect(run({ kind: 'navigateTab', delta: -1 })).resolves.toEqual({ navigated: true });
    const notConversation = pane({ T1: { kind: 'notes.main' } }, { pages: ['a'], index: 0, opener: { kind: 'chat' }, conversation: false });
    openSession('S1', view([notConversation]));
    await expect(run({ kind: 'navigateTab', delta: -1 })).resolves.toEqual({ navigated: false });
    expect(notConversation.go).not.toHaveBeenCalled();
  });

  it('a chat panel tab in a window of its own is read by the kind its state names', async () => {
    const windowed = pane({ T1: { kind: 'chat-panel', state: { kind: 'notes.main' } } }, { pages: ['a', 'b'], index: 0, went: false });
    openSession('S1', view([pane()], [windowed]));
    await expect(run({ kind: 'navigateTab', delta: 1 })).resolves.toEqual({ navigated: false });
    expect(windowed.go).toHaveBeenCalledWith('T1', 1);
  });

  it('a group slot\'s page (no session) is found through the chat layouts by its slot', async () => {
    const chatPane = pane({ CT: { kind: 'notes.main' } }, { pages: ['a', 'b'], index: 0 });
    fn.chatPageOrigin.mockReturnValue({ chatId: 'C1', tabId: 'CT', pane: chatPane });
    await expect(run({ kind: 'navigateTab', delta: 1 }, page({ sessionId: null, tabId: 'slot-1' }))).resolves.toEqual({ navigated: true });
    expect(fn.chatPageOrigin).toHaveBeenCalledWith('slot-1');
    expect(chatPane.go).toHaveBeenCalledWith('CT', 1);
    fn.chatPageOrigin.mockReturnValue(null);
    await expect(run({ kind: 'navigateTab', delta: 1 }, page({ sessionId: null, tabId: 'slot-1' }))).resolves.toEqual({ navigated: false });
  });
});

describe('openAppModal', () => {
  const modal = { kind: 'openAppModal', page: { id: 'M1', extensionId: 'notes', appName: 'Notes', title: 'Pick', size: 'medium', entryUrl: 'app://notes/pick.html', partition: 'persist:notes', takesKeyboard: true } };
  const shown = () => fn.showAppModal.mock.calls.at(-1)![0] as AppModalPresentation;

  it('shows the page over the window that asked, opened from what had focus there', () => {
    const outer = new FakeElement();
    const inner = new FakeElement();
    outer.shadowRoot = { activeElement: inner };
    doc.activeElement = outer;
    expect(run(modal)).toBeUndefined();
    expect(shown()).toMatchObject({ id: 'M1', title: 'Pick', appName: 'Notes', size: 'medium', url: 'app://notes/pick.html', partition: 'persist:notes', opener: inner, container: 'layer' });
    expect(fn.layerOf).toHaveBeenCalledWith(doc);
  });

  it('from a page nobody just pressed in, its content is bound and left without the keyboard', async () => {
    run({ ...modal, page: { ...modal.page, takesKeyboard: false } });
    const element = Object.assign(new EventTarget(), { clientWidth: 300, clientHeight: 200, getWebContentsId: () => 42, focus: vi.fn() });
    shown().attach(element as never);
    element.dispatchEvent(new Event('dom-ready'));
    await flush();
    expect(fn.invoke).toHaveBeenCalledWith(EXTENSION_BRIDGE_CHANNEL, { method: 'modalHost', args: { type: 'bind', id: 'M1', webContentsId: 42 } });
    expect(element.focus).not.toHaveBeenCalled();
    expect(shown().takesKeyboard).toBe(false);
  });

  it('with nothing focused it opens from the body', () => {
    run(modal);
    expect(shown().opener).toBe(doc.body);
  });

  it('a page in a window of its own draws it in that window', () => {
    const other = fakeDocument();
    other.activeElement = new FakeElement();
    const broken = { getWebContentsId: () => { throw new Error('not attached'); } };
    const asking = { getWebContentsId: () => 9, ownerDocument: other };
    // A webview not attached yet is skipped; the asking one names the document it is drawn in.
    fn.documents.mockReturnValue([fakeDocument([broken]), fakeDocument([asking])]);
    run(modal, page({ pageId: 9 }));
    expect(shown().opener).toBe(other.activeElement);
    expect(fn.layerOf).toHaveBeenCalledWith(other);
  });

  it('dismiss and focus go to main over the bridge; a refusal fails', async () => {
    run(modal);
    await shown().dismiss('broke');
    expect(fn.invoke).toHaveBeenLastCalledWith(EXTENSION_BRIDGE_CHANNEL, { method: 'modalHost', args: { type: 'dismiss', id: 'M1', error: 'broke' } });
    await shown().dismiss();
    expect(fn.invoke).toHaveBeenLastCalledWith(EXTENSION_BRIDGE_CHANNEL, { method: 'modalHost', args: { type: 'dismiss', id: 'M1' } });
    await shown().focus('last');
    expect(fn.invoke).toHaveBeenLastCalledWith(EXTENSION_BRIDGE_CHANNEL, { method: 'modalHost', args: { type: 'focus', id: 'M1', edge: 'last' } });
    fn.invoke.mockResolvedValue({ ok: false, message: 'refused' });
    await expect(shown().dismiss()).rejects.toThrow('refused');
  });

  it('attach binds the content once ready, reports its size, focuses it; a failure dismisses; detach undoes it', async () => {
    run(modal);
    const element = Object.assign(new EventTarget(), { clientWidth: 300, clientHeight: 200, getWebContentsId: () => 42, focus: vi.fn(), closest: () => ({ contains: () => true }) });
    const detach = shown().attach(element as never);
    expect(observers[0].observed).toEqual([element]);
    // Before it is bound a resize reports nothing.
    observers[0].callback();
    expect(fn.reportLayout).not.toHaveBeenCalled();

    element.dispatchEvent(new Event('dom-ready'));
    await flush();
    expect(fn.invoke).toHaveBeenCalledWith(EXTENSION_BRIDGE_CHANNEL, { method: 'modalHost', args: { type: 'bind', id: 'M1', webContentsId: 42 } });
    expect(fn.reportLayout).toHaveBeenCalledWith({ webContentsId: 42, visible: true, width: 300, height: 200 });
    expect(fn.invoke).toHaveBeenLastCalledWith(EXTENSION_BRIDGE_CHANNEL, { method: 'modalHost', args: { type: 'focus', id: 'M1', edge: 'first' } });
    expect(element.focus).toHaveBeenCalledTimes(1);
    observers[0].callback();
    expect(fn.reportLayout).toHaveBeenCalledTimes(2);

    element.dispatchEvent(Object.assign(new Event('did-fail-load'), { errorCode: -3 }));
    await flush();
    expect(fn.invoke).toHaveBeenCalledTimes(2);
    element.dispatchEvent(Object.assign(new Event('did-fail-load'), { errorCode: -105, errorDescription: 'NAME_NOT_RESOLVED' }));
    await flush();
    expect(fn.invoke).toHaveBeenLastCalledWith(EXTENSION_BRIDGE_CHANNEL, { method: 'modalHost', args: { type: 'dismiss', id: 'M1', error: 'NAME_NOT_RESOLVED' } });
    element.dispatchEvent(new Event('render-process-gone'));
    await flush();
    expect(fn.invoke).toHaveBeenLastCalledWith(EXTENSION_BRIDGE_CHANNEL, { method: 'modalHost', args: { type: 'dismiss', id: 'M1', error: 'The App modal content process exited' } });

    const calls = fn.invoke.mock.calls.length;
    detach();
    expect(observers[0].disconnected).toBe(true);
    element.dispatchEvent(new Event('render-process-gone'));
    element.dispatchEvent(new Event('dom-ready'));
    await flush();
    expect(fn.invoke).toHaveBeenCalledTimes(calls);
  });

  it('the person having left the dialog while it loaded, its content does not take the keyboard', async () => {
    run(modal);
    const element = Object.assign(new EventTarget(), { clientWidth: 300, clientHeight: 200, getWebContentsId: () => 42, focus: vi.fn(), closest: () => ({ contains: () => false }) });
    shown().attach(element as never);
    element.dispatchEvent(new Event('dom-ready'));
    await flush();
    expect(element.focus).not.toHaveBeenCalled();
    expect(fn.invoke).not.toHaveBeenCalledWith(EXTENSION_BRIDGE_CHANNEL, { method: 'modalHost', args: { type: 'focus', id: 'M1', edge: 'first' } });
  });

  it('a bind main refuses dismisses the modal with its words', async () => {
    run(modal);
    const element = Object.assign(new EventTarget(), { clientWidth: 1, clientHeight: 1, getWebContentsId: () => 5, focus: vi.fn() });
    shown().attach(element as never);
    fn.invoke.mockResolvedValueOnce({ ok: false, message: 'no such modal' });
    element.dispatchEvent(new Event('dom-ready'));
    await flush();
    expect(fn.invoke).toHaveBeenLastCalledWith(EXTENSION_BRIDGE_CHANNEL, { method: 'modalHost', args: { type: 'dismiss', id: 'M1', error: 'no such modal' } });
    expect(fn.reportLayout).not.toHaveBeenCalled();
  });
});

describe('what a page says about itself', () => {
  it('closes or focuses the modal\'s close by id', () => {
    expect(run({ kind: 'closeAppModal', id: 'M1' })).toBeUndefined();
    expect(fn.closeAppModal).toHaveBeenCalledWith('M1');
    expect(run({ kind: 'focusAppModalClose', id: 'M2' })).toBeUndefined();
    expect(fn.focusAppModalClose).toHaveBeenCalledWith('M2');
  });

  it('title, badge and error are kept by its tab; dirty by the tab it names', () => {
    expect(run({ kind: 'setTabTitle', title: 'Draft' })).toBeUndefined();
    expect(fn.say).toHaveBeenLastCalledWith('S1', 'T1', { title: 'Draft' });
    run({ kind: 'setTabBadge', badge: 3 }, page({ sessionId: null, tabId: 'slot' }));
    expect(fn.say).toHaveBeenLastCalledWith(null, 'slot', { badge: 3 });
    run({ kind: 'reportError', message: 'oops' });
    expect(fn.say).toHaveBeenLastCalledWith('S1', 'T1', { error: 'oops' });
    run({ kind: 'setTabDirty', tabId: 'T9', dirty: true, webContentsId: 12 });
    expect(fn.reportDirty).toHaveBeenCalledWith('S1', 'T9', true, 12);
  });

  it('a new document forgets what the old one said', () => {
    expect(run({ kind: 'newDocument' })).toBeUndefined();
    expect(fn.say).toHaveBeenCalledWith('S1', 'T1', { title: null, badge: null, error: null });
    expect(fn.clearDirtyOfPage).toHaveBeenCalledWith('S1');
  });

  it('toast is the host\'s own, the text alone', () => {
    expect(run({ kind: 'toast', text: 'Saved' })).toBeUndefined();
    expect(fn.toast).toHaveBeenCalledWith({ title: 'Saved' });
  });
});

describe('openBrowserTab', () => {
  it('a session\'s page opens it as a new tab beside it, and the main region takes focus', () => {
    const shown = openSession('S1');
    expect(run({ kind: 'openBrowserTab', url: 'https://example.com' })).toBeUndefined();
    expect(shown.showPage).toHaveBeenCalledWith('https://example.com', { reload: false, from: 'T1', intent: 'newTab' });
    expect(shown.setFocusedRegion).toHaveBeenCalledWith('main');
  });

  it('a session no longer open throws at once', () => {
    expect(() => run({ kind: 'openBrowserTab', url: 'https://example.com' })).toThrow('This session is no longer open');
  });

  it('opens a widget link in the pane holding the clicked copy of the message', async () => {
    const { widgetPanes } = await import('@/components/chat/sentMessageSurface');
    const frame = {} as Element;
    const owner = pane();
    widgetPanes.set(frame, owner as unknown as import('@renderer/features/tabs/pane-store').PaneStore);
    fn.documents.mockReturnValue([fakeDocument([{ getWebContentsId: () => 42, closest: () => frame }])]);
    await run({ kind: 'openBrowserTab', url: 'https://example.com' }, page({ sessionId: null, tabId: 'widget:W', pageId: 42, chatId: 'C1' }));
    expect(fn.openWebLink).toHaveBeenCalledWith('https://example.com', 'app', owner);
    expect(fn.chatPageOrigin).not.toHaveBeenCalled();
  });

  it('a chat page opens it in its chat\'s pane; a chat page no longer open fails', async () => {
    const chatPane = pane();
    fn.chatPageOrigin.mockReturnValue({ chatId: 'C1', tabId: 'CT', pane: chatPane });
    await run({ kind: 'openBrowserTab', url: 'https://example.com' }, page({ sessionId: null, tabId: 'slot' }));
    expect(fn.chatPageOrigin).toHaveBeenCalledWith('slot');
    expect(chatPane.open).toHaveBeenCalledWith('browser', { initialUrl: 'https://example.com' }, { from: 'CT', intent: 'newTab' });
    fn.chatPageOrigin.mockReturnValue(null);
    await expect(run({ kind: 'openBrowserTab', url: 'https://example.com' }, page({ sessionId: null }))).rejects.toThrow('This chat page is no longer open');
  });
});

describe('compose', () => {
  it('a chat\'s draft goes to the chat shell at once', () => {
    const detail = { chatId: 'C1', text: 'draft' };
    expect(run({ kind: 'compose', detail })).toBeUndefined();
    expect(fn.composeChatDraft).toHaveBeenCalledWith(detail);
  });

  it('a session\'s text waits for that session\'s conversation', async () => {
    const target = openSession('S2');
    fn.composeWhenOpen.mockResolvedValue('composed');
    await expect(run({ kind: 'compose', sessionId: 'S2', text: 'do it' })).resolves.toBe('composed');
    const [find, text] = fn.composeWhenOpen.mock.calls[0] as [() => unknown, string];
    expect(text).toBe('do it');
    expect(find()).toBe(target);
  });
});

describe('showMessage, forwardFiles', () => {
  it('showMessage opens the message in its chat', async () => {
    await expect(run({ kind: 'showMessage', detail: { chatId: 'C1', messageId: 'm1' } })).resolves.toBe('opened');
    expect(fn.openLinkTarget).toHaveBeenCalledWith({ kind: 'chat', chatId: 'C1', messageId: 'm1' });
  });

  it('forwardFiles hands the files to the window', () => {
    const detail = { chatId: 'C1', files: [] };
    expect(run({ kind: 'forwardFiles', detail })).toBeUndefined();
    expect(events).toEqual([{ type: APP_FORWARD_FILES_EVENT, detail }]);
  });
});

describe('openWith', () => {
  const detail = { chatId: 'C2', itemId: 'I1', name: 'a.md', typedName: 'a.md', file: { contentType: 'text/markdown' }, choice: { kind: 'none' } };

  it('in the background only the file names of open tabs are refreshed', async () => {
    const apps = { manifests: ['m'] };
    fn.fetchInstalledApps.mockResolvedValue(apps);
    await run({ kind: 'openWith', detail: { ...detail, background: true } });
    expect(fn.updateFileNames).toHaveBeenCalledWith([{ id: 'I1', filename: 'a.md', content_type: 'text/markdown' }], ['m']);
    expect(events).toEqual([]);
  });

  it('a chat panel\'s page: its state kept for the way back, the file shown where it asked', async () => {
    const chatPane = pane();
    fn.chatPageOrigin.mockReturnValue({ chatId: 'C1', tabId: 'CT', pane: chatPane });
    await run({ kind: 'openWith', detail: { ...detail, viewState: { scroll: 4 } } }, page({ tabId: 'slot', chatId: 'C9' }));
    expect(fn.chatPageOrigin).toHaveBeenCalledWith('slot');
    expect(chatPane.setPageViewState).toHaveBeenCalledWith('CT', { scroll: 4 });
    expect(events).toEqual([{ type: APP_OPEN_WITH_EVENT, detail: { ...detail, viewState: { scroll: 4 }, askedIn: 'C1', from: 'CT' } }]);
  });

  it('a page in a chat that is no panel tab asks in its chat; a page in no chat asks nowhere', async () => {
    await run({ kind: 'openWith', detail }, page({ chatId: 'C9' }));
    expect(events.at(-1)!.detail).toStrictEqual({ ...detail, askedIn: 'C9', from: undefined });
    await run({ kind: 'openWith', detail });
    expect(events.at(-1)!.detail).toStrictEqual({ ...detail, from: undefined });
  });
});

describe('openSessionFile', () => {
  const file = { kind: 'openSessionFile', sessionId: 'S2', projectId: 'P2', deviceId: null, path: 'src/a.ts', ask: false };

  it('a session with no known project fails', async () => {
    await expect(run({ ...file, projectId: null })).rejects.toThrow('This session has no known project');
    expect(fn.prepareSessionPane).not.toHaveBeenCalled();
  });

  it('prepares that session\'s pane, then opens the file there as a click there does', async () => {
    openSession('S2');
    await expect(run({ ...file, intent: 'newTab' })).resolves.toBeUndefined();
    expect(fn.prepareSessionPane).toHaveBeenCalledWith('P2', 'S2');
    expect(fn.openFileInSessionEditor).toHaveBeenCalledWith('P2', 'S2', 'src/a.ts', { ask: false, intent: 'newTab', byHost: true });
    expect(fn.prepareSessionPane.mock.invocationCallOrder[0]).toBeLessThan(fn.openFileInSessionEditor.mock.invocationCallOrder[0]);
  });

  it('a session on another machine: its project as this window names it', async () => {
    openSession('S2');
    const inbound = vi.fn(() => 'P2@D1');
    fn.machineCodec.mockReturnValue({ inbound });
    await run({ ...file, deviceId: 'D1' });
    expect(fn.machineCodec).toHaveBeenCalledWith('D1');
    expect(inbound).toHaveBeenCalledWith('P2');
    expect(fn.prepareSessionPane).toHaveBeenCalledWith('P2@D1', 'S2');
    expect(fn.openFileInSessionEditor).toHaveBeenCalledWith('P2@D1', 'S2', 'src/a.ts', expect.anything());
  });

  it('a pane that did not come up fails before opening', async () => {
    await expect(run(file)).rejects.toThrow('This session has no prepared pane');
    expect(fn.openFileInSessionEditor).not.toHaveBeenCalled();
  });

  it('from the same session: the page\'s state kept, opened from its tab, with its images and picture box', async () => {
    const own = pane({ T1: { kind: 'notes.main' } });
    openSession('S2', view([own]));
    const origin = { x: 1, y: 2, width: 3, height: 4 };
    await run({ ...file, viewState: { line: 9 }, among: ['b.png'], origin }, page({ sessionId: 'S2' }));
    expect(own.setPageViewState).toHaveBeenCalledWith('T1', { line: 9 });
    expect(fn.openFileInSessionEditor).toHaveBeenCalledWith('P2', 'S2', 'src/a.ts', { ask: false, intent: undefined, byHost: true, from: 'T1', among: ['b.png'], origin });
  });

  it('the picture box is moved onto the window when the page is drawn here, dropped when it is not', async () => {
    openSession('S2');
    const origin = { x: 5, y: 6, width: 50, height: 60 };
    const webview = { getWebContentsId: () => 3, ownerDocument: doc, getBoundingClientRect: () => ({ left: 10, top: 20, width: 500, height: 400 }) };
    fn.documents.mockReturnValue([fakeDocument([webview])]);
    await run({ ...file, origin }, page({ pageId: 3 }));
    expect(fn.openFileInSessionEditor).toHaveBeenLastCalledWith('P2', 'S2', 'src/a.ts', { ask: false, intent: undefined, byHost: true, origin: { x: 15, y: 26, width: 50, height: 60 } });
    webview.ownerDocument = fakeDocument();
    await run({ ...file, origin }, page({ pageId: 3 }));
    expect(fn.openFileInSessionEditor).toHaveBeenLastCalledWith('P2', 'S2', 'src/a.ts', { ask: false, intent: undefined, byHost: true });
  });
});

describe('openSessionFolder', () => {
  it('opens the folder in the session\'s pane, from the page\'s tab', () => {
    const shown = openSession('S1');
    expect(run({ kind: 'openSessionFolder', folder: 'src' })).toBeUndefined();
    expect(fn.openFolderInTab).toHaveBeenCalledWith(shown.paneLayout, 'T1', 'src');
  });

  it('no session, or one not open, throws at once', () => {
    expect(() => run({ kind: 'openSessionFolder', folder: 'src' }, page({ sessionId: null }))).toThrow('This session has no prepared pane');
    expect(() => run({ kind: 'openSessionFolder', folder: 'src' })).toThrow('This session has no prepared pane');
  });
});

describe('peek', () => {
  const sessionTarget = { kind: 'session', sessionId: 'S5', projectId: 'P5' };

  it('a session already in a block on screen: that block is looked at instead', () => {
    fn.blockOfSession.mockReturnValue('block-2');
    fn.focusScreenBlock.mockReturnValue('focused');
    expect(run({ kind: 'peek', target: sessionTarget })).toBe('focused');
    expect(fn.blockOfSession).toHaveBeenCalledWith('S5');
    expect(fn.focusScreenBlock).toHaveBeenCalledWith('block-2');
    expect(fn.peekOpen).not.toHaveBeenCalled();
  });

  it('otherwise it opens beside the page, in the page\'s slot', () => {
    fn.blockOfSession.mockReturnValue(undefined);
    expect(run({ kind: 'peek', target: sessionTarget })).toBeUndefined();
    fn.blockOfSession.mockReturnValue('block-2');
    fn.isEmbedVisible.mockReturnValue(false);
    run({ kind: 'peek', target: sessionTarget });
    fn.isEmbedVisible.mockReturnValue(true);
    navigation.currentViewId = 'chats';
    run({ kind: 'peek', target: sessionTarget });
    expect(fn.focusScreenBlock).not.toHaveBeenCalled();
    expect(fn.peekOpen).toHaveBeenCalledTimes(3);
    expect(fn.peekOpen).toHaveBeenCalledWith('S1', 'T1', sessionTarget);
  });

  it('a group folder on another machine is opened there by its path, its ids proposed to that machine before it shows', async () => {
    fn.openFolderProject.mockResolvedValue({ projectId: 'P1', folder: { workspaceId: 'W1' } });
    const place = { workspace: 'folder:D1//home/b/repo' };
    const mounted = { kind: 'mounted', place, deviceId: 'D1', folder: '/home/b/repo', path: 'docs/x.md', absolutePath: '/home/b/repo/docs/x.md', name: 'x.md', ask: false };
    await run({ kind: 'peek', target: mounted });
    expect(fn.openFolderProject).toHaveBeenCalledWith('D1', '/home/b/repo');
    expect(fn.propose).toHaveBeenCalledWith('D1', ['P1', 'W1']);
    expect(fn.peekOpen).toHaveBeenCalledWith('S1', 'T1', {
      kind: 'folder', place, deviceId: 'D1', projectId: 'P1', workspaceId: 'W1', path: 'docs/x.md', absolutePath: '/home/b/repo/docs/x.md', name: 'x.md', ask: false,
    });
    expect(fn.propose.mock.invocationCallOrder[0]).toBeLessThan(fn.peekOpen.mock.invocationCallOrder[0]);
    // A folder already named by its ids is shown as it is: nothing to open, nothing to propose.
    const folder = { kind: 'folder', place, deviceId: 'D1', projectId: 'P1', workspaceId: 'W1', path: '/', absolutePath: '/x', name: 'x', ask: false };
    run({ kind: 'peek', target: folder });
    expect(fn.propose).toHaveBeenCalledTimes(1);
    expect(fn.peekOpen).toHaveBeenLastCalledWith('S1', 'T1', folder);
  });
});

describe('a page\'s openChatFile, openApp and openLinkTarget', () => {
  it('openChatFile from a chat panel\'s page: shown where it asked, the page\'s state kept', async () => {
    const chatPane = pane();
    fn.chatPageOrigin.mockReturnValue({ chatId: 'C1', tabId: 'CT', pane: chatPane });
    const action = { kind: 'openChatFile', chatId: 'C2', itemId: 'I1', fileName: 'a.md', at: { line: '3' }, among: ['I2'], intent: 'newTab', viewState: { s: 1 } };
    await expect(run(action, page({ tabId: 'slot' }))).resolves.toBe('opened');
    expect(chatPane.setPageViewState).toHaveBeenCalledWith('CT', { s: 1 });
    expect(fn.openLinkTarget).toHaveBeenCalledWith({ kind: 'file', itemId: 'I1', at: { line: '3' } }, { chatId: 'C2', fileName: 'a.md', among: ['I2'], from: { chatId: 'C1', tabId: 'CT' }, intent: 'newTab' });
  });

  it('openChatFile from a page in a chat: from that chat; its picture box on the window', async () => {
    const origin = { x: 1, y: 1, width: 2, height: 2 };
    await run({ kind: 'openChatFile', itemId: 'I1', origin }, page({ chatId: 'C9' }));
    expect(fn.openLinkTarget).toHaveBeenLastCalledWith({ kind: 'file', itemId: 'I1' }, { origin, from: { chatId: 'C9' } });
    // A page not drawn in this window: no box.
    await run({ kind: 'openChatFile', itemId: 'I1', origin }, page({ pageId: 4 }));
    expect(fn.openLinkTarget).toHaveBeenLastCalledWith({ kind: 'file', itemId: 'I1' }, {});
  });

  it('a superseded opening is no failure; a failure is told as the host said it', async () => {
    fn.openLinkTarget.mockRejectedValueOnce(new OpenSuperseded());
    await expect(run({ kind: 'openChatFile', itemId: 'I1' })).resolves.toBeUndefined();
    const cause = new Error('host words');
    fn.openLinkTarget.mockRejectedValueOnce(Object.assign(new Error('wrapped'), { cause }));
    await expect(run({ kind: 'openChatFile', itemId: 'I1' })).rejects.toBe(cause);
    const plain = new Error('plain');
    fn.openLinkTarget.mockRejectedValueOnce(plain);
    await expect(run({ kind: 'openChatFile', itemId: 'I1' })).rejects.toBe(plain);
  });

  it('onlyIfOpen: the open tab beside the asking slot is shown, answered two frames later', async () => {
    const slot = 'group-app-slot:C1#PT';
    fn.panelTabsOf.mockReturnValue([
      { tabId: 'PT', shown: true, inWindow: false, item: { itemId: 'I0', kind: 'doc' } },
      { tabId: 'PT', shown: false, inWindow: false, item: { itemId: 'I1', kind: 'doc' } },
    ]);
    const banner = { kind: 'openChatFile', chatId: 'C1', itemId: 'I1', onlyIfOpen: 'doc' };
    await expect(run(banner, page({ tabId: slot }))).resolves.toEqual({ chat: 'C1' });
    expect(fn.panelTabsOf).toHaveBeenCalledWith('C1');
    expect(fn.showChatTab).toHaveBeenCalledWith('C1', 'PT');
    expect(frames).toBe(2);
  });

  it('onlyIfOpen shows the local tab immediately and replies after the second frame', async () => {
    const slot = 'group-app-slot:C1#PT';
    fn.panelTabsOf.mockReturnValue([
      { tabId: 'PT', shown: true, inWindow: false, item: { itemId: 'I1', kind: 'image' } },
      { tabId: 'PT', shown: false, inWindow: true, item: { itemId: 'I1', kind: 'doc' } },
      { tabId: 'PT', shown: false, inWindow: false, item: { itemId: 'I1', kind: 'doc' } },
    ]);
    const callbacks: FrameRequestCallback[] = [];
    vi.stubGlobal('requestAnimationFrame', (callback: FrameRequestCallback) => callbacks.push(callback));

    const result = run({ kind: 'openChatFile', chatId: 'C1', itemId: 'I1', onlyIfOpen: 'doc', intent: 'navigate' }, page({ tabId: slot }));
    const completed = vi.fn();
    void Promise.resolve(result).then(completed, completed);
    await vi.waitFor(() => expect(callbacks).toHaveLength(1));
    expect(fn.showChatTab).toHaveBeenCalledExactlyOnceWith('C1', 'PT');
    expect(fn.openLinkTarget).not.toHaveBeenCalled();
    expect(completed).not.toHaveBeenCalled();

    const first = callbacks.shift()!;
    first(0);
    await Promise.resolve();
    expect(callbacks).toHaveLength(1);
    expect(completed).not.toHaveBeenCalled();
    const second = callbacks.shift()!;
    second(16);
    await expect(result).resolves.toEqual({ chat: 'C1' });
  });

  it('onlyIfOpen: nothing when the slot is not shown, the intent is not navigate, or no tab holds the file', async () => {
    const slot = 'group-app-slot:C1#PT';
    const banner = { kind: 'openChatFile', chatId: 'C1', itemId: 'I1', onlyIfOpen: 'doc' };
    fn.panelTabsOf.mockReturnValue([{ tabId: 'PT', shown: false, inWindow: false, item: { itemId: 'I1', kind: 'doc' } }]);
    await expect(run(banner, page({ tabId: slot }))).resolves.toBeUndefined();
    fn.panelTabsOf.mockReturnValue([{ tabId: 'PT', shown: true, inWindow: false, item: { itemId: 'I1', kind: 'doc' } }]);
    await expect(run({ ...banner, intent: 'newTab' }, page({ tabId: slot }))).resolves.toBeUndefined();
    await expect(run({ ...banner, itemId: 'I2' }, page({ tabId: slot }))).resolves.toBeUndefined();
    // Asked from another slot of the chat.
    await expect(run({ ...banner, intent: 'navigate' }, page({ tabId: 'group-app-slot:C1#other' }))).resolves.toBeUndefined();
    fn.panelTabsOf.mockReturnValue([{ tabId: 'PT', shown: true, inWindow: true, item: { itemId: 'I1', kind: 'doc' } }]);
    await expect(run(banner, page({ tabId: slot }))).resolves.toBeUndefined();
    expect(fn.showChatTab).not.toHaveBeenCalled();
  });

  it('openApp and openLinkTarget from a page: as a click, the link shown where the page is', async () => {
    fn.openApp.mockReturnValue('app-opened');
    expect(run({ kind: 'openApp', extensionId: 'calc', tab: 'main' })).toBe('app-opened');
    expect(fn.openApp).toHaveBeenCalledWith('calc', 'main');
    expect(fn.revealSessionpage).toHaveBeenCalledTimes(1);
    fn.chatPageOrigin.mockReturnValue({ chatId: 'C1', tabId: 'CT', pane: pane() });
    const target = { kind: 'chat', chatId: 'C3' };
    await run({ kind: 'openLinkTarget', target, source: { message: { id: 'm' } } }, page({ tabId: 'slot' }));
    expect(fn.openLinkTarget).toHaveBeenLastCalledWith(target, { message: { id: 'm' }, from: { chatId: 'C1', tabId: 'CT' } });
  });

  it('keeps the link source when a task page has no enclosing chat', async () => {
    const target = { kind: 'chat', chatId: 'C3' };
    const source = { message: { id: 'm' } };
    await expect(run({ kind: 'openLinkTarget', target, source })).resolves.toBe('opened');
    expect(fn.chatPageOrigin).toHaveBeenCalledExactlyOnceWith('T1');
    expect(fn.openLinkTarget).toHaveBeenCalledExactlyOnceWith(target, source);
  });
});

describe('a click no page made (openForClick)', () => {
  const apps = { mainTabOf: (id: string) => ({ kind: `${id}.home` }), manifestFor: (id: string) => (id === 'calc' ? { name: 'Calculator' } : undefined) };

  it('openApp naming a chat opens the App in that chat\'s panel, on its main tab unless it names one', async () => {
    fn.peekInstalledApps.mockReturnValue(apps);
    await expect(click({ kind: 'openApp', extensionId: 'calc', chatId: 'C1' })).resolves.toBe('opened');
    expect(fn.openLinkTarget).toHaveBeenLastCalledWith({ kind: 'app', extensionId: 'calc', tab: 'home', path: '', query: {}, place: { chat: 'C1' } });
    await click({ kind: 'openApp', extensionId: 'calc', chatId: 'C1', tab: 'side' });
    expect(fn.openLinkTarget).toHaveBeenLastCalledWith({ kind: 'app', extensionId: 'calc', tab: 'side', path: '', query: {}, place: { chat: 'C1' } });
    fn.peekInstalledApps.mockReturnValue({ mainTabOf: () => undefined });
    await click({ kind: 'openApp', extensionId: 'calc', chatId: 'C1' });
    expect(fn.openLinkTarget).toHaveBeenLastCalledWith({ kind: 'app', extensionId: 'calc', tab: '', path: '', query: {}, place: { chat: 'C1' } });
  });

  it('openApp naming a chat, the Apps not read yet: read first', async () => {
    fn.fetchInstalledApps.mockResolvedValue(apps);
    await expect(click({ kind: 'openApp', extensionId: 'calc', chatId: 'C1' })).resolves.toBe('opened');
    expect(fn.fetchInstalledApps).toHaveBeenCalledTimes(1);
    expect(fn.openLinkTarget).toHaveBeenCalledWith({ kind: 'app', extensionId: 'calc', tab: 'home', path: '', query: {}, place: { chat: 'C1' } });
  });

  it('a tab named by a page wins over the installed default when its App opens in a chat', async () => {
    const mainTabOf = vi.fn(apps.mainTabOf);
    fn.peekInstalledApps.mockReturnValue({ mainTabOf });

    await expect(run({ kind: 'openApp', extensionId: 'calc', chatId: 'C1', tab: '' })).resolves.toBe('opened');
    expect(fn.openLinkTarget).toHaveBeenCalledExactlyOnceWith({ kind: 'app', extensionId: 'calc', tab: '', path: '', query: {}, place: { chat: 'C1' } });
    expect(mainTabOf).not.toHaveBeenCalled();
    expect(fn.revealSessionpage).not.toHaveBeenCalled();
  });

  it('openApp naming no chat opens its own page and brings the session page up', () => {
    fn.openApp.mockReturnValue('own');
    expect(click({ kind: 'openApp', extensionId: 'calc' })).toBe('own');
    expect(fn.openApp).toHaveBeenCalledWith('calc', undefined);
    expect(fn.revealSessionpage).toHaveBeenCalledTimes(1);
  });

  it('openLinkTarget opens its own place, as given', async () => {
    const target = { kind: 'chat', chatId: 'C3' };
    await expect(click({ kind: 'openLinkTarget', target })).resolves.toBe('opened');
    expect(fn.openLinkTarget).toHaveBeenCalledWith(target, undefined);
    expect(fn.chatPageOrigin).not.toHaveBeenCalled();
  });

  it('openChatFile opens it as a link to it does; onlyIfOpen with no page asking shows nothing', async () => {
    await click({ kind: 'openChatFile', chatId: 'C2', itemId: 'I1' });
    expect(fn.openLinkTarget).toHaveBeenCalledWith({ kind: 'file', itemId: 'I1' }, { chatId: 'C2' });
    fn.panelTabsOf.mockReturnValue([{ tabId: 'PT', shown: true, inWindow: false, item: { itemId: 'I1', kind: 'doc' } }]);
    await expect(click({ kind: 'openChatFile', chatId: 'C1', itemId: 'I1', onlyIfOpen: 'doc' })).resolves.toBeUndefined();
    expect(fn.showChatTab).not.toHaveBeenCalled();
  });

  it('notGivenAt warns with the App\'s page one click away', () => {
    fn.peekInstalledApps.mockReturnValue(apps);
    expect(click({ kind: 'notGivenAt', extensionId: 'calc', chat: { id: 'C1', name: 'Team' } })).toBeUndefined();
    const shown = fn.toast.mock.calls[0][0] as { title: string; tier: string; duration: number; action: { label: string; onClick: () => void } };
    expect(shown).toMatchObject({ title: 'apps.notGivenAt:Calculator|Team', tier: 'warning', duration: 15_000, action: { label: 'apps.notGivenAtAction' } });
    shown.action.onClick();
    expect(fn.followLink).toHaveBeenCalledWith({ kind: 'app-detail', extensionId: 'calc' });
    fn.peekInstalledApps.mockReturnValue(null);
    click({ kind: 'notGivenAt', extensionId: 'gone', chat: { id: 'C1', name: 'Team' } });
    expect(fn.toast).toHaveBeenLastCalledWith(expect.objectContaining({ title: 'apps.notGivenAt:gone|Team' }));
  });

  it('a page\'s own action from a click throws at once', () => {
    expect(() => click({ kind: 'toast', text: 'x' })).toThrow('toast is a page\'s: no page asked for it');
    expect(() => click({ kind: 'setTabTitle', title: 'x' })).toThrow('setTabTitle is a page\'s: no page asked for it');
    expect(fn.toast).not.toHaveBeenCalled();
  });
});
