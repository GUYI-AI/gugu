import { isElementVisible } from '@/lib/elementVisibility'
/**
 * #7274 页签里的网页是画在界面**之上**的独立 view(browser-page-views.ts):咕咕自己的菜单、弹窗、提示、拖拽落点
 * 压到网页那一块上时,z-index 再高也盖不住它。所以页面一变(@@@occlusion-watch)页签就看一眼「网页那一块上面有没有别的东西」,
 * 有就报 `occluded`:网页收起、占位换成一张截图,浮层照常画在上面。同 VS Code 内置浏览器的做法。
 *
 * 两种看法,缺一不可:
 * - **采样**:在那一块上撒一张网格,每个点问 `elementsFromPoint` —— 占位在那一点上、却不在最上面,就是被盖住了。
 *   能看见界面里一切点得着的东西(起始页、加载失败页、远端提问卡片、菜单、弹窗…),不必一个个登记。
 * - **按选择器量**:点不着的(`pointer-events: none` 的提示、toast 外框、拖拽落点预览)采样看不见,
 *   按它们的标记量一遍外框。
 * 拖拽进行中(页签 / 分栏 / 文件,`data-gugu-dragging`)一律让开:落点提示就画在网页那一块上。
 */

export type PageRect = { left: number; top: number; width: number; height: number };

/** 点不着、采样看不见的那几类浮层(Base UI 的弹层内容、toast、看图、拖拽落点预览),外加显式登记的。 */
const PAGE_OCCLUDER_SELECTOR = [
  ...[
    'dropdown-menu-content',
    'dropdown-menu-sub-content',
    'popover-content',
    'select-content',
    'combobox-content',
    'tooltip-content',
    'preview-card-content',
    'dialog-overlay',
    'dialog-content',
    'sheet-overlay',
    'sheet-content',
  ].map((slot) => `[data-slot="${slot}"]`),
  '[role="tooltip"]',
  '[data-sonner-toast]',
  '.pswp',
  '[data-pane-edge-preview]',
  '[data-occludes-browser-page]',
].join(', ');

/**
 * Overlay popups of the shared desktop wrappers (components/ui Popover, Dialog, Tooltip): they only wake a look
 * (@@@occlusion-watch), and whether they cover the page is the hit test's. ❌ counting them as covering by their box: a
 * Sheet's own shell and backdrop lie under the App page it holds.
 */
const PAGE_WAKE_SELECTOR = [PAGE_OCCLUDER_SELECTOR,
  ...['popover-popup', 'dialog-popup', 'dialog-backdrop', 'tooltip-popup'].map((slot) => `[data-slot="${slot}"]`)].join(', ');

/** 选择器里用到的属性:它们在已有元素上被打上 / 改掉,那个元素也要进集合。 */
const OCCLUDER_ATTRIBUTES = ['data-slot', 'role', 'data-sonner-toast', 'data-occludes-browser-page', 'data-pane-edge-preview'];

/**
 * @@@occluder-set 文档里此刻带浮层标记的元素。❌ 每次检测都按选择器扫整个文档:页签每帧(跟随移动)和页面每变一次都要问,
 * 长对话挂着十万级节点时一次扫描就是几十毫秒。这里只在第一次扫一遍,之后由
 * MutationObserver 只看新加进来的子树、被改了标记的元素。代价跟 DOM 的变化量走,不跟文档大小走。
 * 拆掉的、不再匹配的,观察者每批变化后就剔掉;读的时候只滤掉、不剔(读可能赶在这批变化的回调之前,剔了观察者就报不出「浮层走了」)。❌ 只在读的时候剔:
 * 集合只在有网页页签在屏上时才被读,没人读时它就成了唯一还拿着这些浮层的东西 —— 每开关一次看图、每个提示框、菜单、
 * 弹窗都连着整棵子树和上面的监听留下来。
 */
const occluderSets = new WeakMap<Document, Set<Element>>();
/** Told when a marked overlay comes or goes, wherever in the document it is hung (@@@occlusion-watch). */
const occluderListeners = new WeakMap<Document, Set<() => void>>();
function trackedOccluders(doc: Document): Element[] {
  let set = occluderSets.get(doc);
  if (!set) {
    const tracked = new Set<Element>(doc.querySelectorAll(PAGE_WAKE_SELECTOR));
    const track = (element: Element) => {
      if (tracked.has(element)) return false;
      tracked.add(element);
      return true;
    };
    new MutationObserver((records) => {
      let changed = false;
      for (const record of records) {
        if (record.type === 'attributes') {
          if ((record.target as Element).matches(PAGE_WAKE_SELECTOR)) changed = track(record.target as Element) || changed;
          continue;
        }
        for (const node of record.addedNodes) {
          if (node.nodeType !== Node.ELEMENT_NODE) continue;
          const element = node as Element;
          if (element.matches(PAGE_WAKE_SELECTOR)) changed = track(element) || changed;
          for (const inner of element.querySelectorAll(PAGE_WAKE_SELECTOR)) changed = track(inner) || changed;
        }
      }
      changed = dropStale(tracked) || changed;
      if (changed) for (const listener of occluderListeners.get(doc) ?? []) listener();
    }).observe(doc, { subtree: true, childList: true, attributes: true, attributeFilter: OCCLUDER_ATTRIBUTES });
    occluderSets.set(doc, tracked);
    set = tracked;
  }
  // Filter, ❌ prune: the observer prunes and tells @@@occlusion-watch that an overlay went; a read that pruned first would
  // leave it nothing to announce (a deep close then waited out BUSY_CHECK_MS).
  return [...set].filter(isLiveOccluder);
}
const isLiveOccluder = (element: Element) => element.isConnected && element.matches(PAGE_WAKE_SELECTOR);
function dropStale(set: Set<Element>): boolean {
  let dropped = false;
  for (const element of set) {
    if (isLiveOccluder(element)) continue;
    set.delete(element);
    dropped = true;
  }
  return dropped;
}

/** 分栏拖动条(见 isBrowserPageOccluded 的采样那段)。 */
const RESIZE_HANDLE_SELECTOR = '[role="separator"]';

/** 网页那一块上撒的采样点:内部 cols × rows 的网格,外加四个角(各往里收 `inset`,避开边线上的分隔条)。 */
function occlusionSamplePoints(rect: PageRect, cols = 5, rows = 4, inset = 3): Array<[number, number]> {
  if (rect.width <= inset * 2 || rect.height <= inset * 2) return [];
  const points: Array<[number, number]> = [];
  for (let col = 0; col < cols; col++) {
    for (let row = 0; row < rows; row++) {
      points.push([rect.left + (rect.width * (col + 0.5)) / cols, rect.top + (rect.height * (row + 0.5)) / rows]);
    }
  }
  const right = rect.left + rect.width - inset;
  const bottom = rect.top + rect.height - inset;
  points.push([rect.left + inset, rect.top + inset], [right, rect.top + inset], [rect.left + inset, bottom], [right, bottom]);
  return points;
}

function rectsOverlap(a: PageRect, b: { left: number; top: number; right: number; bottom: number }): boolean {
  return b.right > a.left && b.left < a.left + a.width && b.bottom > a.top && b.top < a.top + a.height;
}

/**
 * @@@scroll-look — whether a scroll is worth a hit test of the page: a drag is on, the page was covered (a scroll may
 * have taken that away), or a marked overlay (@@@occluder-set) lies over `rect` (it may have scrolled under one, or one
 * scrolled over it). Otherwise the last look is kept: a scroll beside the page (an agent streaming), or one moving it
 * with nothing marked around, costs a few boxes read and a point per marked overlay meeting it, ❌ 24 hit-test points
 * per scroll (#5644 A/B: renderer main thread 149 → 319 ms/s while a scroll moved the page). Anything unmarked a scroll
 * brings over it is @@@occlusion-watch's, at most BUSY_CHECK_MS later.
 */
export function mayBeCovered(placeholder: HTMLElement, rect: PageRect, wasOccluded: boolean): boolean {
  const doc = placeholder.ownerDocument;
  if (wasOccluded || doc.documentElement.hasAttribute('data-gugu-dragging')) return true;
  for (const element of trackedOccluders(doc)) {
    if (placeholder.contains(element) || element.contains(placeholder)) continue;
    const box = element.getBoundingClientRect();
    if (box.width <= 0 || box.height <= 0 || !rectsOverlap(rect, box) || !isElementVisible(element, { opacity: true })) continue;
    // Drawn under the page where they meet (a Sheet's own backdrop under the App page it holds) it covers nothing: one
    // point in the middle of where they meet says so, ❌ the 24 a look takes on every scroll. Above the page there, or
    // not hit-testable (pointer-events: none), it may cover it.
    const left = Math.max(rect.left, box.left), top = Math.max(rect.top, box.top);
    const stack = doc.elementsFromPoint(
      (left + Math.min(rect.left + rect.width, box.right)) / 2, (top + Math.min(rect.top + rect.height, box.bottom)) / 2);
    const page = stack.indexOf(placeholder);
    if (page >= 0 && stack.indexOf(element) > page) continue;
    return true;
  }
  return false;
}

/** 网页那一块此刻被界面里的什么东西盖着(见文件头)。`placeholder` 是页签里那块占位。 */
export function isBrowserPageOccluded(placeholder: HTMLElement, rect: PageRect): boolean {
  const doc = placeholder.ownerDocument;
  if (doc.documentElement.hasAttribute('data-gugu-dragging')) return true;
  for (const [x, y] of occlusionSamplePoints(rect)) {
    // 只问占位自己画得到的点:圆角裁掉的角上,命中的是它背后的东西(外层容器、并排的另一层页面),不是盖在它上面的浮层。
    const stack = doc.elementsFromPoint(x, y);
    if (stack.indexOf(placeholder) <= 0) continue;
    // 分栏的拖动条:看得见的只是边上一根线,两侧各伸出几像素看不见的「好抓」区,伸进网页那一块不算盖着。
    if (stack[0].closest(RESIZE_HANDLE_SELECTOR)) continue;
    return true;
  }
  for (const element of trackedOccluders(doc)) {
    if (!element.matches(PAGE_OCCLUDER_SELECTOR)) continue;
    // 自己里面的、以及把自己装在里面的(页签所在的那一层)都不算盖着。
    if (placeholder.contains(element) || element.contains(placeholder)) continue;
    const box = element.getBoundingClientRect();
    if (box.width <= 0 || box.height <= 0 || !rectsOverlap(rect, box)) continue;
    if (!isElementVisible(element, { opacity: true })) continue;
    return true;
  }
  return false;
}

/**
 * Events after which the page may be painted differently with no DOM change: a style settled, the pointer or focus moved,
 * something scrolled (followBox only answers for a scroll that moved its own box).
 */
const RESTYLED_BY = ['transitionend', 'animationend', 'pointerover', 'pointerout', 'focusin', 'focusout', 'scroll'] as const;

/** Under a stream of changes (an agent writing into the chat beside the page), at most one look per this long. */
const BUSY_CHECK_MS = 250;

type OcclusionWatch = { views: Map<() => void, HTMLElement>; frame: number; timer: number; lastRun: number; stop: () => void };
const occlusionWatches = new WeakMap<Document, OcclusionWatch>();

/**
 * @@@occlusion-watch — when to look again whether something of the page came over a native view (a browser tab's page,
 * an App's page): one watcher per document, shared by every such view while it is on screen, and none at all while no
 * view is. ❌ a timer per view: on the Air (12-14) one 250 ms timer per on-screen view cost the idle renderer 42 ms/s
 * (24 hit tests each), while the page changed five times in 30 s.
 *
 * What can come over a view changes the page: an element added or removed or re-marked anywhere (menus, dialogs, toasts,
 * a start page, a drag), or a style that ends its transition or animation (an overlay that only restyles itself). What
 * paints an overlay with no change to the page at all is the pointer or focus moving (`:hover`, `:focus-within`): those
 * events are the change for it. ❌ a slow safety timer beside them: a second path, and the idle cost this replaced.
 * The first change after a quiet spell is looked at in the next frame; under a stream of changes, once per
 * BUSY_CHECK_MS. What is urgent is looked at in the next frame regardless: something hung on `body`, a marked overlay
 * (@@@occluder-set) coming or going at any depth — a menu closing inside its portal must give the page back at once, not up
 * to BUSY_CHECK_MS later —, a drag starting or ending, or the view's own layer gaining or losing a child (its start page).
 * ❌ any change inside a container right under `body`: the chat's hidden measuring box lives there and is written on every
 * streamed block (12-14: looks down to 40 ms apart while an agent wrote); overlays are the marked ones — every overlay
 * wrapper in components/ui marks its popup (PAGE_WAKE_SELECTOR).
 * Moving with its slot, scroll and resize are the caller's (followBox).
 */
export function watchPageOcclusion(placeholder: HTMLElement, check: () => void): () => void {
  const doc = placeholder.ownerDocument;
  const win = doc.defaultView!;
  let watch = occlusionWatches.get(doc);
  if (!watch) {
    const w: OcclusionWatch = { views: new Map(), frame: 0, timer: 0, lastRun: -Infinity, stop: () => {} };
    const run = () => {
      w.frame = 0;
      w.lastRun = win.performance.now();
      for (const look of [...w.views.keys()]) look();
    };
    const soon = () => { if (!w.frame) w.frame = win.requestAnimationFrame(run); };
    const schedule = (urgent: boolean) => {
      if (w.frame) return;
      const wait = w.lastRun + BUSY_CHECK_MS - win.performance.now();
      if (urgent || wait <= 0) {
        win.clearTimeout(w.timer);
        w.timer = 0;
        soon();
      } else if (!w.timer) {
        w.timer = win.setTimeout(() => { w.timer = 0; soon(); }, wait);
      }
    };
    const urgent = (record: MutationRecord) => record.type === 'childList'
      ? record.target === doc.body || [...w.views.values()].some((view) => view.parentNode === record.target)
      : record.attributeName === 'data-gugu-dragging';
    const observer = new MutationObserver((records) => schedule(records.some(urgent)));
    observer.observe(doc.documentElement, { subtree: true, childList: true, attributes: true });
    const overlay = () => schedule(true);
    trackedOccluders(doc);
    const listeners = occluderListeners.get(doc) ?? new Set<() => void>();
    occluderListeners.set(doc, listeners);
    listeners.add(overlay);
    const ended = () => schedule(false);
    for (const type of RESTYLED_BY) doc.addEventListener(type, ended, true);
    w.stop = () => {
      observer.disconnect();
      listeners.delete(overlay);
      for (const type of RESTYLED_BY) doc.removeEventListener(type, ended, true);
      if (w.frame) win.cancelAnimationFrame(w.frame);
      win.clearTimeout(w.timer);
    };
    occlusionWatches.set(doc, w);
    watch = w;
  }
  const own = watch;
  own.views.set(check, placeholder);
  return () => {
    own.views.delete(check);
    if (own.views.size > 0) return;
    own.stop();
    occlusionWatches.delete(doc);
  };
}
