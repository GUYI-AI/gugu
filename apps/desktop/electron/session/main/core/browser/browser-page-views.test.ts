import { EventEmitter } from 'node:events';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

/**
 * #7274 页签的网页是主进程持有的 WebContentsView。这里钉住它在窗口里的样子随页签走:
 * 同一宿主内按页签状态显示或隐藏,前后台切换不改变原生窗口归属;页签挪走留一会儿、关了当场收,界面整页重载 / 窗关了一并收。
 */

type OpenedPage = { url: string; loaded: unknown[]; emit(event: string): boolean; close(): void; isDestroyed(): boolean };
type OpenedPageKeeper = (browserId: string, options: { webPreferences?: { partition?: string } }) => OpenedPage;

const state = vi.hoisted(() => ({
  views: [] as any[],
  windows: [] as any[],
  emitted: [] as any[],
  registered: new Map<string, string>(),
  adopted: [] as Array<{ browserId: string; placement: { window: () => unknown; origin: () => { x: number; y: number }; drawnInApp: () => boolean } }>,
  boxes: [] as Array<{ parent: unknown; options: any }>,
  nativeApp: undefined as unknown as EventEmitter,
  nativeSessions: new Map<string, object>(),
  owners: new Map<string, any>(),
  adoptHook: undefined as (() => void) | undefined,
  keepOpened: undefined as OpenedPageKeeper | undefined,
}));

vi.mock('electron', async () => {
  const { EventEmitter: Emitter } = await import('node:events');
  state.nativeApp = new Emitter();
  class FakeWebContents extends Emitter {
    static nextId = 100;
    id = FakeWebContents.nextId++;
    destroyed = false;
    url = '';
    loaded: string[] = [];
    zoom = 1;
    session: object = {};
    navigationHistory = { canGoBack: () => false, canGoForward: () => false, goBack: () => {}, goForward: () => {} };
    isDestroyed() {
      return this.destroyed;
    }
    getURL() {
      return this.url;
    }
    getTitle() {
      return 'title';
    }
    isLoading() {
      return false;
    }
    loadURL(url: string) {
      this.loaded.push(url);
      this.url = url;
      return Promise.resolve();
    }
    setBackgroundThrottling = vi.fn();
    setWindowOpenHandler = vi.fn();
    executeJavaScript = vi.fn(async () => undefined);
    executeJavaScriptInIsolatedWorld = vi.fn(async () => undefined);
    capturePage = vi.fn(async () => ({ isEmpty: () => false, getAspectRatio: () => RECT.width / RECT.height, toJPEG: () => Buffer.from([1, 2]) }));
    beginFrameSubscription = vi.fn((_dirty: boolean, callback: (image: { isEmpty: () => boolean }) => void) => { queueMicrotask(() => callback({ isEmpty: () => false })); });
    endFrameSubscription = vi.fn();
    setVisualZoomLevelLimits() {
      return Promise.resolve();
    }
    setZoomFactor(factor: number) {
      this.zoom = factor;
    }
    getZoomFactor() { return this.zoom; }
    // 照 Electron v44:网页的 JS 对话框走这两个内部事件(browser-page-dialogs.ts 接管)。
    debugger = Object.assign(new Emitter(), { isAttached: () => false });
    constructor() {
      super();
      this.on('-run-dialog', () => {});
      this.on('-cancel-dialogs', () => {});
    }
    /** How the page was closed: `waitForBeforeUnload` would let it ask, and stay. */
    closedWith: unknown[] | null = null;
    close(...how: unknown[]) {
      this.closedWith = how;
      this.destroyed = true;
      this.emit('destroyed');
    }
    inputs: unknown[] = [];
    sendInputEvent(input: unknown) { this.inputs.push(input); }
    focused = 0;
    focus() {
      this.focused += 1;
    }
  }
  class WebContentsView {
    webContents: FakeWebContents;
    bounds: unknown = null;
    background = '';
    visible = true;
    constructor(readonly options: { webPreferences?: Record<string, unknown>; webContents?: FakeWebContents }) {
      this.webContents = options.webContents ?? new FakeWebContents();
      const partition = String(options.webPreferences?.partition ?? '');
      if (!state.nativeSessions.has(partition)) state.nativeSessions.set(partition, {});
      this.webContents.session = state.nativeSessions.get(partition)!;
      state.views.push(this);
      state.nativeApp.emit('web-contents-created', {}, this.webContents);
    }
    setBounds(bounds: unknown) {
      this.bounds = bounds;
    }
    getBounds() { return this.bounds; }
    getVisible() { return this.visible; }
    setVisible(visible: boolean) {
      this.visible = visible;
    }
    setBackgroundColor(color: string) {
      this.background = color;
    }
  }
  return {
    app: state.nativeApp,
    webContents: { getAllWebContents: () => state.views.map(view => view.webContents) },
    WebContentsView,
    session: { fromPartition: (partition: string) => state.nativeSessions.get(partition) },
    BaseWindow: class { constructor() { throw new Error('browser pages must not create windows'); } },
    BrowserWindow: { getAllWindows: () => state.windows },
    dialog: {
      showMessageBox: (parent: unknown, options: any) => {
        state.boxes.push({ parent, options });
        return new Promise(() => {});
      },
    },
  };
});

function fakeWindow(name = '', zoom = 1) {
  const window = Object.assign(new EventEmitter(), {
    destroyed: false,
    visible: true,
    minimized: false,
    focused: false,
    isDestroyed() {
      return this.destroyed;
    },
    isFocused() {
      return this.focused;
    },
    isVisible() {
      return this.visible;
    },
    isMinimized() {
      return this.minimized;
    },
    getMediaSourceId: () => 'window:101:0',
    children: [] as unknown[],
    contentView: {
      addChildView(view: unknown) {
        window.children = [...window.children.filter((v) => v !== view), view];
      },
      removeChildView(view: unknown) {
        window.children = window.children.filter((v) => v !== view);
      },
    },
    webContents: Object.assign(new EventEmitter(), {
      mainFrame: { name },
      getZoomFactor: () => zoom,
      focus: vi.fn(),
      isDestroyed: () => false,
    }),
    getContentSize: () => [1200, 800],
    getContentBounds: () => ({ x: 100, y: 50, width: 1200, height: 800 }),
  });
  return window;
}

let mainWindow = fakeWindow();
vi.mock('@main/app/window', () => ({ getMainWindow: () => mainWindow }));
vi.mock('@main/lib/events', () => ({ events: { emit: (_channel: unknown, payload: unknown) => state.emitted.push(payload) } }));
vi.mock('@main/core/host-copy', async () => {
  const { hostCatalog } = await import('../../../../../shared/host-localization');
  return { sessionHostCopy: () => hostCatalog('en-US').sessionHost };
});
vi.mock('@main/lib/logger', () => ({ log: { info: vi.fn(), warn: vi.fn(), error: vi.fn(), debug: vi.fn() } }));
vi.mock('../../../../foundation/devtools-lock', () => ({ hardenWebPreferences: <T>(prefs: T) => prefs }));
vi.mock('./browser-webcontents-registry', async () => {
  return {
  browserWebContentsRegistry: {
    get registeredPartitions() {
      return new Set(state.registered.values());
    },
    isRegistered: (browserId: string, partition: string) => state.registered.get(browserId) === partition,
    isRegisteredForSession: (id: string, sid: string, partition: string) => sid === 'fixture-session' && state.registered.get(id) === partition,
    browsersOfSession: () => [...state.owners].map(([browserId, webContents]) => ({ browserId, webContents })),
    browserIdFor: (id: number) => [...state.owners].find(([, wc]) => wc.id === id)?.[0],
    setOpenedPageKeeper: (keep: OpenedPageKeeper) => { state.keepOpened = keep; },
    adoptPageWebContents: (browserId: string, contents: any, placement: (typeof state.adopted)[number]['placement']) => {
      state.owners.set(browserId, contents);
      contents.once('destroyed', () => { if (state.owners.get(browserId) === contents) state.owners.delete(browserId); });
      state.adopted.push({ browserId, placement });
      state.adoptHook?.();
    },
  },
}; });

import {
  closeAgentBadgeLayers,
  destroyBrowserPage,
  layoutBrowserPage,
  leaseBrowserPagePresentation,
  mountBrowserPage,
  releaseBrowserPage,
  runBrowserPageCommand,
  snapshotBrowserPage,
  browserPagePresentation,
  onBrowserPagePresentation,
  setBrowserPageZoom,
} from './browser-page-views';
import { toDip, visibleHostOfPage } from './placed-page';
import { acquireBrowserPage } from './browser-page-runtime';
import { windowLayerResponse } from '../../../../foundation/window-layers';
import { agentBadgeOfFrame, agentBadgeWindowName, buildTagWindowName, isBuildTagWindowName } from '@shared/aux-window';

const PARTITION = 'persist:b-p';
const RECT = { x: 804, y: 81, width: 476, height: 819 };

function mount(browserId: string, url = 'https://example.com', windowName = '') {
  state.registered.set(browserId, PARTITION);
  const result = mountBrowserPage({ browserId, partition: PARTITION, url, windowName });
  return { result, view: state.views.at(-1) };
}

async function settled(view: any) {
  const lease = acquireBrowserPage(view.webContents)!;
  await lease.ready;
  lease.dispose();
  await Promise.resolve();
}

beforeEach(() => {
  mainWindow = fakeWindow();
  state.windows = [mainWindow];
  state.views.length = 0;
  state.emitted.length = 0;
  state.adopted.length = 0;
  state.registered.clear();
  state.boxes.length = 0;
  state.nativeSessions.clear(); state.owners.clear();
  state.adoptHook = undefined;
});

afterEach(() => {
  for (const browserId of ['b1', 'b2', 'b3', 'b4', 'b5', 'b6', 'b7', 'b8', 'b9']) destroyBrowserPage(browserId);
  vi.useRealTimers();
});

describe('@@@opened-page-tab a page a tab opened', () => {
  it('becomes its new tab as itself: no second load, its dom-ready reported, closing itself closes the tab', async () => {
    const opened = state.keepOpened!('b3', { webPreferences: { partition: PARTITION } });
    opened.url = 'https://example.com/popup';
    opened.emit('dom-ready');
    const { result, view } = mount('b3', 'https://example.com/popup');
    expect(result).toMatchObject({ success: true, reused: false });
    expect(view.webContents).toBe(opened);
    await settled(view);
    await Promise.resolve();
    expect(opened.loaded).toEqual([]);
    expect(state.emitted).toContainEqual(expect.objectContaining({ browserId: 'b3', type: 'dom-ready' }));
    opened.close();
    expect(state.emitted).toContainEqual(expect.objectContaining({ browserId: 'b3', type: 'closed' }));
  });

  it('a tab closing its own page does not report it as closed by the page', () => {
    mount('b5');
    destroyBrowserPage('b5');
    expect(state.emitted).not.toContainEqual(expect.objectContaining({ browserId: 'b5', type: 'closed' }));
  });

  it('is closed when no tab mounts it, and refused by a tab of another partition', () => {
    vi.useFakeTimers();
    const unclaimed = state.keepOpened!('b4', { webPreferences: { partition: PARTITION } });
    vi.advanceTimersByTime(10_000);
    expect(unclaimed.isDestroyed()).toBe(true);
    const other = state.keepOpened!('b6', { webPreferences: { partition: 'persist:other' } });
    expect(mount('b6').result).toMatchObject({ success: false, error: 'opened-page-partition-mismatch' });
    expect(other.isDestroyed()).toBe(true);
  });
});

describe('#7274 建网页', () => {
  it('收紧过的独立 view:沙盒、不嵌 webview、换页不抢焦点;载入页签的首个地址', async () => {
    const { result, view } = mount('b1');
    expect(result).toMatchObject({ success: true, reused: false });
    expect(view.options.webPreferences).toMatchObject({
      partition: PARTITION,
      sandbox: true,
      contextIsolation: true,
      nodeIntegration: false,
      webviewTag: false,
      focusOnNavigation: false,
    });
    await settled(view);
    expect(view.webContents.loaded).toEqual(['https://example.com/']);
    expect(state.adopted.map((a) => a.browserId)).toEqual(['b1']);
  });

  it('没登记的页签、不支持的地址:不建', () => {
    expect(mountBrowserPage({ browserId: 'b2', partition: PARTITION, url: 'https://a.test', windowName: '' })).toMatchObject({ success: false });
    state.registered.set('b2', PARTITION);
    expect(mountBrowserPage({ browserId: 'b2', partition: PARTITION, url: 'javascript:alert(1)', windowName: '' })).toMatchObject({
      success: false,
      error: 'unsupported-url',
    });
    expect(state.views).toHaveLength(0);
  });
});

describe('closing a tab', () => {
  it('closes a page that would ask before it is left, and asks nobody', () => {
    const { view } = mount('b1');
    layoutBrowserPage({ browserId: 'b1', windowName: '', rect: RECT, mode: 'shown' });
    destroyBrowserPage('b1');
    expect(view.webContents.closedWith).toEqual([]);
    expect(state.boxes).toHaveLength(0);
  });
});

describe('browser tab focus handoff', () => {
  it.each([
    { state: 'focused', hostFocused: true, expectedCalls: 1 },
    { state: 'in the background', hostFocused: false, expectedCalls: 0 },
  ])('checks the owning window when it is $state', ({ hostFocused, expectedCalls }) => {
    const hostName = 'gugu-aux:browser';
    const host = fakeWindow(hostName);
    host.focused = hostFocused;
    mainWindow.focused = !hostFocused;
    state.windows.push(host);
    const { view } = mount('b1', 'https://example.com', hostName);
    expect(host.children).toContain(view);

    expect(runBrowserPageCommand('b1', 'focus')).toBe(true);

    expect(view.webContents.focused).toBe(expectedCalls);
  });
});

describe('#7274 网页在窗口里的样子跟着页签走', () => {
  it('露着:挂到窗口上、摆在页签那一块(界面缩放换成窗口 DIP)', () => {
    mainWindow = fakeWindow('', 1.25);
    state.windows = [mainWindow];
    const { view } = mount('b1');
    layoutBrowserPage({ browserId: 'b1', windowName: '', rect: RECT, mode: 'shown' });
    expect(mainWindow.children).toContain(view);
    expect(view.bounds).toEqual(toDip(RECT, 1.25));
  });

  it('#72 停着的网页弹 alert:什么窗都不出(❌ 挂到停放窗上);页签露出来、窗露着才挂到那扇窗上', () => {
    const { view } = mount('b1');
    layoutBrowserPage({ browserId: 'b1', windowName: '', rect: RECT, mode: 'background' });
    const callback = vi.fn();
    view.webContents.emit('-run-dialog', { dialogType: 'alert', messageText: 'saved' }, callback);
    expect(callback).toHaveBeenCalledWith(true, '');
    expect(state.boxes).toHaveLength(0);
    mainWindow.visible = false;
    layoutBrowserPage({ browserId: 'b1', windowName: '', rect: RECT, mode: 'shown' });
    expect(state.boxes).toHaveLength(0);
    mainWindow.visible = true;
    mainWindow.emit('show');
    expect(state.boxes).toHaveLength(1);
    expect(state.boxes[0]).toMatchObject({ parent: mainWindow, options: { detail: 'saved' } });
  });

  it('#72 停着的网页弹的 alert:切回这个页签(窗一直露着)就挂到那扇窗上', () => {
    const { view } = mount('b1');
    layoutBrowserPage({ browserId: 'b1', windowName: '', rect: RECT, mode: 'background' });
    view.webContents.emit('-run-dialog', { dialogType: 'alert', messageText: 'later' }, vi.fn());
    expect(state.boxes).toHaveLength(0);
    layoutBrowserPage({ browserId: 'b1', windowName: '', rect: RECT, mode: 'shown' });
    expect(state.boxes).toHaveLength(1);
    expect(state.boxes[0]).toMatchObject({ parent: mainWindow, options: { detail: 'later' } });
  });

  it('切换显示状态只改变 view,不创建或移动到额外原生窗口', () => {
    const { view } = mount('b1');
    layoutBrowserPage({ browserId: 'b1', windowName: '', rect: RECT, mode: 'shown' });
    expect(view.visible).toBe(true);
    layoutBrowserPage({ browserId: 'b1', windowName: '', rect: RECT, mode: 'background' });
    expect(view.visible).toBe(false);
    expect(mainWindow.children).toContain(view);
    expect(state.windows).toEqual([mainWindow]);
  });

  it('从没露过面的页签(人在别的会话里):建好就隐藏在所属宿主、大小跟着页签 —— agent 在后台操作它时视口是对的', () => {
    const { view } = mount('b1');
    layoutBrowserPage({ browserId: 'b1', windowName: '', rect: RECT, mode: 'background' });
    expect(view.visible).toBe(false);
    expect(mainWindow.children).toContain(view);
    expect(view.bounds).toEqual(RECT);
  });

  it('被界面浮层盖住:留在所属宿主隐藏、大小不变;浮层走了在原宿主显示', () => {
    const { view } = mount('b1');
    layoutBrowserPage({ browserId: 'b1', windowName: '', rect: RECT, mode: 'shown' });
    layoutBrowserPage({ browserId: 'b1', windowName: '', rect: RECT, mode: 'occluded' });
    expect(mainWindow.children).toContain(view);
    expect(view.visible).toBe(false);
    expect(view.bounds).toEqual(RECT);
    layoutBrowserPage({ browserId: 'b1', windowName: '', rect: RECT, mode: 'shown' });
    expect(mainWindow.children).toContain(view);
    expect(view.visible).toBe(true);
  });

  it('要当面问人一句(选通行密钥)时它露在哪扇窗:露着 → 那扇窗;隐藏 / 窗收起 / 最小化 → null;不是页签的网页 → undefined', () => {
    const { view } = mount('b1');
    layoutBrowserPage({ browserId: 'b1', windowName: '', rect: RECT, mode: 'shown' });
    expect(visibleHostOfPage(view.webContents)).toBe(mainWindow);
    mainWindow.minimized = true;
    expect(visibleHostOfPage(view.webContents)).toBeNull();
    mainWindow.minimized = false;
    mainWindow.visible = false;
    expect(visibleHostOfPage(view.webContents)).toBeNull();
    mainWindow.visible = true;
    layoutBrowserPage({ browserId: 'b1', windowName: '', rect: RECT, mode: 'occluded' });
    expect(visibleHostOfPage(view.webContents)).toBeNull();
    expect(visibleHostOfPage({} as never)).toBeUndefined();
  });

  it('切到后台:留在所属宿主隐藏;大小仍跟着页签(窗口改了大小,后台的网页也跟着)', () => {
    const { view } = mount('b1');
    layoutBrowserPage({ browserId: 'b1', windowName: '', rect: RECT, mode: 'shown' });
    layoutBrowserPage({ browserId: 'b1', windowName: '', rect: { ...RECT, width: 500 }, mode: 'background' });
    expect(mainWindow.children).toContain(view);
    expect(view.visible).toBe(false);
    expect(view.bounds).toEqual({ ...RECT, width: 500 });
  });

  it('多会话后台页不创建额外窗口', () => {
    mount('b1');
    mount('b2');
    layoutBrowserPage({ browserId: 'b1', windowName: '', rect: RECT, mode: 'background' });
    layoutBrowserPage({ browserId: 'b2', windowName: '', rect: RECT, mode: 'occluded' });
    expect(state.windows).toEqual([mainWindow]);
  });

  it('截图(浮层压上来时换上的那张):从没摆好过的网页不截(视口 0×0,Chromium 会一直等)', async () => {
    mount('b1');
    expect(await snapshotBrowserPage('b1')).toBeNull();
  });

  it('a frame handed back at another shape than the view now has (it was just resized) is not a picture of this page: the next one is asked for', async () => {
    const { view } = mount('b1');
    layoutBrowserPage({ browserId: 'b1', windowName: '', rect: RECT, mode: 'shown' });
    const stale = { isEmpty: () => false, getAspectRatio: () => (RECT.width / RECT.height) * 1.25, toJPEG: () => Buffer.from([9]) };
    view.webContents.capturePage.mockResolvedValueOnce(stale);
    expect(await snapshotBrowserPage('b1')).toBe('data:image/jpeg;base64,AQI=');
    view.webContents.capturePage.mockResolvedValue(stale);
    expect(await snapshotBrowserPage('b1')).toBeNull();
  });

  it('首次就被浮层盖住的网页,界面截图也经过完整运行时准备', async () => {
    const { view } = mount('b1');
    layoutBrowserPage({ browserId: 'b1', windowName: '', rect: RECT, mode: 'occluded' });
    expect(await snapshotBrowserPage('b1')).toBe('data:image/jpeg;base64,AQI=');
    expect(view.visible).toBe(false);
    expect(view.webContents.beginFrameSubscription).toHaveBeenCalledOnce();
    expect(view.webContents.endFrameSubscription).toHaveBeenCalledOnce();
  });

  it('网页要全屏(视频):铺满窗口内容区、叠到最上面(分栏的另一张网页压不着它);退出回到页签那一块', () => {
    const { view } = mount('b1');
    const other = mount('b2').view;
    layoutBrowserPage({ browserId: 'b1', windowName: '', rect: RECT, mode: 'shown' });
    layoutBrowserPage({ browserId: 'b2', windowName: '', rect: { ...RECT, x: 0 }, mode: 'shown' });
    view.webContents.emit('enter-html-full-screen');
    expect(view.bounds).toEqual({ x: 0, y: 0, width: 1200, height: 800 });
    expect(mainWindow.children.at(-1)).toBe(view);
    expect(mainWindow.children).toContain(other);
    view.webContents.emit('leave-html-full-screen');
    expect(view.bounds).toEqual(RECT);
  });

  it('右键菜单的落点:网页左上角在窗口里的位置(全屏时是窗口原点)', () => {
    const { view } = mount('b1');
    layoutBrowserPage({ browserId: 'b1', windowName: '', rect: RECT, mode: 'shown' });
    const placement = state.adopted.at(-1)!.placement;
    expect(placement.window()).toBe(mainWindow);
    expect(placement.origin()).toEqual({ x: 804, y: 81 });
    view.webContents.emit('enter-html-full-screen');
    expect(placement.origin()).toEqual({ x: 0, y: 0 });
  });

  it('单独成窗:挂到名字对得上的那扇窗上', () => {
    const aux = fakeWindow('gugu-aux:7');
    state.windows = [mainWindow, aux];
    const { view } = mount('b1', 'https://example.com', 'gugu-aux:7');
    layoutBrowserPage({ browserId: 'b1', windowName: 'gugu-aux:7', rect: RECT, mode: 'shown' });
    expect(aux.children).toContain(view);
    expect(mainWindow.children).not.toContain(view);
  });
});

describe('#7274 生命周期', () => {
  it('页签挪了位置:先留在所属宿主隐藏、留着;在新位置挂回来接着用原来那张(❌ 重新载入)', async () => {
    vi.useFakeTimers();
    const { view } = mount('b1');
    layoutBrowserPage({ browserId: 'b1', windowName: '', rect: RECT, mode: 'shown' });
    releaseBrowserPage('b1');
    expect(mainWindow.children).toContain(view);
    expect(view.visible).toBe(false);
    vi.advanceTimersByTime(1_000);
    const again = mountBrowserPage({ browserId: 'b1', partition: PARTITION, url: 'https://other.test', windowName: '' });
    expect(again).toMatchObject({ success: true, reused: true });
    expect(state.views).toHaveLength(1);
    await settled(view);
    expect(view.webContents.loaded).toEqual(['https://example.com/']);
    vi.advanceTimersByTime(10_000);
    expect(view.webContents.destroyed).toBe(false);
  });

  it('展示占位卸下时,连接中的执行者保有页面;最后释放时再回收', async () => {
    vi.useFakeTimers();
    const { view } = mount('b1');
    const lease = acquireBrowserPage(view.webContents)!;
    await lease.ready;
    releaseBrowserPage('b1');
    vi.advanceTimersByTime(5_100);
    expect(view.webContents.destroyed).toBe(false);
    lease.dispose();
    expect(view.webContents.destroyed).toBe(true);
  });

  it('卸下后没人再要:过一会儿关掉', () => {
    vi.useFakeTimers();
    const { view } = mount('b1');
    releaseBrowserPage('b1');
    vi.advanceTimersByTime(5_100);
    expect(view.webContents.destroyed).toBe(true);
  });

  it('页签关了:网页当场关掉、从窗口 / 停放窗上摘下;之后的布局请求不再碰它', () => {
    const { view } = mount('b1');
    layoutBrowserPage({ browserId: 'b1', windowName: '', rect: RECT, mode: 'shown' });
    destroyBrowserPage('b1');
    expect(view.webContents.destroyed).toBe(true);
    expect(mainWindow.children).not.toContain(view);
    const parked = mount('b2').view;
    layoutBrowserPage({ browserId: 'b2', windowName: '', rect: RECT, mode: 'background' });
    destroyBrowserPage('b2');
    expect(mainWindow.children).not.toContain(parked);
    expect(layoutBrowserPage({ browserId: 'b1', windowName: '', rect: RECT, mode: 'shown' })).toBe(false);
  });

  it('界面整页重载:这扇窗上的网页一并关掉(❌ 留一块没人管的网页盖在新界面上)', () => {
    const { view } = mount('b1');
    layoutBrowserPage({ browserId: 'b1', windowName: '', rect: RECT, mode: 'shown' });
    mainWindow.webContents.emit('did-start-navigation', { isMainFrame: true, isSameDocument: false });
    expect(view.webContents.destroyed).toBe(true);
  });

  it('单独成窗的那扇关了:网页先放手、留一会儿(页签挪回主窗接着用),没人要就关掉;不创建额外窗口', () => {
    vi.useFakeTimers();
    const aux = fakeWindow('gugu-aux:7');
    state.windows = [mainWindow, aux];
    const kept = mount('b1', 'https://example.com', 'gugu-aux:7').view;
    const dropped = mount('b2', 'https://example.com', 'gugu-aux:7').view;
    layoutBrowserPage({ browserId: 'b1', windowName: 'gugu-aux:7', rect: RECT, mode: 'shown' });
    layoutBrowserPage({ browserId: 'b2', windowName: 'gugu-aux:7', rect: RECT, mode: 'background' });
    aux.destroyed = true;
    aux.emit('closed');
    mountBrowserPage({ browserId: 'b1', partition: PARTITION, url: 'https://example.com', windowName: '' });
    layoutBrowserPage({ browserId: 'b1', windowName: '', rect: RECT, mode: 'shown' });
    vi.advanceTimersByTime(5_100);
    expect(mainWindow.children).toContain(kept);
    expect(kept.webContents.destroyed).toBe(false);
    expect(dropped.webContents.destroyed).toBe(true);
  });

  it('网页自己没了(崩溃回收):不再记着它', () => {
    const { view } = mount('b1');
    view.webContents.close();
    expect(layoutBrowserPage({ browserId: 'b1', windowName: '', rect: RECT, mode: 'shown' })).toBe(false);
  });
});

describe('#7274 网页事件报给页签(带着此刻的导航状态)', () => {
  it('子框架的失败 / 页内跳转不算整页的;console 级别换成原先 webview 的数字', async () => {
    const { view } = mount('b1');
    await settled(view);
    const wc = view.webContents;
    wc.emit('did-fail-load', {}, -105, 'NAME_NOT_RESOLVED', 'https://ads.test/', false);
    wc.emit('did-navigate-in-page', {}, 'https://ads.test/#x', false);
    expect(state.emitted).toHaveLength(0);
    wc.emit('did-fail-load', {}, -105, 'NAME_NOT_RESOLVED', 'https://example.com/', true);
    wc.emit('console-message', { level: 'warning', message: 'm', lineNumber: 3, sourceId: 's' });
    expect(state.emitted.map((e) => [e.type, e.detail])).toEqual([
      ['did-fail-load', { errorCode: -105, errorDescription: 'NAME_NOT_RESOLVED', validatedURL: 'https://example.com/' }],
      ['console-message', { level: 2, message: 'm', line: 3, sourceId: 's' }],
    ]);
    expect(state.emitted[0].state).toMatchObject({ url: 'https://example.com/', canGoBack: false });
  });
});

describe('a page whose renderer dies', () => {
  it('is reported as a failed load of its address, which reloading opens again; a clean exit is not', async () => {
    const { view } = mount('b1');
    await settled(view);
    view.webContents.emit('render-process-gone', {}, { reason: 'clean-exit' });
    expect(state.emitted).toHaveLength(0);
    view.webContents.emit('render-process-gone', {}, { reason: 'crashed' });
    expect(state.emitted.map((e) => [e.type, e.detail])).toEqual([
      ['did-fail-load', { errorCode: -2, errorDescription: 'ERR_PAGE_CRASHED', validatedURL: 'https://example.com/' }],
    ]);
  });
});

describe('window layers', () => {
  it('build tag names are unique and recognizable', () => {
    expect(buildTagWindowName()).not.toBe(buildTagWindowName());
    expect(isBuildTagWindowName(buildTagWindowName())).toBe(true);
    expect(isBuildTagWindowName('gugu-aux:build-tag')).toBe(false);
  });

  it('a window.open that is no layer is not opened as one', () => {
    expect(windowLayerResponse(mainWindow as any, 'about:blank', 'gugu-aux:s1')).toBeNull();
  });
});

describe('the Agent bar over a page: a window layer sized to the bar', () => {
  /** The tab opens the layer with window.open; main puts that content into a layer of the window, never a new window. */
  async function openBadge(frameName: string, host = mainWindow) {
    const { WebContentsView } = await import('electron');
    const guest = new (WebContentsView as unknown as new (options: object) => { webContents: object })({}).webContents;
    state.views.pop();
    const response = windowLayerResponse(host as never, 'about:blank', frameName);
    expect(response).toMatchObject({ action: 'allow' });
    const webPreferences = { sandbox: false, enablePreferredSizeMode: true };
    expect(response!.createWindow({ webContents: guest, webPreferences } as never)).toBe(guest);
    const layer = state.views.at(-1);
    expect(layer.webContents).toBe(guest);
    return layer;
  }
  const PAGE = toDip(RECT, 1);

  it('sits above the page, bottom centre at its own size; hides while the page is covered and comes back', async () => {
    const page = mount('b1').view;
    layoutBrowserPage({ browserId: 'b1', windowName: '', rect: RECT, mode: 'shown' });
    const badge = await openBadge('gugu-agent-badge:1:b1');
    expect(mainWindow.children).toEqual([page, badge]);
    expect(badge.visible).toBe(false);
    badge.webContents.emit('preferred-size-changed', {}, { width: 180.4, height: 40 });
    expect(badge.bounds).toEqual({ x: PAGE.x + Math.round((PAGE.width - 181) / 2), y: PAGE.y + PAGE.height - 40 - 4, width: 181, height: 40 });
    expect(badge.visible).toBe(true);
    layoutBrowserPage({ browserId: 'b1', windowName: '', rect: RECT, mode: 'occluded' });
    expect(badge.visible).toBe(false);
    layoutBrowserPage({ browserId: 'b1', windowName: '', rect: { ...RECT, width: 600 }, mode: 'shown' });
    expect(badge.visible).toBe(true);
    expect(badge.bounds).toMatchObject({ x: PAGE.x + Math.round((600 - 181) / 2) });
    page.webContents.emit('enter-html-full-screen');
    expect(badge.visible).toBe(false);
    expect(mainWindow.webContents.focus).not.toHaveBeenCalled();
  });

  it('one bar per window: a reopened bar replaces the old one; closing by name spares the new one', async () => {
    mount('b3');
    layoutBrowserPage({ browserId: 'b3', windowName: '', rect: RECT, mode: 'shown' });
    const old = await openBadge('gugu-agent-badge:31:b3');
    const fresh = await openBadge('gugu-agent-badge:32:b3');
    expect([old.webContents.destroyed, fresh.webContents.destroyed]).toEqual([true, false]);
    closeAgentBadgeLayers(['gugu-agent-badge:31:b3']);
    expect(fresh.webContents.destroyed).toBe(false);
    closeAgentBadgeLayers(['gugu-agent-badge:32:b3']);
    expect(fresh.webContents.destroyed).toBe(true);
    expect(mainWindow.children).not.toContain(fresh);
  });

  it('closes with its page, and is closed at once when no such page exists', async () => {
    mount('b1');
    layoutBrowserPage({ browserId: 'b1', windowName: '', rect: RECT, mode: 'shown' });
    const badge = await openBadge('gugu-agent-badge:5:b1');
    destroyBrowserPage('b1');
    expect(badge.webContents.destroyed).toBe(true);
    const stray = await openBadge('gugu-agent-badge:9:missing');
    await new Promise((resolve) => setImmediate(resolve));
    expect(stray.webContents.destroyed).toBe(true);
  });

  it('names are unique per open and carry the page they belong to', () => {
    const first = agentBadgeWindowName('b1:tab');
    expect(first).not.toBe(agentBadgeWindowName('b1:tab'));
    expect(agentBadgeOfFrame(first)).toEqual({ browserId: 'b1:tab' });
    expect(agentBadgeOfFrame('gugu-aux:s1')).toBeNull();
  });
});

describe('App-native presentation lease', () => {
  it('measures the current native mount and invalidates on window visibility, zoom, unmount and destruction', async () => {
    const { view } = mount('b1'); await settled(view);
    const changes = vi.fn();
    const off = onBrowserPagePresentation('b1', changes);
    expect(changes).toHaveBeenLastCalledWith(null);
    const appHost = fakeWindow('gugu-aux:app', 1.5); state.windows.push(appHost);
    const lease = leaseBrowserPagePresentation('b1', appHost as any);
    lease.layout({ x: 30, y: 40, width: 300, height: 200 });
    expect(browserPagePresentation('b1')).toMatchObject({ bounds: { x: 145, y: 110, width: 450, height: 300 }, zoomFactor: 1 });
    appHost.getContentBounds = () => ({ x: 500, y: 300, width: 1200, height: 800 }); appHost.emit('move');
    expect(changes).toHaveBeenLastCalledWith(expect.objectContaining({ bounds: { x: 545, y: 360, width: 450, height: 300 } }));
    appHost.visible = false; appHost.emit('hide'); expect(changes).toHaveBeenLastCalledWith(null);
    appHost.visible = true; appHost.emit('show');
    setBrowserPageZoom('b1', 2);
    expect(changes).toHaveBeenLastCalledWith(expect.objectContaining({ zoomFactor: 2 }));
    appHost.minimized = true; appHost.emit('minimize'); expect(changes).toHaveBeenLastCalledWith(null);
    appHost.minimized = false; appHost.emit('restore');
    lease.layout(null); expect(changes).toHaveBeenLastCalledWith(null);
    lease.close(); expect(browserPagePresentation('b1')).toBeNull();
    layoutBrowserPage({ browserId: 'b1', windowName: '', rect: RECT, mode: 'shown' });
    expect(browserPagePresentation('b1')).not.toBeNull();
    destroyBrowserPage('b1'); expect(changes).toHaveBeenLastCalledWith(null);
    const count = changes.mock.calls.length;
    appHost.emit('show'); expect(changes).toHaveBeenCalledTimes(count); off();
  });
  it('draws the page over the App page, whichever of the two was attached to the window first', async () => {
    const { view } = mount('b1'); await settled(view);
    layoutBrowserPage({ browserId: 'b1', windowName: '', rect: RECT, mode: 'background' });
    const appView = {};
    // The page's own tab attached it, the App's page came after, on the same window.
    mainWindow.contentView.addChildView(appView);
    const lease = leaseBrowserPagePresentation('b1', mainWindow as never);
    lease.layout(RECT);
    expect(mainWindow.children).toEqual([appView, view]);
    // Off screen the App's page keeps its order: nothing to show over it.
    mainWindow.contentView.addChildView(appView);
    lease.layout(null);
    expect(mainWindow.children).toEqual([view, appView]);
    lease.layout(RECT);
    expect(mainWindow.children).toEqual([appView, view]);
    lease.close();
  });

  it('leaves another page\'s full screen on top when the App moves the borrowed page', async () => {
    const borrowed = mount('b1').view; await settled(borrowed);
    const video = mount('b2').view; await settled(video);
    layoutBrowserPage({ browserId: 'b2', windowName: '', rect: RECT, mode: 'shown' });
    const lease = leaseBrowserPagePresentation('b1', mainWindow as never);
    lease.layout(RECT);
    video.webContents.emit('enter-html-full-screen');
    lease.layout({ ...RECT, x: 99 });
    expect(mainWindow.children.at(-1)).toBe(video);
    video.webContents.emit('leave-html-full-screen');
    lease.layout(RECT);
    expect(mainWindow.children.at(-1)).toBe(borrowed);
    lease.close();
  });

  it('a page has one view: the App draws it while the App is on screen, its own tab while it is not', async () => {
    const { view } = mount('b1'); await settled(view);
    const tab = (mode: 'shown' | 'background', rect = RECT) => layoutBrowserPage({ browserId: 'b1', windowName: '', rect, mode });
    tab('background');
    const appHost = fakeWindow('gugu-aux:app', 1.5); state.windows.push(appHost);
    const appRect = { x: 30, y: 40, width: 300, height: 200 };
    const inApp = toDip(appRect, 1.5);
    const { placement } = state.adopted.at(-1)!;
    const expectInApp = (visible = true) => {
      expect(appHost.children).toContain(view); expect(mainWindow.children).not.toContain(view);
      expect(view.bounds).toEqual(inApp); expect(view.visible).toBe(visible);
    };
    const expectInTab = (rect = RECT) => {
      expect(mainWindow.children).toContain(view); expect(appHost.children).not.toContain(view);
      expect(view.bounds).toEqual(rect); expect(view.visible).toBe(true);
    };
    const lease = leaseBrowserPagePresentation('b1', appHost as any);
    lease.layout(appRect);
    expectInApp(); expect(placement.drawnInApp()).toBe(true);
    expect(placement.origin()).toEqual({ x: inApp.x, y: inApp.y });
    const updated = { ...RECT, x: 99 };
    tab('background', updated); expectInApp();
    expect(() => leaseBrowserPagePresentation('b1', mainWindow as any)).toThrow('already mounted');

    // The App's tab goes away: hidden with the App until the page's own tab asks for it.
    lease.layout(null); expectInApp(false);
    tab('shown', updated); expectInTab(updated);
    expect(placement.drawnInApp()).toBe(false);
    expect(placement.origin()).toEqual({ x: updated.x, y: updated.y });
    expect(await snapshotBrowserPage('b1')).not.toBeNull();

    // Neither on screen: back with the App, at the App's size, not the one the tab just drew it at.
    tab('background', updated); expectInApp(false);
    tab('shown', updated); expectInTab(updated);

    // Both on screen (two panes): the App that mounted it draws it, and no picture of it is taken for the tab.
    lease.layout(appRect); expectInApp();
    expect(await snapshotBrowserPage('b1')).toBeNull();
    tab('background'); expectInApp();

    lease.layout(null); tab('shown'); expectInTab();
    lease.layout(appRect);
    lease.close(); lease.close();
    expect(placement.drawnInApp()).toBe(false);
    expectInTab();
    expect(view.webContents.loaded).toHaveLength(1);
  });
});
