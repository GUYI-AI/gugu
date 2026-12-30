import { AUX_WINDOW_NAME_PREFIX } from '@shared/aux-window';
import { afterPaint } from '@/lib/platform/afterPaint';
import { installGuestPress } from '@/lib/guest-press';
import { installScrolledDragRegions } from '@/lib/platform/scrolledDragRegions';
import { desktopIpc } from '@/platform/desktopIpc';
import { mirrorDocument, bridgeHotkeys } from '@renderer/lib/aux-document';
import { log } from '@renderer/utils/logger';
import { setAuxLayer } from './aux-layers';
import { auxLeadingReserve } from './aux-window-chrome';
import type { AuxWindow, AuxWindowBounds } from './aux-windows';

/**
 * 单独成窗的那扇窗本身(和装什么无关的那一半):`window.open` 一扇同源空白窗,抄样式、铺好皮肤根和浮层那一层、桥接快捷键。
 * 装什么、什么时候露出来归 aux-window-host。
 *
 * @@@aux-window-spare - 桌面版先备好一扇藏着的(主进程 `show: false`,electron/aux-window.ts):要开窗时直接拿它,
 * 省掉开窗、载入、抄样式那一段(轻窗基线 12-02:Mac 约 45 ms,Windows 约 150 ms 以上),拿走以后再备下一扇。
 * 只备一扇,所有单独成窗(会话、对话、App、页签、看图)共用;网页版的窗是浏览器开的、一开就露着,不备。
 */
type PreparedWindow = { win: Window; name: string; root: HTMLElement; layer: HTMLElement; dispose: () => void };

let nextName = 1;
let spare: PreparedWindow | null = null;
let mounted = false;
const opening = new Set<Window>();

function open(): PreparedWindow | null {
  const name = `${AUX_WINDOW_NAME_PREFIX}${nextName++}`;
  const win = window.open('about:blank', name, 'width=1040,height=760');
  if (!win) return null;
  const doc = win.document;
  const stopMirror = mirrorDocument(document, doc);
  Object.assign(doc.body.style, { margin: '0', height: '100vh', overflow: 'hidden' });
  // A pop-out has no app-drawn title-bar row: on Windows / Linux the system draws its title bar outside the page, on the
  // Mac the traffic lights sit over the tab strip. The main window's --window-titlebar-height (main.tsx, mirrored onto this
  // document's root with the rest of its style) would push every full-window layer here (a sheet, the image viewer) down
  // by a row that is not there (tokens.css @@@window-layer).
  doc.body.style.setProperty('--window-titlebar-height', '0px');
  // Where the Mac's traffic lights sit over the page's first row (0 elsewhere): content that draws its own top row there
  // keeps clear of them (the tab strips use auxLeadingReserve the same way).
  doc.body.style.setProperty('--aux-leading-reserve', `${auxLeadingReserve()}px`);
  // 界面根:和会话页的挂载点同一套皮肤(深浅色、咕咕皮肤的作用域)。
  const skinSource = (window as Window & { __EMDASH_MOUNT__?: HTMLElement }).__EMDASH_MOUNT__ ?? document.querySelector('.gugu-skin');
  const root = doc.createElement('div');
  root.style.cssText = 'position:fixed;inset:0;display:flex;flex-direction:column';
  const layer = doc.createElement('div');
  // App pages of this window's slots (app-view-layer): over the shell, under its popups, as in the main window.
  const pages = doc.createElement('div');
  pages.dataset.slot = 'extension-view-layer';
  // The skin class is copied for its variables only: the skin root paints the page background, this layer is see-through.
  pages.style.cssText = 'position:absolute;inset:0;pointer-events:none;background:transparent';
  const copySkin = () => {
    root.className = skinSource?.className ?? 'gugu-skin';
    layer.className = root.className;
    pages.className = root.className;
  };
  copySkin();
  const skinObserver = new MutationObserver(copySkin);
  if (skinSource) skinObserver.observe(skinSource, { attributes: true, attributeFilter: ['class'] });
  // 菜单、浮层、提示、App 页落在这扇窗里(不然会开在主窗上)。
  doc.body.append(root, pages, layer);
  const stopHotkeys = bridgeHotkeys(doc);
  const stopGuestPress = installGuestPress(win);
  const stopDragRegions = installScrolledDragRegions(doc);
  const stopLayer = setAuxLayer(doc, layer, pages);
  return {
    win,
    name,
    root,
    layer,
    dispose: () => {
      stopHotkeys();
      stopGuestPress();
      stopDragRegions();
      stopLayer();
      skinObserver.disconnect();
      stopMirror();
    },
  };
}

/** 摆到要的大小与位置(主进程按默认大小建,窗口特性里的尺寸会被它盖掉,所以一律建好以后再摆)。 */
export function placeWindow(win: Window, bounds: AuxWindowBounds | undefined, at: AuxWindow['at']): void {
  if (bounds) win.resizeTo(Math.round(bounds.width), Math.round(bounds.height));
  if (bounds?.left !== undefined && bounds.top !== undefined) win.moveTo(Math.round(bounds.left), Math.round(bounds.top));
  else if (at) win.moveTo(Math.round(at.screenX - 120), Math.round(at.screenY - 20));
}

function pooled(): boolean {
  return desktopIpc() !== null;
}

// Both the initial paint and a child's reveal can request a spare. A take before the
// scheduled paint must win, including a second child opening while the first draws.
const refill = afterPaint(() => {
  if (!mounted || opening.size || !pooled() || (spare && !spare.win.closed)) return;
  spare?.dispose();
  spare = open();
  if (!spare) log.warn('[aux-window] the spare window could not be opened');
});

export function finishOpening(win: Window): void {
  if (opening.delete(win) && !opening.size && mounted) refill.schedule();
}

/** 要一扇窗:有备好的就用它,没有就现开一扇。拿走以后备下一扇。 */
export function takeWindow(bounds: AuxWindowBounds | undefined, at: AuxWindow['at']): PreparedWindow | null {
  if (spare?.win.closed) {
    spare.dispose();
    spare = null;
  }
  const taken = spare ?? open();
  spare = null;
  if (taken) {
    placeWindow(taken.win, bounds, at);
    if (pooled()) opening.add(taken.win);
  }
  return taken;
}

/** Schedule after the main page's first paint, never on a guessed startup budget. */
export function warmFirstSpare(): () => void {
  mounted = true;
  if (pooled()) refill.schedule();
  return () => {
    mounted = false;
    refill.cancel();
    spare?.dispose();
    if (spare && !spare.win.closed) spare.win.close();
    spare = null;
  };
}
