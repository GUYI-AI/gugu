import { rendererLogger } from '@/lib/log';
import type { BrowserPageMode } from '@shared/events/browserEvents';
import { isBrowserPageOccluded, mayBeCovered, watchPageOcclusion, type PageRect } from './browser-page-occlusion';
import { clippedElementBox, isElementVisible } from '@/lib/elementVisibility';
import { followBox } from '@renderer/lib/layout/follow-box';

const placeholderLog = rendererLogger('browser/page-placeholder');

/** 跟着挪的那一串量里,最多多久看一眼网页那一块上有没有浮层(见 browser-page-occlusion.ts)。 */
const OCCLUSION_CHECK_MS = 100;
/** 浮层压上来时先换上一张网页截图,最多等它这么久。 */
const SNAPSHOT_WAIT_MS = 250;
/** The size a picture of the page is of: the one it was taken at, or the one its box has now. */
const sizeOf = (element: HTMLElement) => `${element.offsetWidth},${element.offsetHeight}`;

/**
 * The box in the UI where a page the main process holds is drawn (electron side: placed-page.ts). It says where it is and
 * how the page may be shown there, and carries the page's picture for when the view cannot be:
 * - 这块占位挪了、缩放了(followBox 看着它),量它在窗口里的位置报过去,网页跟着挪;❌ 常驻逐帧量;
 * - 不在屏上(切走、整条会话页藏起来)报 `background`;界面的浮层压上来、所在格子在动或在淡出报 `occluded`,这时露出占位上常备的那张网页截图(@@@page-picture)。
 */
export class PagePlaceholder {
  private lastSent = '';
  private occluded = false;
  private lastOcclusionCheck = -Infinity;
  private snapshotToken = 0;
  private pendingSnapshotReport: (() => void) | null = null;
  private takenAt = ''; // the size the page's picture was asked for at
  private started = false;
  private disposed = false;
  private visible: boolean;
  private readonly win: Window & typeof globalThis;

  constructor(
    private readonly element: HTMLElement,
    private readonly page: {
      browserId: string;
      /** Whether it is on screen as it is made; from then on setVisible says. */
      visible: boolean;
      /** The placeholder's own start page / error page is over the page: known without sampling. */
      covered: () => boolean;
      report: (mode: BrowserPageMode, rect: PageRect | null) => Promise<unknown>;
      snapshot: () => Promise<{ dataUrl: string | null }>;
      /** Drawn for no one to see (an App page on the agent's stage): placed at its size, never shown. */
      unseen?: () => boolean;
      /** Its box may be clipped by what it is in: the view cannot be, so while it is, the page is its picture. */
      clips?: boolean;
    },
  ) {
    this.visible = page.visible;
    this.win = element.ownerDocument.defaultView!;
    element.ownerDocument.documentElement.addEventListener('pointerenter', this.takePicture);
  }

  /** The page exists: place it, and from now on as the box changes. */
  start(): void {
    this.started = true;
    this.tick();
  }

  /**
   * 切走:画之前就报,原生视图和换上来的那一帧一起撤(❌ 多留一帧)。
   * 切到:等这一帧画完再报 —— 原生视图先于新布局上屏会盖住旁边还没让开的格子,这一帧占位上是它的画面。
   * 只在屏上时跟着占位、页面一变就看有没有东西盖上来(@@@occlusion-watch),后台什么都不跑。
   * 返回值在下一次变化前调用。
   */
  setVisible(visible: boolean): (() => void) | undefined {
    if (!visible) {
      this.visible = false;
      this.tick();
      return undefined;
    }
    // its pane was resized while it was away: that picture is not this page
    if (this.takenAt !== sizeOf(this.element)) this.element.style.backgroundImage = '';
    let frame = this.win.requestAnimationFrame(() => {
      frame = this.win.requestAnimationFrame(() => { this.visible = true; this.tick(); });
    });
    // Asked by @@@occlusion-watch: look now, ❌ wait for the next OCCLUSION_CHECK_MS (a menu shows up late under the
    // page; whether a start page that flashes away is sampled in those frames decides whether the page shows).
    const stopWatching = watchPageOcclusion(this.element, () => {
      this.lastOcclusionCheck = -Infinity;
      this.tick();
    });
    const stopFollowing = followBox(this.element, (moving) => this.tick(moving));
    return () => { this.win.cancelAnimationFrame(frame); stopWatching(); stopFollowing(); };
  }

  /** The page has rested (loaded, stopped being typed in, the pointer came): its picture is taken again. */
  readonly takePicture = (): void => {
    if (!this.lastSent.startsWith('background:') && this.lastSent) void this.showSnapshot(null);
  };

  dispose(): void {
    this.disposed = true;
    this.element.ownerDocument.documentElement.removeEventListener('pointerenter', this.takePicture);
  }

  private async showSnapshot(thenReport: (() => void) | null): Promise<void> {
    const { element, win } = this;
    const { browserId } = this.page;
    const token = ++this.snapshotToken;
    if (thenReport) this.pendingSnapshotReport = thenReport;
    // 截图等不来(网页正卡着、渲染进程刚换)也只等这么久:浮层不能一直被网页压着。
    // 超时只放行浮层;截图晚到时仍然显示,不能把迟到的真实画面丢掉。
    let timer = 0;
    const timeout = new Promise<void>((resolve) => { timer = win.setTimeout(resolve, SNAPSHOT_WAIT_MS); });
    this.takenAt = sizeOf(element); // asked for on screen: what comes is of the page at this size
    const capture = this.page.snapshot().then(({ dataUrl }) => {
      if (this.disposed || token !== this.snapshotToken || !dataUrl) return;
      element.style.backgroundImage = `url("${dataUrl}")`;
    }).catch((error: unknown) => {
      if (!this.disposed) placeholderLog.error({ browserId, error }, 'the browser page snapshot could not be captured');
    });
    await Promise.race([capture, timeout]);
    win.clearTimeout(timer);
    if (this.disposed || token !== this.snapshotToken) return;
    const notify = this.pendingSnapshotReport;
    this.pendingSnapshotReport = null;
    notify?.();
  }

  // `sample` false: followBox saw no motion (a scroll): hit-tested at once only if something may cover the page or
  // have stopped covering it (@@@scroll-look); else the last look is kept.
  private tick(sample = true): void {
    if (!this.started || this.disposed) return;
    const { element } = this;
    const box = element.getBoundingClientRect();
    const rect: PageRect = { left: box.left, top: box.top, width: box.width, height: box.height };
    const onScreen =
      this.visible &&
      rect.width > 0 &&
      rect.height > 0 &&
      box.right > 0 && // a cell at nothing is moved out of the window
      !this.page.unseen?.() &&
      isElementVisible(element, { opacity: true });
    if (onScreen) this.look(rect, sample);
    // A native view takes no opacity: in a cell fading on its track (a sheet: its content keeps its size) it is its
    // picture.
    const cut = onScreen ? clippedElementBox(element, rect) : null;
    const riding = !!cut && (cut.opacity < 1 ||
      !!this.page.clips && (cut.clip.width < rect.width - 1 || cut.clip.height < rect.height - 1));
    const mode: BrowserPageMode = !onScreen ? 'background' : this.occluded || riding ? 'occluded' : 'shown';
    this.say(mode, rect, riding);
  }

  /** Whether something covers the box. Frames of a motion (`sample`) look at most once per OCCLUSION_CHECK_MS. */
  private look(rect: PageRect, sample: boolean): void {
    const now = this.win.performance.now();
    const covered = this.page.covered();
    if (!covered && !(sample ? now - this.lastOcclusionCheck >= OCCLUSION_CHECK_MS : mayBeCovered(this.element, rect, this.occluded))) return;
    this.lastOcclusionCheck = now;
    this.occluded = covered || isBrowserPageOccluded(this.element, rect);
  }

  /** Say where the box is and how the page may show there, when either changed; keep its picture current. */
  private say(mode: BrowserPageMode, rect: PageRect, riding: boolean): void {
    const { element } = this;
    const key = `${mode}:${Math.round(rect.left)},${Math.round(rect.top)},${Math.round(rect.width)},${Math.round(rect.height)}`;
    if (key !== this.lastSent) {
      // 初次挂载或从后台回来也可能已经有浮层:每次进入遮挡态都先换上截图,不能留下纯白占位。
      const enteringOcclusion = mode === 'occluded' && !this.lastSent.startsWith('occluded:');
      // fading at another size than its picture's: not this page (as when its tab comes back, above). Under the view
      // and under a drag it stays, filling the box, till the next is taken at rest.
      if (riding && this.takenAt !== sizeOf(element)) element.style.backgroundImage = '';
      const wasShown = this.lastSent.startsWith('shown:');
      this.lastSent = key;
      if (enteringOcclusion && !(riding && element.style.backgroundImage)) {
        if (wasShown) {
          // 先截一张、换上,再让网页收起 —— 收起在前,浮层压着的那块会白一下。
          void this.showSnapshot(() => { if (this.lastSent === key) void this.page.report(mode, rect); });
        } else {
          // 从没露过面的网页还没有尺寸:先摆好停放视图,再截图,否则主进程只能返回空图。
          void this.page.report(mode, rect).then(() => { if (this.lastSent === key) void this.showSnapshot(null); });
        }
      } else {
        if (mode !== 'occluded') {
          this.snapshotToken += 1;
          this.pendingSnapshotReport = null;
        }
        void this.page.report(mode, rect);
        if (mode === 'shown' && !wasShown) this.takePicture();
      }
    } else if (mode === 'shown' && this.takenAt !== sizeOf(element)) {
      this.takePicture(); // at rest at a size it has no picture of
    }
  }
}
