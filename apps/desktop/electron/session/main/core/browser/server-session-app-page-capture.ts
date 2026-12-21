import { browserFrameFeedback, type BrowserPageFeedback } from '@shared/browser-page-feedback';
import { PROJECTION_FRAME_BYTES } from '@shared/extensions/projection-protocol';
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
 * JPEG quality of the screencast, best first. A frame over PROJECTION_FRAME_BYTES (933 KB on an image search at 2x) cannot
 * be shown, so the screencast starts again one step lower and Chrome paints the page at once, as other screencast viewers
 * keep frames small by quality rather than dropping them.
 */
const SCREENCAST_QUALITIES = [70, 50, 30];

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
  /** Index into SCREENCAST_QUALITIES; lowered by a frame of `qualityDocument` that was too large. Each new document starts at the best. */
  private quality = 0;
  private qualityDocument: CaptureDocument | undefined;

  constructor(private readonly send: CaptureCommand, private readonly currentDocument: () => CaptureDocument,
    private readonly feedback: BrowserPageFeedback,
    private readonly available: () => boolean, private readonly failed: (error: unknown) => void) {}

  async start(publish: (frame: SessionAppPageScreenFrame) => void): Promise<void> {
    this.end();
    const generation = this.generation;
    const live = () => generation === this.generation && this.available();
    await this.stopping;
    if (!live()) return;
    const document = this.currentDocument();
    if (document !== this.qualityDocument) { this.quality = 0; this.qualityDocument = document; }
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
      if (frame.data.length * 3 / 4 > PROJECTION_FRAME_BYTES) {
        if (this.quality === SCREENCAST_QUALITIES.length - 1) { this.failed(new Error(`A ${width}x${height} frame is over ${PROJECTION_FRAME_BYTES} bytes at the lowest quality`)); return; }
        this.quality++;
        void this.start(publish);
        return;
      }
      const after = this.feedback.snapshot();
      const feedback = browserFrameFeedback(before, after, width, height);
      before = after;
      if (feedback && frame.metadata.pageScaleFactor !== 1) delete feedback.cursor;
      publish({ data: frame.data, width, height, ...(feedback ? { feedback } : {}) });
    };
    try {
      await this.send('Page.startScreencast', { format: 'jpeg', quality: SCREENCAST_QUALITIES[this.quality], maxWidth: SCREENCAST_MAX_SIDE,
        maxHeight: SCREENCAST_MAX_SIDE, everyNthFrame: 1 }, document);
    } catch (error) {
      if (!live()) return;
      // The expired request was logged and removed from the pipe's pending replies: ask again.
      if (error instanceof CaptureReplyTimeout) { void this.start(publish); return; }
      // A navigation aborts the document's commands; its invalidated feedback restarts the screencast on the new one.
      if (!document.controller.signal.aborted) { this.receive = undefined; this.failed(error); }
    }
  }

  /** A `Page.screencastFrame` from the page's session. */
  frame(frame: ScreencastFrame): void { this.receive?.(frame); }

  /** Nobody watches: the next watcher starts at the best quality again. */
  stop(): void {
    this.quality = 0;
    this.end();
  }

  private end(): void {
    this.generation++;
    this.offFeedback();
    this.offFeedback = () => {};
    if (!this.receive) return;
    this.receive = undefined;
    if (this.available()) this.stopping = this.send('Page.stopScreencast', {}, this.currentDocument()).catch(() => {});
  }
}
