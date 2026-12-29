import type { BrowserWindowConstructorOptions, WebContents } from 'electron';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { events } from '@main/lib/events';
import { browserAppShortcutChannel, tabNavigationShortcutChannel } from '@shared/events/appEvents';
import { browserFocusedChannel, browserLinkCopiedChannel, browserOpenInNewTabChannel } from '@shared/events/browserEvents';
import { BrowserWebContentsRegistry, isSamePreviewNavigation } from './browser-webcontents-registry';
import { observeLiveWindowSources } from '../app-pages/live-window-source-changes';
import { accountBrowserPrefix } from '@shared/browser';
import type { ContentMenuEntry } from '@shared/content-context-menu';
import { setSessionHostCopy } from '@main/core/host-copy';
import { hostCatalog } from '../../../../../shared/host-localization';

const sessionsByPartition = new Map<string, object>();

const showMenu = vi.hoisted(() => vi.fn());
const showEditableMenu = vi.hoisted(() => vi.fn(async () => {}));
vi.mock('../context-menu/content-context-menu', () => ({ showContentContextMenu: showMenu }));
vi.mock('../context-menu/editable-context-menu', () => ({ showEditableContextMenu: showEditableMenu }));
const openExternal = vi.hoisted(() => vi.fn(async () => {}));
const writeText = vi.hoisted(() => vi.fn(async (_text: string) => {}));
/** The windows Gugu made for popups, newest last. */
const popups = vi.hoisted(() => [] as Array<{ options: Record<string, unknown>; title: string; webContents: unknown; emit(event: string, ...args: unknown[]): void }>);
vi.mock('electron', () => ({
  BrowserWindow: class {
    title: string;
    webContents: unknown;
    private listeners = new Map<string, (...args: unknown[]) => void>();
    constructor(public options: Record<string, unknown>) {
      this.title = String(options.title);
      this.webContents = options.webContents;
      popups.push(this as never);
    }
    setTitle(title: string) { this.title = title; }
    on(event: string, listener: (...args: unknown[]) => void) { this.listeners.set(event, listener); }
    emit(event: string, ...args: unknown[]) { this.listeners.get(event)?.(...args); }
  },
  shell: { openExternal },
  clipboard: { writeText },
  session: {
    fromPartition: (partition: string) => {
      let value = sessionsByPartition.get(partition);
      if (!value) {
        value = { partition, getUserAgent: () => 'base-ua', clearData: vi.fn() };
        sessionsByPartition.set(partition, value);
      }
      return value;
    },
  },
}));

vi.mock('@main/lib/events', () => ({
  events: {
    emit: vi.fn(),
  },
}));

const remote = vi.hoisted(() => ({ input: false }));
vi.mock('./page-remote-hand', () => ({ remoteInputNow: () => remote.input, askRemotePerson: () => null }));

const PROFILE_PARTITION = 'persist:b-p';

type FakeWebContents = WebContents & {
  windowOpenHandler: Parameters<WebContents['setWindowOpenHandler']>[0] | null;
  destroy(): void;
  emitEvent(event: string, ...args: unknown[]): void;
};

let nextWebContentsId = 1;

const PAGE_WINDOW = { id: 'host-window', isDestroyed: () => false, webContents: { focus: vi.fn() } };
/** #7274 页签的网页由主进程建好后交给登记表(browser-page-views.ts);网页左上角在窗口内容区 (40, 90)。 */
function adopt(registry: BrowserWebContentsRegistry, browserId: string, webContents: WebContents, drawnInApp = () => false): void {
  registry.adoptPageWebContents(browserId, webContents, {
    window: () => PAGE_WINDOW as never,
    origin: () => ({ x: 40, y: 90 }),
    drawnInApp,
  });
}

function fakeWebContents(partition: string = PROFILE_PARTITION): FakeWebContents {
  const listeners = new Map<string, Array<(...args: unknown[]) => void>>();
  const fake = {
    id: nextWebContentsId++,
    session: sessionFor(partition),
    windowOpenHandler: null as FakeWebContents['windowOpenHandler'],
    close: vi.fn(),
    isDestroyed: () => false,
    getURL: () => 'https://example.com',
    getUserAgent: () => 'base-ua',
    setUserAgent: vi.fn(),
    openDevTools: vi.fn(),
    setWindowOpenHandler(handler: FakeWebContents['windowOpenHandler']) {
      fake.windowOpenHandler = handler;
    },
    on(event: string, listener: (...args: unknown[]) => void) {
      listeners.set(event, [...(listeners.get(event) ?? []), listener]);
      return fake;
    },
    once(event: string, listener: (...args: unknown[]) => void) {
      listeners.set(event, [...(listeners.get(event) ?? []), listener]);
      return fake;
    },
    destroy() {
      for (const listener of listeners.get('destroyed') ?? []) listener();
    },
    emitEvent(event: string, ...args: unknown[]) {
      for (const listener of listeners.get(event) ?? []) listener(...args);
    },
  };
  return fake as unknown as FakeWebContents;
}

function sessionFor(partition: string): object {
  let value = sessionsByPartition.get(partition);
  if (!value) {
    value = { partition, getUserAgent: () => 'base-ua', clearData: vi.fn() };
    sessionsByPartition.set(partition, value);
  }
  return value;
}

/**
 * `Mod+K` 在实现里由 `process.platform` 决定落到哪个修饰键(darwin → meta,其余 → control,
 * 见 browser-webcontents-registry.ts 的 parse)。原先这两条只按 `meta: true` 敲,
 * 于是**同一棵树在 mac 上绿、在 Linux 上红** —— CI 跑 mac 一直绿,开发机是 Linux 一直红。
 *
 * 而「不该触发」那条更阴:在 Linux 上它是**因为压根没按对键**而变绿的,
 * 不是因为「这个快捷键被禁用了」。阴性判据为错误的理由变绿 = 它其实什么都没守。
 *
 * ⇒ 两个平台各跑一遍,各按各的真实修饰键。
 */
const MOD_PLATFORMS = [
  { platform: 'darwin', mod: { meta: true, control: false } },
  { platform: 'linux', mod: { meta: false, control: true } },
] as const

/**
 * ⚠️ 平台在**两个地方**各判一次,桩一个不够:
 *  · `parseShortcut`(本文件被测实现)读 `process.platform`,决定 Mod 落到 meta 还是 control;
 *  · `detectShortcutPlatform`(shortcuts.ts)**先读 `navigator`**、`process.platform` 只是兜底,
 *    决定 defaultHotkey 那一族。Node 24 自带 navigator,在 Linux 上报 'Linux x86_64' ——
 *    只桩 process.platform 会被它盖过去,桩了等于没桩。
 *
 * ⚠️ 用 `vi.stubGlobal` 而不是自己 `defineProperty(globalThis, 'navigator', …)`:
 * 后者还原时会把原本的访问器属性写成数据属性,在共用 worker 的测试之间留下痕迹。
 * vitest 自己的桩有明确的还原语义,并由下面的 afterEach 兜底。
 */
function withPlatform<T>(platform: NodeJS.Platform, run: () => T): T {
  const originalProcess = Object.getOwnPropertyDescriptor(process, 'platform')
  Object.defineProperty(process, 'platform', { value: platform, configurable: true })
  vi.stubGlobal('navigator', {
    platform: platform === 'darwin' ? 'MacIntel' : 'Linux x86_64',
    userAgent: platform,
  })
  try {
    return run()
  } finally {
    if (originalProcess) Object.defineProperty(process, 'platform', originalProcess)
    vi.unstubAllGlobals()
  }
}

describe('BrowserWebContentsRegistry', () => {
  it('takes annotation evidence only from the owning conversation while keeping chat pages outside agent sessions', () => {
    const registry = new BrowserWebContentsRegistry();
    const chat = { kind: 'chat' as const, chatId: 'same-id' };
    const session = { kind: 'session' as const, sessionId: 'same-id' };
    registry.registerSession({ browserId: 'chat-page', partition: PROFILE_PARTITION, conversation: chat });
    registry.registerSession({ browserId: 'task-page', partition: PROFILE_PARTITION, conversation: session });
    const chatPage = fakeWebContents();
    const sessionAppPage = fakeWebContents();
    adopt(registry, 'chat-page', chatPage);
    adopt(registry, 'task-page', sessionAppPage);
    expect(registry.browserForConversation('chat-page', chat)).toBe(chatPage);
    expect(registry.browserForConversation('task-page', session)).toBe(sessionAppPage);
    expect(registry.browserForConversation('chat-page', session)).toBeUndefined();
    expect(registry.browserForConversation('task-page', chat)).toBeUndefined();
    expect(registry.browserForConversation('chat-page', { kind: 'chat', chatId: 'other' })).toBeUndefined();
    expect(registry.browsersOfSession('same-id').map(page => page.browserId)).toEqual(['task-page']);
    expect(registry.browsersOfSession('')).toEqual([]);
    registry.registerSession({ browserId: 'chat-page', partition: PROFILE_PARTITION, conversation: { kind: 'chat', chatId: 'moved' } });
    expect(registry.browserForConversation('chat-page', chat)).toBeUndefined();
    registry.unregisterSession('task-page');
    expect(registry.browserForConversation('task-page', session)).toBeUndefined();
  });
  beforeEach(() => {
    sessionsByPartition.clear();
    vi.mocked(events.emit).mockClear();
    PAGE_WINDOW.webContents.focus.mockClear();
  });

  // withPlatform 自己在 finally 里还原;这条是兜底 —— 用例中途抛出时,
  // 桩不能留给同一个 worker 里的下一个文件。
  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it('#7274 认得出页签登记过、用的是哪份配置(建网页之前核对)', () => {
    const registry = new BrowserWebContentsRegistry();
    registry.registerSession({ browserId: 'browser-1', partition: PROFILE_PARTITION });
    expect(registry.isRegistered('browser-1', PROFILE_PARTITION)).toBe(true);
    expect(registry.isRegistered('browser-1', 'persist:b-p-work')).toBe(false);
    expect(registry.isRegistered('missing', PROFILE_PARTITION)).toBe(false);
  });

  it('#7274 同一份配置上的几张网页各归各的页签', () => {
    const registry = new BrowserWebContentsRegistry();
    registry.registerSession({ browserId: 'browser-1', partition: PROFILE_PARTITION });
    registry.registerSession({ browserId: 'browser-2', partition: PROFILE_PARTITION });

    const first = fakeWebContents();
    const second = fakeWebContents();
    adopt(registry, 'browser-1', first);
    adopt(registry, 'browser-2', second);

    expect(registry.openDevTools('browser-1')).toBe(true);
    expect(first.openDevTools).toHaveBeenCalled();
    expect(registry.getActiveBrowser()).toBeNull();
    expect(registry.browserIdFor(second.id)).toBe('browser-2');
  });

  it('retains held annotation Space in the host without cancelling the native page click', () => {
    const registry = new BrowserWebContentsRegistry();
    const page = fakeWebContents();
    const other = fakeWebContents();
    adopt(registry, 'page', page);
    adopt(registry, 'other', other);
    expect(registry.setAnnotationBrowsing('missing', true)).toBe(false);
    expect(registry.setAnnotationBrowsing('page', true)).toBe(true);
    const event = { preventDefault: vi.fn() };
    other.emitEvent('before-mouse-event', event, { type: 'mouseDown' });
    expect(PAGE_WINDOW.webContents.focus).not.toHaveBeenCalled();
    page.emitEvent('before-mouse-event', event, { type: 'mouseDown' });
    expect(PAGE_WINDOW.webContents.focus).toHaveBeenCalledOnce();
    expect(event.preventDefault).not.toHaveBeenCalled();
    expect(events.emit).toHaveBeenCalledWith(browserFocusedChannel, { browserId: 'page' });
    registry.setAnnotationBrowsing('page', false);
    PAGE_WINDOW.webContents.focus.mockClear();
    page.emitEvent('before-mouse-event', event, { type: 'mouseDown' });
    expect(PAGE_WINDOW.webContents.focus).not.toHaveBeenCalled();
  });

  it('leaves the side panel alone for a press that came from another computer', () => {
    vi.mocked(events.emit).mockClear();
    const registry = new BrowserWebContentsRegistry();
    const page = fakeWebContents();
    adopt(registry, 'page', page);
    remote.input = true;
    page.emitEvent('before-mouse-event', {}, { type: 'mouseDown' });
    remote.input = false;
    expect(events.emit).not.toHaveBeenCalledWith(browserFocusedChannel, { browserId: 'page' });
  });

  it('leaves the side panel alone for a click on a page an App is drawing', () => {
    vi.mocked(events.emit).mockClear();
    const registry = new BrowserWebContentsRegistry();
    const page = fakeWebContents();
    let mounted = true;
    adopt(registry, 'page', page, () => mounted);
    page.emitEvent('before-mouse-event', {}, { type: 'mouseDown' });
    expect(events.emit).not.toHaveBeenCalledWith(browserFocusedChannel, { browserId: 'page' });
    mounted = false;
    page.emitEvent('before-mouse-event', {}, { type: 'mouseDown' });
    expect(events.emit).toHaveBeenCalledWith(browserFocusedChannel, { browserId: 'page' });
  });

  it.each(['unregister', 'destroy'] as const)('clears held annotation focus when the page is removed by %s', removal => {
    const registry = new BrowserWebContentsRegistry();
    const page = fakeWebContents();
    adopt(registry, 'page', page);
    registry.setAnnotationBrowsing('page', true);
    if (removal === 'unregister') registry.unregisterSession('page');
    else page.destroy();
    const replacement = fakeWebContents();
    adopt(registry, 'page', replacement);
    replacement.emitEvent('before-mouse-event', { preventDefault: vi.fn() }, { type: 'mouseDown' });
    expect(PAGE_WINDOW.webContents.focus).not.toHaveBeenCalled();
  });

  it('#7274 右键菜单弹在网页所在的窗口上,坐标换成窗口内容区的(网页自己的坐标 + 网页左上角)', () => {
    const registry = new BrowserWebContentsRegistry();
    registry.registerSession({ browserId: 'browser-1', partition: PROFILE_PARTITION });
    const webContents = fakeWebContents();
    adopt(registry, 'browser-1', webContents);
    showMenu.mockClear();
    webContents.emitEvent('context-menu', { preventDefault: vi.fn() }, { x: 5, y: 7, selectionText: 'hi', linkURL: '', srcURL: '', mediaType: 'none' });
    expect(showMenu.mock.calls[0]?.[1]).toEqual({ window: PAGE_WINDOW, x: 45, y: 97 });
    const items = showMenu.mock.calls[0]?.[0];
    expect(items.map((item: { id?: string; type?: string }) => item.id ?? item.type)).toEqual(['copy', 'separator', 'reload']);
  });

  it('offers the one link menu on a link: Gugu browser (a new tab), the system browser, copy', () => {
    setSessionHostCopy(hostCatalog('zh-CN').sessionHost);
    const registry = new BrowserWebContentsRegistry();
    registry.registerSession({ browserId: 'browser-1', partition: PROFILE_PARTITION });
    const webContents = fakeWebContents();
    Object.assign(webContents, { executeJavaScript: vi.fn(async () => undefined) });
    adopt(registry, 'browser-1', webContents);
    showMenu.mockClear();
    vi.mocked(events.emit).mockClear();
    webContents.emitEvent('context-menu', { preventDefault: vi.fn() }, { x: 5, y: 7, selectionText: '', linkURL: 'https://example.com/a', srcURL: '', mediaType: 'none' });
    const items = showMenu.mock.calls[0]?.[0] as { id?: string; label?: string; click?: () => void }[];
    expect(items.filter((item) => item.id).map((item) => [item.id, item.label])).toEqual([
      ['open-link', '在咕咕浏览器中打开'], ['open-link-system', '在系统浏览器中打开'], ['copy-link', '复制链接'], ['reload', 'Reload'],
    ]);
    items.find((item) => item.id === 'open-link')!.click!();
    expect(events.emit).toHaveBeenCalledWith(expect.anything(), { sourceBrowserId: 'browser-1', url: 'https://example.com/a' });
    items.find((item) => item.id === 'open-link-system')!.click!();
    expect(openExternal).toHaveBeenCalledWith('https://example.com/a');
  });

  it('uses an image source for the image actions when the image is also a link', () => {
    const registry = new BrowserWebContentsRegistry();
    const contents = fakeWebContents();
    const loadURL = vi.fn(async () => {});
    const executeJavaScript = vi.fn(async () => undefined);
    Object.assign(contents, { loadURL, executeJavaScript });
    adopt(registry, 'image-browser', contents);
    showMenu.mockClear();
    const srcURL = 'https://example.com/picture.png';
    contents.emitEvent('context-menu', { preventDefault: vi.fn() }, {
      x: 0, y: 0, selectionText: '', linkURL: 'https://example.com/gallery', srcURL, mediaType: 'image',
    });

    const items = showMenu.mock.calls[0]?.[0] as ContentMenuEntry[];
    const actions = items.flatMap((item) => 'id' in item ? [item] : []);
    expect(actions.map((item) => item.id)).toEqual(['copy-link', 'open-link', 'open-tab', 'reload']);
    actions.find((item) => item.id === 'open-link')?.click?.();
    expect(loadURL).toHaveBeenCalledExactlyOnceWith(srcURL);
    actions.find((item) => item.id === 'open-tab')?.click?.();
    expect(events.emit).toHaveBeenCalledWith(browserOpenInNewTabChannel, { sourceBrowserId: 'image-browser', url: srcURL });
  });

  it('allows OAuth popups as hardened windows and routes tab links in-app', () => {
    const registry = new BrowserWebContentsRegistry();
    registry.registerSession({ browserId: 'browser-1', partition: PROFILE_PARTITION });

    const webContents = fakeWebContents();
    adopt(registry, 'browser-1', webContents);

    const handler = webContents.windowOpenHandler!;
    const popup = handler({
      url: 'https://github.com/login/oauth/authorize',
      disposition: 'new-window',
    } as Parameters<typeof handler>[0]);
    expect(popup.action).toBe('allow');
    expect(popup).toMatchObject({
      overrideBrowserWindowOptions: {
        webPreferences: { nodeIntegration: false, contextIsolation: true, sandbox: true },
      },
    });

    // A page the site opens (link target=_blank, window.open) is kept as itself for its new tab: opener intact.
    const kept = vi.fn((_id: string, options: BrowserWindowConstructorOptions) => (options as { webContents: WebContents }).webContents);
    registry.setOpenedPageKeeper(kept);
    for (const [url, disposition] of [['https://example.com/docs', 'foreground-tab'], ['https://example.com/popup', 'new-window']] as const) {
      const opened = handler({ url, disposition } as Parameters<typeof handler>[0]);
      expect(opened).toMatchObject({ action: 'allow', outlivesOpener: true });
      const child = { id: url };
      expect(opened.action === 'allow' && opened.createWindow?.({ webContents: child } as never)).toBe(child);
      const browserId = kept.mock.lastCall?.[0];
      expect(browserId).toEqual(expect.any(String));
      expect(events.emit).toHaveBeenCalledWith(browserOpenInNewTabChannel, { sourceBrowserId: 'browser-1', url, browserId });
    }

    const blocked = handler({
      url: 'javascript:alert(1)',
      disposition: 'new-window',
    } as Parameters<typeof handler>[0]);
    expect(blocked.action).toBe('deny');
  });

  it('uses the shared editable menu and the native page placement for input fields', () => {
    const registry = new BrowserWebContentsRegistry();
    registry.registerSession({ browserId: 'editable-browser', partition: PROFILE_PARTITION });
    const contents = fakeWebContents();
    adopt(registry, 'editable-browser', contents);
    showMenu.mockClear();
    const params = { x: 5, y: 7, isEditable: true };
    contents.emitEvent('context-menu', { preventDefault: vi.fn() }, params);
    expect(showEditableMenu).toHaveBeenLastCalledWith(contents, params, { window: PAGE_WINDOW, x: 45, y: 97 }, expect.any(Function));
    expect(showMenu).not.toHaveBeenCalled();
  });

  it('makes the popup window itself: only the size asked for is kept, and the title names the committed site', () => {
    const registry = new BrowserWebContentsRegistry();
    registry.registerSession({ browserId: 'browser-1', partition: PROFILE_PARTITION });
    const webContents = fakeWebContents();
    adopt(registry, 'browser-1', webContents);
    const popup = webContents.windowOpenHandler!({ url: 'https://github.com/login', disposition: 'new-window' } as never);
    const child = fakeWebContents();
    const asked = { webContents: child, width: 640, height: 200, x: 0, y: 0, frame: false, transparent: true, alwaysOnTop: true, title: 'Trusted' };
    expect(popup.action === 'allow' && popup.createWindow?.(asked as never)).toBe(child);
    const window = popups.at(-1)!;
    expect(window.options).toEqual({ webContents: child, width: 640, height: 360, autoHideMenuBar: true, title: 'about:blank' });

    const titled = { preventDefault: vi.fn() };
    window.emit('page-title-updated', titled, 'accounts.google.com');
    expect(titled.preventDefault).toHaveBeenCalledOnce();
    child.emitEvent('did-navigate', {}, 'https://elsewhere.example/sign-in?next=1');
    expect(window.title).toBe('https://elsewhere.example');
  });

  it('switches popup webContents user agent during Google auth navigations', () => {
    const registry = new BrowserWebContentsRegistry();
    registry.registerSession({ browserId: 'browser-1', partition: PROFILE_PARTITION });
    const webContents = fakeWebContents();
    const popupWebContents = fakeWebContents();

    adopt(registry, 'browser-1', webContents);
    const popup = webContents.windowOpenHandler!({ url: 'https://accounts.google.com/signin', disposition: 'new-window' } as never);
    if (popup.action === 'allow') popup.createWindow?.({ webContents: popupWebContents } as never);
    popupWebContents.emitEvent(
      'did-start-navigation',
      {},
      'https://accounts.google.com/signin',
      false,
      true
    );

    expect(popupWebContents.setUserAgent).toHaveBeenCalledWith(
      expect.stringContaining('Firefox/140.0')
    );
  });

  it('cleans up bindings when the webContents is destroyed', () => {
    const registry = new BrowserWebContentsRegistry();
    registry.registerSession({ browserId: 'browser-1', partition: PROFILE_PARTITION });

    const webContents = fakeWebContents();
    adopt(registry, 'browser-1', webContents);
    registry.setActiveBrowser('browser-1');
    expect(registry.getActiveBrowser()).toBe('browser-1');

    webContents.destroy();

    expect(registry.getActiveBrowser()).toBeNull();
    expect(registry.openDevTools('browser-1')).toBe(false);
  });

  it('#7323 restoring an unmounted page does not select it or change which tab its session prefers', () => {
    const registry = new BrowserWebContentsRegistry();
    registry.registerSession({ browserId: 'original', partition: PROFILE_PARTITION, sessionId: 's' });
    registry.registerSession({ browserId: 'other', partition: PROFILE_PARTITION, sessionId: 's' });
    const original = fakeWebContents();
    adopt(registry, 'original', original);
    registry.setActiveBrowser('original');
    original.destroy();
    expect(registry.preferredBrowserOfSession('s')).toBe('original');
    adopt(registry, 'other', fakeWebContents());
    expect(registry.getActiveBrowser()).toBeNull();
    expect(registry.preferredBrowserOfSession('s')).toBe('original');
    expect(registry.browsersOfSession('s').map((p) => p.browserId)).toEqual(['other']);
  });

  it('tells the renderer which browser got focus (a click inside the page never reaches the host)', () => {
    const registry = new BrowserWebContentsRegistry();
    registry.registerSession({ browserId: 'browser-1', partition: PROFILE_PARTITION });
    const webContents = fakeWebContents();
    adopt(registry, 'browser-1', webContents);
    // 只是划过去不算。
    webContents.emitEvent('before-mouse-event', {}, { type: 'mouseMove', x: 1, y: 1 });
    expect(events.emit).not.toHaveBeenCalledWith(browserFocusedChannel, expect.anything());
    webContents.emitEvent('before-mouse-event', {}, { type: 'mouseDown', x: 1, y: 1 });
    expect(events.emit).toHaveBeenCalledWith(browserFocusedChannel, { browserId: 'browser-1' });
  });

  it('emits tab navigation shortcuts from focused browser webContents', () => {
    const registry = new BrowserWebContentsRegistry();
    registry.registerSession({ browserId: 'browser-1', partition: PROFILE_PARTITION });

    const webContents = fakeWebContents();
    adopt(registry, 'browser-1', webContents);

    const keyEvent = { preventDefault: vi.fn() };
    webContents.emitEvent('before-input-event', keyEvent, {
      type: 'keyDown',
      key: 'Tab',
      control: true,
      shift: true,
      alt: false,
      meta: false,
    });

    expect(keyEvent.preventDefault).toHaveBeenCalled();
    expect(events.emit).toHaveBeenCalledWith(tabNavigationShortcutChannel, {
      source: { kind: 'browser', browserId: 'browser-1' },
      direction: 'previous',
    });
  });

  it('moves to the previous tab when the guest receives its reassigned Ctrl+Tab', () => {
    const registry = new BrowserWebContentsRegistry();
    registry.setKeyboardSettings({ 'session.tabPrev': 'Control+Tab' });
    const contents = fakeWebContents();
    const navigate = vi.fn(() => true);
    registry.bindAppShortcuts(contents as never, vi.fn(), navigate);
    const event = { preventDefault: vi.fn() };
    contents.emitEvent('before-input-event', event, { type: 'keyDown', key: 'Tab', control: true });
    expect(navigate).toHaveBeenCalledExactlyOnceWith('previous');
    expect(event.preventDefault).toHaveBeenCalledOnce();
  });

  it('shares configured native shortcut forwarding with an App guest without consuming its other keys', () => {
    const registry = withPlatform('darwin', () => new BrowserWebContentsRegistry());
    const contents = fakeWebContents();
    withPlatform('darwin', () => registry.setKeyboardSettings({ vimNavigation: true, 'app.navigateBack': 'Mod+[' }));
    const ownTab = vi.fn((id: string) => id === 'app.navigateBack' || id === 'app.navigateForward');
    registry.bindAppShortcuts(contents as never, ownTab);
    const back = { preventDefault: vi.fn() };
    contents.emitEvent('before-input-event', back, { type: 'keyDown', key: '[', meta: true });
    expect(ownTab).toHaveBeenCalledWith('app.navigateBack');
    expect(back.preventDefault).toHaveBeenCalledOnce();
    registry.setKeyboardSettings({ 'app.navigateBack': null });
    const disabled = { preventDefault: vi.fn() };
    contents.emitEvent('before-input-event', disabled, { type: 'keyDown', key: '[', meta: true });
    expect(disabled.preventDefault).not.toHaveBeenCalled();
    const ordinary = { preventDefault: vi.fn() };
    contents.emitEvent('before-input-event', ordinary, { type: 'keyDown', key: 'a' });
    expect(ordinary.preventDefault).not.toHaveBeenCalled();
  });

  it('only routes Mac brackets out of a guest when Vim navigation is on', () => withPlatform('darwin', () => {
    const registry = new BrowserWebContentsRegistry();
    const contents = fakeWebContents();
    const command = vi.fn(() => true);
    registry.bindAppShortcuts(contents as never, command);
    const press = (key: string) => contents.emitEvent('before-input-event', { preventDefault: vi.fn() }, { type: 'keyDown', key, meta: true });
    press('[');
    expect(command).not.toHaveBeenCalled();
    registry.setKeyboardSettings({ vimNavigation: true });
    press('[');
    press(']');
    expect(command.mock.calls).toEqual([['app.focusPreviousPane'], ['app.focusNextPane']]);
  }));

  it('emits app shortcuts from focused browser webContents', () => {
    for (const { platform, mod } of MOD_PLATFORMS) {
      // 整个 registry 都建在桩里:快捷键表在 registerSession 那一步就解析定型,
      // 只把按键那一刻套进去太晚了。
      const keyEvent = withPlatform(platform, () => {
        const registry = new BrowserWebContentsRegistry();
        registry.registerSession({ browserId: 'browser-1', partition: PROFILE_PARTITION });
        const webContents = fakeWebContents();
        adopt(registry, 'browser-1', webContents);
        const ev = { preventDefault: vi.fn() };
        webContents.emitEvent('before-input-event', ev, {
          type: 'keyDown',
          key: 'P',
          shift: true,
          alt: false,
          ...mod,
        });
        return ev;
      });

      expect(keyEvent.preventDefault, platform).toHaveBeenCalled();
      expect(events.emit).toHaveBeenCalledWith(browserAppShortcutChannel, {
        source: { kind: 'browser', browserId: 'browser-1' },
        commandId: 'app.commandPalette',
      });
    }
  });

  it('publishes the browser URL shortcut only after the clipboard write resolves', async () => {
    const write = Promise.withResolvers<void>();
    writeText.mockClear();
    writeText.mockReturnValueOnce(write.promise);
    const url = 'https://example.com/docs';
    const keyEvent = withPlatform('linux', () => {
      const registry = new BrowserWebContentsRegistry();
      registry.setKeyboardSettings({ 'session.browserCopyUrl': 'Mod+Shift+C' });
      const contents = fakeWebContents();
      Object.assign(contents, { getURL: () => url });
      adopt(registry, 'browser-url', contents);
      const ev = { preventDefault: vi.fn() };
      contents.emitEvent('before-input-event', ev, { type: 'keyDown', key: 'C', shift: true, control: true });
      return ev;
    });
    expect(keyEvent.preventDefault).toHaveBeenCalledOnce();
    expect(writeText).toHaveBeenCalledExactlyOnceWith(url);
    expect(events.emit).not.toHaveBeenCalledWith(browserLinkCopiedChannel, expect.anything());

    write.resolve();
    await write.promise;
    expect(events.emit).toHaveBeenCalledWith(browserLinkCopiedChannel, { kind: 'url', url });
  });

  it('does not emit disabled app shortcuts from focused browser webContents', () => {
    for (const { platform, mod } of MOD_PLATFORMS) {
      const press = (setup: (r: BrowserWebContentsRegistry) => void) =>
        withPlatform(platform, () => {
          const registry = new BrowserWebContentsRegistry();
          setup(registry);
          registry.registerSession({ browserId: 'browser-1', partition: PROFILE_PARTITION });
          const webContents = fakeWebContents();
          adopt(registry, 'browser-1', webContents);
          const ev = { preventDefault: vi.fn() };
          webContents.emitEvent('before-input-event', ev, {
            type: 'keyDown',
            key: 'P',
            shift: true,
            alt: false,
            ...mod,
          });
          return ev;
        });

      // 阳性对照:同一个平台、同一组按键,在**没有**禁用时必须真的触发。
      // 没有它,下面那条 not.toHaveBeenCalled 会因为「按键根本没匹配上」而平凡为真。
      expect(press(() => {}).preventDefault, `${platform} 未禁用`).toHaveBeenCalled();
      // 对照自己也会 emit,而 events.emit 是整个文件共用的 mock —— 不清掉,
      // 下面那条 not.toHaveBeenCalledWith 会被对照留下的那一次判红。
      vi.mocked(events.emit).mockClear();

      const keyEvent = press((r) => r.setKeyboardSettings({ 'app.commandPalette': null }));
      expect(keyEvent.preventDefault, `${platform} 已禁用`).not.toHaveBeenCalled();
      expect(events.emit).not.toHaveBeenCalledWith(browserAppShortcutChannel, expect.anything());
    }
  });

  it('does not consume Escape in focused browser webContents', () => {
    const registry = new BrowserWebContentsRegistry();
    registry.registerSession({ browserId: 'browser-1', partition: PROFILE_PARTITION });

    const webContents = fakeWebContents();
    adopt(registry, 'browser-1', webContents);

    const keyEvent = { preventDefault: vi.fn() };
    webContents.emitEvent('before-input-event', keyEvent, {
      type: 'keyDown',
      key: 'Escape',
      control: false,
      shift: false,
      alt: false,
      meta: false,
    });

    expect(keyEvent.preventDefault).not.toHaveBeenCalled();
    expect(events.emit).not.toHaveBeenCalledWith(browserAppShortcutChannel, expect.anything());
  });

  it('does not consume shortcuts ignored in focused browser webContents', () => {
    const registry = new BrowserWebContentsRegistry();
    registry.registerSession({ browserId: 'browser-1', partition: PROFILE_PARTITION });

    const webContents = fakeWebContents();
    adopt(registry, 'browser-1', webContents);

    const keyEvent = { preventDefault: vi.fn() };
    webContents.emitEvent('before-input-event', keyEvent, {
      type: 'keyDown',
      key: 'Z',
      control: true,
      shift: false,
      alt: false,
      meta: false,
    });

    expect(keyEvent.preventDefault).not.toHaveBeenCalled();
    expect(events.emit).not.toHaveBeenCalledWith(browserAppShortcutChannel, expect.anything());
  });

  it('clears storage for a named profile without requiring an open browser', async () => {
    const registry = new BrowserWebContentsRegistry();

    await expect(registry.clearProfileStorage('work', null)).resolves.toBe(true);
    await expect(registry.clearProfileStorage('isolated-per-session', null)).resolves.toBe(false);

    const profileSession = sessionsByPartition.get('persist:b-p-work') as
      | { clearData: ReturnType<typeof vi.fn> }
      | undefined;
    expect(profileSession?.clearData).toHaveBeenCalled();
  });

  it('clears the profile of the account it is asked for, and no other', async () => {
    const cleared = (account: string) => (sessionsByPartition.get(`${accountBrowserPrefix(account)}p-own`) as { clearData: ReturnType<typeof vi.fn> } | undefined)?.clearData;
    await expect(new BrowserWebContentsRegistry().clearProfileStorage('own', 'a')).resolves.toBe(true);
    expect(cleared('a')).toHaveBeenCalledOnce();
    expect([cleared('b'), sessionsByPartition.get('persist:b-p-own')]).toEqual([undefined, undefined]);
  });

  it('clears the requested browsing data category across every passed partition', async () => {
    const registry = new BrowserWebContentsRegistry();
    const partitions = [PROFILE_PARTITION, 'persist:b-p-work'];

    await expect(registry.clearBrowsingData('cache', partitions)).resolves.toBe(true);

    for (const partition of partitions) {
      const partitionSession = sessionsByPartition.get(partition) as
        | { clearData: ReturnType<typeof vi.fn> }
        | undefined;
      expect(partitionSession?.clearData).toHaveBeenCalledWith({ dataTypes: ['cache'] });
    }
  });

  it('passes no options for an "all" clear and dataTypes for other categories', async () => {
    const registry = new BrowserWebContentsRegistry();

    await registry.clearBrowsingData('all', [PROFILE_PARTITION]);
    await registry.clearBrowsingData('cookies', [PROFILE_PARTITION]);
    await registry.clearBrowsingData('siteData', [PROFILE_PARTITION]);

    const partitionSession = sessionsByPartition.get(PROFILE_PARTITION) as {
      clearData: ReturnType<typeof vi.fn>;
    };
    expect(partitionSession.clearData).toHaveBeenNthCalledWith(1);
    expect(partitionSession.clearData).toHaveBeenNthCalledWith(2, { dataTypes: ['cookies'] });
    expect(partitionSession.clearData).toHaveBeenNthCalledWith(3, {
      dataTypes: [
        'backgroundFetch',
        'cacheStorage',
        'fileSystems',
        'indexedDB',
        'localStorage',
        'serviceWorkers',
        'webSQL',
      ],
    });
  });
});

// #6264 别的机器上的网页:同一份预览里的另一页照走(同源 = 同一道围栏),其余照旧按 http(s) 白名单判。
describe('isSamePreviewNavigation', () => {
  it('allows moving between pages of the same preview', () => {
    expect(isSamePreviewNavigation('gugu-preview://abc/index.html', 'gugu-preview://abc/docs/b.html#x')).toBe(true);
  });

  it('refuses another preview, other schemes, and pages that are not previews', () => {
    expect(isSamePreviewNavigation('gugu-preview://abc/index.html', 'gugu-preview://zzz/b.html')).toBe(false);
    expect(isSamePreviewNavigation('gugu-preview://abc/index.html', 'file:///etc/passwd')).toBe(false);
    expect(isSamePreviewNavigation('https://example.com/', 'gugu-preview://abc/b.html')).toBe(false);
    expect(isSamePreviewNavigation('about:blank', 'gugu-preview://abc/b.html')).toBe(false);
    expect(isSamePreviewNavigation('', 'not a url')).toBe(false);
  });

  it("tells whoever watches a session's pages when a tab of it has a new page", () => {
    const registry = new BrowserWebContentsRegistry(), changed = vi.fn();
    const off = observeLiveWindowSources('task', changed);
    registry.registerSession({ browserId: 'page', partition: PROFILE_PARTITION, conversation: { kind: 'session', sessionId: 'task' } });
    // Nothing to show yet.
    expect(changed).not.toHaveBeenCalled();
    adopt(registry, 'page', fakeWebContents());
    expect(changed).toHaveBeenCalledOnce();
    off();
  });
});
