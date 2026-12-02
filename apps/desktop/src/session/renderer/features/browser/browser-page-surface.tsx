import { useEffect, useLayoutEffect, useRef, type MutableRefObject } from 'react';
import { rendererLogger } from '@/lib/log';
import { events, rpc } from '@renderer/lib/ipc';
import { browserPageEventChannel, type BrowserPageMode } from '@shared/events/browserEvents';
import { forgetPageFocus, guardHostFocus, notePageFocus } from './browser-host-focus';
import { BrowserPageHandle } from './browser-page-handle';
import { isBrowserPageOccluded, type PageRect } from './browser-page-occlusion';
import { clippedElementBox, isElementVisible } from '@/lib/elementVisibility';
import { followBox } from '@renderer/lib/layout/follow-box';

const surfaceLog = rendererLogger('browser/page-surface');

/** 跟着挪的那一串量里,最多多久看一眼网页那一块上有没有浮层(见 browser-page-occlusion.ts)。 */
const OCCLUSION_CHECK_MS = 100;
/**
 * 页签在屏上时每隔这么久量一次:没挂到 body 上、也没换掉占位旁边那一层的浮层(采样才看得见),要靠它看到;
 * 窗口被挡住、锁屏时界面不再出帧,观察器也跟着停,agent 这时候也可能在操作这张网页,网页得有正确的大小。
 */
const SAMPLE_MS = 250;
/** 浮层压上来时先换上一张网页截图,最多等它这么久。 */
const SNAPSHOT_WAIT_MS = 250;
/** The size a picture of the page is of: the one it was taken at, or the one its box has now. */
const sizeOf = (element: HTMLElement) => `${element.offsetWidth},${element.offsetHeight}`;

const PICTURE_ON = ['did-stop-loading', 'input-idle', 'blur'] as const;

function createPageSnapshot(
  element: HTMLElement,
  win: Window,
  browserId: string,
  takenAt: MutableRefObject<string>,
  isDisposed: () => boolean,
) {
  let snapshotToken = 0;
  let pendingSnapshotReport: (() => void) | null = null;
  const show = async (thenReport: (() => void) | null) => {
    const token = ++snapshotToken;
    if (thenReport) pendingSnapshotReport = thenReport;
    // 截图等不来(网页正卡着、渲染进程刚换)也只等这么久:浮层不能一直被网页压着。
    // 超时只放行浮层;截图晚到时仍然显示,不能把迟到的真实画面丢掉。
    let timer = 0;
    const timeout = new Promise<void>((resolve) => { timer = win.setTimeout(resolve, SNAPSHOT_WAIT_MS); });
    takenAt.current = sizeOf(element); // asked for on screen: what comes is of the page at this size
    const capture = rpc.browser.snapshotPage(browserId).then(({ dataUrl }) => {
      if (isDisposed() || token !== snapshotToken || !dataUrl) return;
      element.style.backgroundImage = `url("${dataUrl}")`;
    }).catch((error: unknown) => {
      if (!isDisposed()) surfaceLog.error({ browserId, error }, 'the browser page snapshot could not be captured');
    });
    await Promise.race([capture, timeout]);
    win.clearTimeout(timer);
    if (isDisposed() || token !== snapshotToken) return;
    const notify = pendingSnapshotReport;
    pendingSnapshotReport = null;
    notify?.();
  };

  const invalidate = () => {
    snapshotToken += 1;
    pendingSnapshotReport = null;
  };
  return { show, invalidate };
}

type PageOcclusion = { checkedAt: number; covered: boolean };

function readPageLayout(element: HTMLElement, win: Window, visible: boolean, covered: boolean, occlusion: PageOcclusion) {
  const now = win.performance.now();
  const box = element.getBoundingClientRect();
  const rect: PageRect = { left: box.left, top: box.top, width: box.width, height: box.height };
  const onScreen =
    visible &&
    rect.width > 0 &&
    rect.height > 0 &&
    box.right > 0 && // a cell at nothing is moved out of the window
    isElementVisible(element, { opacity: true });
  if (onScreen && (covered || now - occlusion.checkedAt >= OCCLUSION_CHECK_MS)) {
    occlusion.checkedAt = now;
    occlusion.covered = covered || isBrowserPageOccluded(element, rect);
  }
  // A native view takes no opacity: in a cell fading on its track (a sheet: its content keeps its size) it is its
  // picture.
  const riding = onScreen && clippedElementBox(element, rect).opacity < 1;
  const mode: BrowserPageMode = !onScreen ? 'background' : occlusion.covered || riding ? 'occluded' : 'shown';
  const key = `${mode}:${Math.round(rect.left)},${Math.round(rect.top)},${Math.round(rect.width)},${Math.round(rect.height)}`;
  return { mode, rect, key, riding };
}

function requestOcclusionPicture(
  report: () => Promise<unknown>,
  snapshots: ReturnType<typeof createPageSnapshot>,
  isCurrent: () => boolean,
  wasShown: boolean,
): void {
  if (wasShown) {
    // 先截一张、换上,再让网页收起 —— 收起在前,浮层压着的那块会白一下。
    void snapshots.show(() => { if (isCurrent()) void report(); });
  } else {
    // 从没露过面的网页还没有尺寸:先摆好停放视图,再截图,否则主进程只能返回空图。
    void report().then(() => { if (isCurrent()) void snapshots.show(null); });
  }
}

function createPageLayoutReporter({
  element, win, browserId, windowName, takenAt, snapshots, isMounted, isVisible, isCovered,
}: {
  element: HTMLElement;
  win: Window;
  browserId: string;
  windowName: string;
  takenAt: MutableRefObject<string>;
  snapshots: ReturnType<typeof createPageSnapshot>;
  isMounted: () => boolean;
  isVisible: () => boolean;
  isCovered: () => boolean;
}) {
  let lastSent = '';
  const occlusion: PageOcclusion = { checkedAt: -Infinity, covered: false };
  const report = (mode: BrowserPageMode, rect: PageRect | null) =>
    rpc.browser.layoutPage({
      browserId,
      windowName,
      mode,
      rect: rect ? { x: rect.left, y: rect.top, width: rect.width, height: rect.height } : null,
    });

  // @@@page-picture — the placeholder keeps the page's last picture under the native view (one per mounted page,
  // taken again in place while the page rests): when the view cannot be shown as its box is, the picture is there, in
  // the box.
  const takePicture = () => { if (!lastSent.startsWith('background:') && lastSent) void snapshots.show(null); };

  const tick = () => {
    if (!isMounted()) return;
    const { mode, rect, key, riding } = readPageLayout(element, win, isVisible(), isCovered(), occlusion);
    if (key !== lastSent) {
      // 初次挂载或从后台回来也可能已经有浮层:每次进入遮挡态都先换上截图,不能留下纯白占位。
      const enteringOcclusion = mode === 'occluded' && !lastSent.startsWith('occluded:');
      // fading at another size than its picture's: not this page (as when its tab comes back, below). Under the view
      // and under a drag it stays, filling the box, till the next is taken at rest.
      if (riding && takenAt.current !== sizeOf(element)) element.style.backgroundImage = '';
      const wasShown = lastSent.startsWith('shown:');
      lastSent = key;
      if (enteringOcclusion && !(riding && element.style.backgroundImage)) {
        requestOcclusionPicture(() => report(mode, rect), snapshots, () => lastSent === key, wasShown);
      } else {
        if (mode !== 'occluded') snapshots.invalidate();
        void report(mode, rect);
        if (mode === 'shown' && !wasShown) takePicture();
      }
    } else if (mode === 'shown' && takenAt.current !== sizeOf(element)) {
      takePicture(); // at rest at a size it has no picture of
    }
  };

  const recheck = () => {
    occlusion.checkedAt = -Infinity;
    tick();
  };
  return { tick, takePicture, recheck };
}

function useVisibleBrowserPage(
  visible: boolean,
  ref: MutableRefObject<HTMLDivElement | null>,
  visibleRef: MutableRefObject<boolean>,
  tickRef: MutableRefObject<(() => void) | null>,
  takenAt: MutableRefObject<string>,
): void {
  // 切走这个页签:画之前就报,原生视图和换上来的那一帧一起撤(❌ 多留一帧)。
  // 切到:等这一帧画完再报 —— 原生视图先于新布局上屏会盖住旁边还没让开的格子,这一帧占位上是它的画面。
  // 只在屏上时跟着占位、按 SAMPLE_MS 量,后台页签什么都不跑。
  useLayoutEffect(() => {
    const win = ref.current?.ownerDocument.defaultView;
    if (!visible || !win) return void tickRef.current?.();
    // its pane was resized while it was away: that picture is not this page
    if (takenAt.current !== sizeOf(ref.current!)) ref.current!.style.backgroundImage = '';
    let frame = win.requestAnimationFrame(() => {
      frame = win.requestAnimationFrame(() => { visibleRef.current = true; tickRef.current?.(); });
    });
    const timer = win.setInterval(() => tickRef.current?.(), SAMPLE_MS);
    const stopFollowing = followBox(ref.current!, () => tickRef.current?.());
    return () => { win.cancelAnimationFrame(frame); win.clearInterval(timer); stopFollowing(); };
  }, [visible, ref, visibleRef, tickRef, takenAt]);
}

/**
 * #7274 页签里网页那一块:界面里只是一块占位,网页本身是主进程持有的 WebContentsView,摆在这一块的位置上
 * (browser-page-views.ts)。这里负责:
 * - 挂上 / 卸下时请主进程建 / 收那张网页(页签挪位置时主进程接着用原来那张,❌ 重新载入);
 * - 这块占位挪了、缩放了(followBox 看着它),量它在窗口里的位置报过去,网页跟着挪;❌ 常驻逐帧量;
 * - 页签不在屏上(切走、整条会话页藏起来)报 `background`;界面的浮层压上来、所在格子在动或在淡出报 `occluded`,这时露出占位上常备的那张网页截图(@@@page-picture);
 * - 主进程报来的网页事件交给 handle(地址栏、前进后退据此更新)。
 */
export function BrowserPageSurface({
  browserId,
  partition,
  initialUrl,
  visible,
  covered = false,
  onHandle,
}: {
  browserId: string;
  partition: string;
  /** 只在第一次建这张网页时用;之后换地址走 handle.loadURL。 */
  initialUrl: string;
  /** 页签此刻在屏上(激活的页签、会话页在屏上)。 */
  visible: boolean;
  /** 页签自己的起始页 / 加载失败页正盖着网页:不用采样就知道被盖着(侧栏滑进来的头一帧,采样还点不到它)。 */
  covered?: boolean;
  onHandle: (handle: BrowserPageHandle | null) => void;
}) {
  const ref = useRef<HTMLDivElement | null>(null);
  const visibleRef = useRef(visible);
  if (!visible) visibleRef.current = false; // shown again: once that frame is painted, below
  const coveredRef = useRef(covered);
  coveredRef.current = covered;
  const onHandleRef = useRef(onHandle);
  onHandleRef.current = onHandle;
  const initialUrlRef = useRef(initialUrl);
  const tickRef = useRef<(() => void) | null>(null);
  const takenAt = useRef(''); // the size the page's picture was asked for at

  useEffect(() => {
    const element = ref.current;
    const win = element?.ownerDocument.defaultView;
    if (!element || !win) return;
    guardHostFocus(win);
    const windowName = win.name ?? '';
    const handle = new BrowserPageHandle(browserId, element);
    let disposed = false;

    const stopEvents = events.on(browserPageEventChannel, (event) => {
      if (event.browserId !== browserId) return;
      if (event.type === 'focus' || event.type === 'blur') notePageFocus(browserId, windowName, event.type === 'focus');
      handle.apply(event);
    });

    let mounted = false;
    const snapshots = createPageSnapshot(element, win, browserId, takenAt, () => disposed);
    const layout = createPageLayoutReporter({
      element, win, browserId, windowName, takenAt, snapshots, isMounted: () => mounted,
      isVisible: () => visibleRef.current, isCovered: () => coveredRef.current,
    });
    for (const type of PICTURE_ON) handle.addEventListener(type, layout.takePicture);
    element.ownerDocument.documentElement.addEventListener('pointerenter', layout.takePicture);

    void rpc.browser
      .mountPage({ browserId, partition, url: initialUrlRef.current, windowName })
      .then((result) => {
        if (disposed) return;
        if (!result.success) {
          surfaceLog.error({ browserId, error: result.error }, 'the browser page could not be created');
          return;
        }
        handle.mounted(result);
        mounted = true;
        onHandleRef.current(handle);
        layout.tick();
      });
    tickRef.current = layout.tick;
    // 弹层挂到 body 上、页签自己那一层里的起始页 / 加载失败页挂上或撤下、拖拽开始 / 结束:当场看一眼,❌ 等下一个
    // OCCLUSION_CHECK_MS(菜单在网页底下晚出来一下;起始页闪一下撤掉时,采样落没落进那一两帧决定网页露不露出来)。
    const doc = element.ownerDocument;
    const recheck = new MutationObserver(layout.recheck);
    recheck.observe(doc.body, { childList: true });
    if (element.parentElement) recheck.observe(element.parentElement, { childList: true });
    recheck.observe(doc.documentElement, { attributes: true, attributeFilter: ['data-gugu-dragging'] });

    return () => {
      disposed = true;
      tickRef.current = null;
      recheck.disconnect();
      stopEvents();
      for (const type of PICTURE_ON) handle.removeEventListener(type, layout.takePicture);
      element.ownerDocument.documentElement.removeEventListener('pointerenter', layout.takePicture);
      forgetPageFocus(browserId);
      onHandleRef.current(null);
      void rpc.browser.releasePage(browserId);
    };
  }, [browserId, partition]);

  useVisibleBrowserPage(visible, ref, visibleRef, tickRef, takenAt);

  return (
    <div
      ref={ref}
      data-browser-page={browserId}
      // 点页签后焦点交给网页(pane-content 的内容聚焦器认这个标记):占位接住 focus、转给网页。
      tabIndex={-1}
      onFocus={() => void rpc.browser.pageCommand({ browserId, command: 'focus' })}
      className="h-full w-full bg-background bg-[length:100%_100%] bg-no-repeat outline-none"
    />
  );
}
