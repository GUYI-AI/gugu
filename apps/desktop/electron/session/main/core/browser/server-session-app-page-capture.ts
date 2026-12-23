import { browserFrameFeedback, type BrowserPageFeedback } from '@shared/browser-page-feedback';
import type { SessionAppPageScreenFrame } from './server-session-browser';

export type CaptureDocument = { id: string; controller: AbortController };
type CaptureCommand = (method: string, params: Record<string, unknown> | undefined, document: CaptureDocument) => Promise<unknown>;

export class CaptureReplyTimeout extends Error {
  constructor(method: string, readonly requestId: number, readonly timeoutMs: number) {
    super(`${method} did not reply within ${timeoutMs} ms`);
  }
}

/** One `Page.screencastFrame` event's parameters, as Chrome sends them. */
export type ScreencastFrame = {
  data: string; sessionId: number;
  metadata: { deviceWidth: number; deviceHeight: number; pageScaleFactor: number };
};

/**
 * CSS pixels per side at most, as the page's pictures were when they were requested one by one. Chrome's screencast
 * measures this in CSS pixels: a page within it comes at the scale Chrome was started with (1600 × that scale pixels at
 * most), a larger one is scaled down to fit (measured on Chrome 155).
 */
const SCREENCAST_MAX_SIDE = 1600;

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
 * @@@page-frames - The page's picture is Chrome's screencast: Chrome sends a frame each time the page paints, the next
 * one once this one is acknowledged, and nothing while the page stands still. Scrolling and typing are seen as Chrome
 * draws them. (Requesting a screenshot every 250 ms instead showed ~4 pictures a second, and none while the page was
 * scrolling, because each was dropped when the layout moved during its capture.)
 *
 * Feedback decorates a frame only when it did not change between the previous frame and this one, so a cursor is never
 * drawn on a picture taken before the action that put it there. A change restarts the screencast, and Chrome paints the
 * current page at once, so a static page still gets its decorated picture.
 * Starting again waits for Chrome to confirm the previous screencast stopped: the pipe is ordered, so every frame of the
 * previous one has arrived (and was dropped) before the new one is listened to.
 */
export class SessionAppPageCapture {
  private generation = 0;
  private receive: ((frame: ScreencastFrame) => void) | undefined;
  private stopping: Promise<unknown> = Promise.resolve();
  private offFeedback = () => {};
  private retry: ReturnType<typeof setTimeout> | undefined;

  constructor(private readonly send: CaptureCommand, private readonly currentDocument: () => CaptureDocument,
    private readonly feedback: BrowserPageFeedback,
    private readonly available: () => boolean, private readonly failed: (error: unknown) => void) {}

  /** `refused` counts the retries behind this try; anything else that starts the screencast begins from none. */
  async start(publish: (frame: SessionAppPageScreenFrame) => void, refused = 0): Promise<void> {
    this.stop();
    const generation = this.generation;
    const live = () => generation === this.generation && this.available();
    await this.stopping;
    if (!live()) return;
    const document = this.currentDocument();
    let before = this.feedback.snapshot();
    let restarting = false;
    this.offFeedback = this.feedback.subscribe(() => {
      if (restarting) return;
      restarting = true;
      void Promise.resolve().then(() => { if (live()) void this.start(publish); });
    });
    this.receive = frame => {
      void this.send('Page.screencastFrameAck', { sessionId: frame.sessionId }, document).catch(() => {});
      if (!live()) return;
      const width = Math.round(frame.metadata.deviceWidth), height = Math.round(frame.metadata.deviceHeight);
      if (!(width > 0 && height > 0)) return;
      const after = this.feedback.snapshot();
      const feedback = browserFrameFeedback(before, after, width, height);
      before = after;
      if (feedback && frame.metadata.pageScaleFactor !== 1) delete feedback.cursor;
      publish({ data: frame.data, width, height, ...(feedback ? { feedback } : {}) });
    };
    try {
      await this.send('Page.startScreencast', { format: 'jpeg', quality: 70, maxWidth: SCREENCAST_MAX_SIDE,
        maxHeight: SCREENCAST_MAX_SIDE, everyNthFrame: 1 }, document);
    } catch (error) {
      if (!live()) return;
      // The expired request was logged and removed from the pipe's pending replies: ask again.
      if (error instanceof CaptureReplyTimeout) { void this.start(publish); return; }
      // The restart a navigation causes lands here. Given up on, the picture stays on the page before (@@@page-frames).
      if (error instanceof Error && error.message === BETWEEN_PAGES) {
        if (refused === BETWEEN_PAGES_QUICK_RETRIES) this.failed(error);
        this.retry = setTimeout(() => { if (live()) void this.start(publish, refused + 1); },
          refused < BETWEEN_PAGES_QUICK_RETRIES ? BETWEEN_PAGES_RETRY_MS : BETWEEN_PAGES_SLOW_RETRY_MS);
        return;
      }
      // A navigation aborts the document's commands; its invalidated feedback restarts the screencast on the new one.
      if (!document.controller.signal.aborted) { this.receive = undefined; this.failed(error); }
    }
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
    if (this.available()) this.stopping = this.send('Page.stopScreencast', {}, this.currentDocument()).catch(() => {});
  }
}
