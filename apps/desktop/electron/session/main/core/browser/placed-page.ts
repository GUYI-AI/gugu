import { BrowserWindow, type NativeImage, type WebContents, type WebContentsView } from 'electron';
import { getMainWindow } from '@main/app/window';
import { AUX_WINDOW_NAME_PREFIX } from '@shared/aux-window';
import type { BrowserPageMode } from '@shared/events/browserEvents';
import { raiseWindowLayers } from '../../../../foundation/window-layers';
import { BrowserPageRuntime } from './browser-page-runtime';

export type Rect = { x: number; y: number; width: number; height: number };

/** Something other than its placeholder that is drawing the page for now. */
export type Takeover = { host: BrowserWindow; rect: Rect | null; visible: boolean };

/** What the page's owner does as the page is placed; how it is placed is all PlacedPage's. */
export type PlacedPageOwner = {
  takeover?(): Takeover | null;
  /** Placed on a window just now. */
  placed?(): void;
  /** Its window moved, resized, showed or hid. */
  windowChanged?(): void;
  /** It is in another window than before, or in none. */
  hostChanged?(): void;
  /** Its window closed (it is in none now). */
  windowClosed?(): void;
  /** Its placeholder is gone, nobody took it back and nothing is using it: close it. */
  unwanted(): void;
};

/** 占位卸下(页签挪去别的窗、分栏重排)后,网页留这么久等它在新位置挂回来 —— 挪动 ❌ 重新载入网页。 */
const RELEASE_GRACE_MS = 5_000;

const placedPages = new Set<PlacedPage>();
const hostsWired = new WeakSet<BrowserWindow>();

export function resolveBrowserHostWindow(windowName: string): BrowserWindow | null {
  if (!windowName.startsWith(AUX_WINDOW_NAME_PREFIX)) return getMainWindow();
  return (
    BrowserWindow.getAllWindows().find((window) => !window.isDestroyed() && window.webContents.mainFrame.name === windowName) ??
    null
  );
}

export function wireHost(host: BrowserWindow): void {
  if (hostsWired.has(host)) return;
  hostsWired.add(host);
  const on = () => [...placedPages].filter((page) => page.runtime.host === host);
  const reposition = () => { for (const page of on()) page.owner.windowChanged?.(); };
  host.on('move', reposition);
  host.on('resize', reposition);
  host.on('show', reposition);
  host.on('hide', reposition);
  host.on('minimize', reposition);
  host.on('restore', reposition);
  // 窗关了(单独成窗的那扇被关掉):上面的网页先放手、留一会儿 —— 页签挪回别的窗会接着用;没人要就关掉。
  host.on('closed', () => {
    for (const page of on()) {
      page.runtime.moveTo(null);
      page.owner.windowClosed?.();
      page.release();
    }
  });
  // 界面整页重载 / 换页:画在上面的那些网页没了主人 —— 一并关掉,❌ 留一块没人管的网页盖在新界面上。
  host.webContents.on('did-start-navigation', (event) => {
    if (!event.isMainFrame || event.isSameDocument) return;
    for (const page of on()) page.owner.unwanted();
  });
}

function contentRect(host: BrowserWindow): Rect {
  const [width, height] = host.getContentSize();
  return { x: 0, y: 0, width, height };
}

const hasSize = (rect: Rect | null): rect is Rect => !!rect && rect.width > 0 && rect.height > 0;

export function toDip(rect: Rect, zoom: number): Rect {
  const x = Math.round(rect.x * zoom);
  const y = Math.round(rect.y * zoom);
  return {
    x,
    y,
    width: Math.max(0, Math.round((rect.x + rect.width) * zoom) - x),
    height: Math.max(0, Math.round((rect.y + rect.height) * zoom) - y),
  };
}

/**
 * A page the main process holds in a `WebContentsView` and draws where its placeholder in a Gugu window says
 * (renderer: page-placeholder.ts). The view is in the placeholder's window, at its box, while that is shown; hidden
 * in that window otherwise; kept a while when the placeholder goes, for the next one to take.
 */
export class PlacedPage {
  readonly webContents: WebContents;
  readonly runtime: BrowserPageRuntime;
  /** 占位所在那扇窗的名字:主窗是空串,单独成窗的那几扇是 `gugu-aux:<id>`。 */
  windowName: string;
  /** 占位量来的位置(那扇窗内容区的 DIP)。 */
  rect: Rect | null = null;
  mode: BrowserPageMode = 'background';
  fullscreen = false;
  private releaseTimer: ReturnType<typeof setTimeout> | null = null;
  private releaseExpired = false;

  constructor(readonly view: WebContentsView, windowName: string, readonly owner: PlacedPageOwner) {
    this.windowName = windowName;
    view.setBackgroundColor('#ffffff');
    this.webContents = view.webContents;
    this.runtime = new BrowserPageRuntime(view, () => { if (this.releaseExpired) this.owner.unwanted(); });
  }

  /** Begin placing it: its owner is ready to hear where it goes. */
  start(): void {
    placedPages.add(this);
    // 网页要全屏(视频):view 铺满整个窗口内容区,退出时回到占位那一块。
    this.webContents.on('enter-html-full-screen', () => {
      this.fullscreen = true;
      this.apply();
      // 叠到最上面:分栏时别的网页 view 不能压着它。
      this.raise();
    });
    this.webContents.on('leave-html-full-screen', () => {
      this.fullscreen = false;
      this.apply();
    });
    this.webContents.once('destroyed', () => this.forget());
    this.apply();
  }

  /** 叠到这扇窗别的网页 view 上面(再挂一次就到最上层),窗口自己的那几层仍在它上面。 */
  raise(): void {
    const host = this.runtime.host;
    if (!host || host.isDestroyed()) return;
    // 这扇窗里别的网页正全屏:它铺满整扇窗,❌ 压到它上面。
    if (!this.fullscreen && [...placedPages].some((page) => page.fullscreen && page.runtime.host === host)) return;
    this.runtime.raise();
    raiseWindowLayers(host);
  }

  private takeover(): Takeover | null {
    return this.owner.takeover?.() ?? null;
  }

  shown(): boolean {
    const takeover = this.takeover();
    if (takeover) return takeover.visible;
    return this.fullscreen || (this.mode === 'shown' && hasSize(this.rect));
  }

  /** 人此刻看得见这张网页:挂在窗口上、那扇窗露着。 */
  onScreen(): boolean {
    const host = this.runtime.host;
    return this.shown() && !!host && !host.isDestroyed() && host.isVisible() && !host.isMinimized();
  }

  /** 谁画这张网页,view 就在谁的窗上、按谁给的那一块摆。 */
  apply(): void {
    if (this.webContents.isDestroyed()) return;
    const takeover = this.takeover();
    const wanted = takeover ? takeover.host : resolveBrowserHostWindow(this.windowName);
    const host = wanted && !wanted.isDestroyed() ? wanted : null;
    const moved = this.runtime.host !== host;
    if (moved) {
      this.runtime.moveTo(host);
      if (host) {
        wireHost(host);
        raiseWindowLayers(host);
      }
      // 换了窗:旧窗里的那几层收着,由旧窗那边按名字关;新窗那边会在新窗里开 ——
      // ❌ 这里关:挪窗时两边的布局请求会来回交错几下,关了就把新窗刚开的也关了。
    }
    if (host) {
      if (takeover) this.runtime.layout(takeover.rect, takeover.visible);
      // 先定大小再挂上去:挂上的那一帧就在新位置。
      else this.runtime.layout(this.fullscreen ? contentRect(host) : hasSize(this.rect) ? this.rect : null, this.shown());
      this.owner.placed?.();
    }
    if (moved) this.owner.hostChanged?.();
  }

  moveToWindow(windowName: string): void {
    this.windowName = windowName;
    this.apply();
  }

  /**
   * 占位量到的位置与样子。`rect` 是占位在那扇窗视口里的 CSS 像素,这里乘上界面自己的缩放换成窗口内容区的 DIP。
   */
  layout(windowName: string, rect: Rect | null, mode: BrowserPageMode): void {
    if (windowName !== this.windowName) this.moveToWindow(windowName);
    const host = resolveBrowserHostWindow(windowName);
    const zoom = host && !host.isDestroyed() ? host.webContents.getZoomFactor() : 1;
    this.rect = rect ? toDip(rect, zoom) : null;
    this.mode = mode;
    this.apply();
  }

  /** A page no placeholder has measured yet gets its window's size, so that it has a real viewport. */
  fillWindow(): void {
    if (!this.runtime.host || this.rect) return;
    this.rect = contentRect(this.runtime.host);
    this.apply();
  }

  /** A placeholder (or an agent) takes it back: it is no longer on its way out. */
  keep(): void {
    if (this.releaseTimer) clearTimeout(this.releaseTimer);
    this.releaseTimer = null;
    this.releaseExpired = false;
  }

  /** 占位卸下了:网页在所属宿主隐藏,等新占位接回;无人接回则释放。 */
  release(): void {
    this.mode = 'background';
    this.apply();
    if (this.releaseTimer) clearTimeout(this.releaseTimer);
    this.releaseTimer = setTimeout(() => {
      this.releaseTimer = null;
      this.releaseExpired = true;
      if (!this.runtime.inUse) this.owner.unwanted();
    }, RELEASE_GRACE_MS);
  }

  /** It is not being placed any more (closed, or gone by itself). */
  forget(): void {
    placedPages.delete(this);
    if (this.releaseTimer) clearTimeout(this.releaseTimer);
    this.releaseTimer = null;
  }

  close(): void {
    this.forget();
    this.runtime.close();
  }

  /** 网页此刻的样子(JPEG data URL):占位被浮层盖住时换上这张。 */
  async snapshot(): Promise<string | null> {
    // 从没摆好过的网页(视口 0×0)截不出图,Chromium 会一直等。别处画着的时候是那一块的大小,不是占位的图。
    if (this.takeover() || !this.runtime.host || !this.rect) return null;
    try {
      const { width, height } = this.view.getBounds();
      const shaped = (image: NativeImage) => !image.isEmpty() && Math.abs(image.getAspectRatio() - width / height) <= 0.02;
      let image = await this.runtime.snapshot();
      // a view just resized can hand back its last frame, at the old shape: the one after it is this page
      if (!shaped(image)) image = await this.runtime.snapshot();
      if (this.webContents.isDestroyed() || !shaped(image)) return null;
      return `data:image/jpeg;base64,${image.toJPEG(85).toString('base64')}`;
    } catch {
      return null;
    }
  }
}

/**
 * 要当面问人一句(如选哪把通行密钥)时,这一页此刻挂在哪扇人看得见的窗上:挂在窗上、那扇窗露着且没最小化才算。
 * 隐藏着、窗收进托盘或最小化 ⇒ null —— 调用方据此不问,❌ 为了问一句把窗抢到前面(会打断人在别处打字)。
 * 不是这样摆着的网页 ⇒ undefined,由调用方自己认;❌ 和 null 混成一个值 —— 隐藏着的网页
 * 再去按「谁拥有它」找窗,就会把对话框挂到一扇看不见这页的窗上。
 */
export function visibleHostOfPage(contents: WebContents): BrowserWindow | null | undefined {
  for (const page of placedPages) {
    if (page.webContents === contents) return page.onScreen() ? page.runtime.host : null;
  }
  return undefined;
}

/** 界面要把焦点拿回自己身上:先把窗口焦点交回界面那一层(网页这个独立 view 拿着焦点时,界面的 focus() 挪不动)。 */
export function focusBrowserHost(windowName: string): boolean {
  const host = resolveBrowserHostWindow(windowName);
  if (!host || host.isDestroyed()) return false;
  host.webContents.focus();
  return true;
}
