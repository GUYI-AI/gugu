import { browserFrameFeedback, type BrowserPageFeedback } from '@shared/browser-page-feedback';
import type { SessionAppPageScreenFrame } from './server-session-browser';

type CaptureCommand = (method: string, params: Record<string, unknown> | undefined) => Promise<unknown>;

/** One `Page.screencastFrame` event's parameters, as Chrome sends them. */
export type ScreencastFrame = {
  data: string; sessionId: number;
  metadata: { deviceWidth: number; deviceHeight: number; pageScaleFactor: number };
};

/**
 * Pixels per side at most. A headless Chrome measures this in CSS pixels: a page within it comes at the scale Chrome was
 * started with (1600 × that scale pixels at most), a larger one is scaled down to fit (measured on Chrome 155). A tab of
 * this app is held to 1600 pixels of picture on any display (measured on Electron 45).
 */
const SCREENCAST_MAX_SIDE = 1600;

/**
 * At most 30 pictures a second: Chrome captures the next once one is acknowledged, so acknowledgements go out no closer
 * than this. Every picture is captured, carried and encoded again for its viewers; at a page's full rate that took about
 * five cores of a headless server.
 */
const SCREENCAST_FRAME_MS = 1000 / 30;

/**
 * What Chrome answers a screencast request while a navigation is handing the tab from one page to the next
 * (`PageHandler::AssureTopLevelActiveFrame`); it takes the same request a moment later.
 */
const BETWEEN_PAGES = 'Not attached to an active page';
const BETWEEN_PAGES_RETRY_MS = 50;
/** About a second at that pace. A page still refusing then is reported, and asked far less often. */
const BETWEEN_PAGES_QUICK_RETRIES = 20;
const BETWEEN_PAGES_SLOW_RETRY_MS = 2_000;

/**
 * @@@page-frames - A watched page's picture is Chrome's screencast: Chrome sends a frame each time the page paints, the
 * next one once this one is acknowledged, and nothing while the page stands still. Scrolling and typing are seen as
 * Chrome draws them.
 *
 * Feedback decorates a frame only when it did not change between the previous frame and this one, so a cursor is never
 * drawn on a picture taken before the action that put it there. A change restarts the screencast, and Chrome paints the
 * current page at once, so a static page still gets its decorated picture.
 * Starting again waits for Chrome to confirm the previous screencast stopped: the pipe is ordered, so every frame of the
 * previous one has arrived (and was dropped) before the new one is listened to.
 */
export class PageScreencast {
  private generation = 0;
  private receive: ((frame: ScreencastFrame) => void) | undefined;
  private stopping: Promise<unknown> = Promise.resolve();
  private offFeedback = () => {};
  private retry: ReturnType<typeof setTimeout> | undefined;
  /** When the latest acknowledgement goes out. */
  private acknowledged = 0;

  /** `zoom`: how large the page is shown. A frame tells the view's size; the page has that many CSS pixels over it. */
  constructor(private readonly send: CaptureCommand, private readonly feedback: BrowserPageFeedback,
    private readonly available: () => boolean, private readonly failed: (error: unknown) => void,
    private readonly zoom: () => number = () => 1) {}

  /** `refused` counts the retries behind this try; anything else that starts the screencast begins from none. */
  async start(publish: (frame: SessionAppPageScreenFrame) => void, refused = 0): Promise<void> {
    this.stop();
    const generation = this.generation;
    const live = () => generation === this.generation && this.available();
    await this.stopping;
    if (!live()) return;
    let before = this.feedback.snapshot();
    let restarting = false;
    this.offFeedback = this.feedback.subscribe(() => {
      if (restarting) return;
      restarting = true;
      void Promise.resolve().then(() => { if (live()) void this.start(publish); });
    });
    this.receive = frame => {
      this.acknowledge(frame.sessionId);
      if (!live()) return;
      const zoom = this.zoom();
      const width = Math.round(frame.metadata.deviceWidth / zoom), height = Math.round(frame.metadata.deviceHeight / zoom);
      if (!(width > 0 && height > 0)) return;
      const after = this.feedback.snapshot();
      const feedback = browserFrameFeedback(before, after, width, height);
      before = after;
      if (feedback && frame.metadata.pageScaleFactor !== 1) delete feedback.cursor;
      publish({ data: frame.data, width, height, ...(feedback ? { feedback } : {}) });
    };
    try {
      await this.send('Page.startScreencast', { format: 'jpeg', quality: 70, maxWidth: SCREENCAST_MAX_SIDE,
        maxHeight: SCREENCAST_MAX_SIDE, everyNthFrame: 1 });
    } catch (error) {
      if (!live()) return;
      // The restart a navigation causes lands here. Given up on, the picture stays on the page before (@@@page-frames).
      if (error instanceof Error && error.message === BETWEEN_PAGES) {
        if (refused === BETWEEN_PAGES_QUICK_RETRIES) this.failed(error);
        this.retry = setTimeout(() => { if (live()) void this.start(publish, refused + 1); },
          refused < BETWEEN_PAGES_QUICK_RETRIES ? BETWEEN_PAGES_RETRY_MS : BETWEEN_PAGES_SLOW_RETRY_MS);
        return;
      }
      this.receive = undefined;
      this.failed(error);
    }
  }

  private acknowledge(sessionId: number): void {
    const now = performance.now();
    this.acknowledged = Math.max(now, this.acknowledged + SCREENCAST_FRAME_MS);
    const ack = () => { void this.send('Page.screencastFrameAck', { sessionId }).catch(() => {}); };
    if (this.acknowledged === now) ack();
    else setTimeout(ack, this.acknowledged - now);
  }

  /** A `Page.screencastFrame` from the page's session. */
  frame(frame: ScreencastFrame): void { this.receive?.(frame); }

  stop(): void {
    this.generation++;
    clearTimeout(this.retry);
    this.offFeedback();
    this.offFeedback = () => {};
    if (!this.receive) return;
    this.receive = undefined;
    if (this.available()) this.stopping = this.send('Page.stopScreencast', {}).catch(() => {});
  }
}
