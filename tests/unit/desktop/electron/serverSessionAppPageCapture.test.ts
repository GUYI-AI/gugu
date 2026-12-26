import { describe, expect, it, vi } from 'vitest';
import { BrowserPageFeedback } from '@shared/browser-page-feedback';
import { SessionAppPageCapture, type ScreencastFrame } from '../../../../apps/desktop/electron/session/main/core/browser/server-session-app-page-capture';
import type { SessionAppPageScreenFrame } from '../../../../apps/desktop/electron/session/main/core/browser/server-session-browser';

function fixture() {
  const model = new BrowserPageFeedback(), frames: SessionAppPageScreenFrame[] = [];
  const state = { live: true, stopReply: Promise.resolve() as Promise<void>, startError: null as Error | null };
  const send = vi.fn(async (method: string, _params?: Record<string, unknown>) => {
    if (method === 'Page.stopScreencast') return state.stopReply;
    if (method === 'Page.startScreencast') { if (state.startError) throw state.startError; return {}; }
    if (method === 'Page.screencastFrameAck') return {};
    throw new Error(`Unexpected command ${method}`);
  });
  const failed = vi.fn();
  const capture = new SessionAppPageCapture(send, model, () => state.live, failed);
  let session = 0;
  const paint = (scale = 1): ScreencastFrame => {
    const frame = { data: '/9g=', sessionId: ++session, metadata: { deviceWidth: 800, deviceHeight: 600, pageScaleFactor: scale } };
    capture.frame(frame);
    return frame;
  };
  const calls = (method: string) => send.mock.calls.filter(([name]) => name === method);
  return { model, state, frames, send, failed, capture, paint, calls,
    publish: (frame: SessionAppPageScreenFrame) => frames.push(frame) };
}

describe('the page picture is Chrome\'s screencast', () => {
  it('publishes each frame Chrome paints, in its CSS size, and acknowledges it', async () => {
    const f = fixture();
    try {
      await f.capture.start(f.publish);
      expect(f.calls('Page.startScreencast')).toHaveLength(1);
      const first = f.paint(), second = f.paint();
      expect(f.frames).toEqual([{ data: '/9g=', width: 800, height: 600, feedback: expect.any(Object) },
        { data: '/9g=', width: 800, height: 600, feedback: expect.any(Object) }]);
      expect(f.calls('Page.screencastFrameAck').map(([, params]) => params)).toEqual([
        { sessionId: first.sessionId }, { sessionId: second.sessionId }]);
      // Nothing is requested between frames: a page that stands still costs nothing.
      expect(f.send.mock.calls.some(([method]) => /captureScreenshot|getLayoutMetrics/.test(method))).toBe(false);
    } finally { f.capture.stop(); }
  });

  it('paints a static page again when its feedback changes, and decorates that picture', async () => {
    const f = fixture();
    try {
      await f.capture.start(f.publish);
      f.model.dispatched('Input.dispatchMouseEvent', { type: 'mousePressed', x: 24, y: 36 }, Promise.resolve());
      await vi.waitFor(() => expect(f.model.snapshot().cursor).toBeDefined());
      await new Promise(resolve => setTimeout(resolve, 0));
      expect(f.calls('Page.startScreencast').length).toBeGreaterThan(1);
      expect(f.calls('Page.stopScreencast')).toHaveLength(f.calls('Page.startScreencast').length - 1);
      f.paint();
      expect(f.frames.at(-1)?.feedback).toMatchObject({ cursor: { x: 24, y: 36, click: expect.any(String) } });
      // The viewer writes the caption in its own language, so the picture says which action it is.
      f.model.dispatched('Input.insertText', { text: 'a' }, new Promise(() => {}));
      f.paint(); f.paint();
      expect(f.frames.at(-1)?.feedback?.action).toEqual({ id: expect.any(String), page: 'type', phase: 'running' });
    } finally { f.capture.stop(); }
  });

  it('does not decorate a frame when feedback changed since the previous frame', async () => {
    const f = fixture();
    try {
      await f.capture.start(f.publish);
      f.paint();
      f.model.dispatched('Input.dispatchMouseEvent', { x: 50, y: 60 }, Promise.resolve());
      // The frame that arrives before the restart was painted before the action.
      f.paint();
      expect(f.frames.at(-1)?.feedback).toBeUndefined();
    } finally { f.capture.stop(); }
  });

  it('listens to the new screencast only after Chrome confirmed the previous one stopped', async () => {
    const f = fixture();
    await f.capture.start(f.publish);
    const stopped = Promise.withResolvers<void>();
    f.state.stopReply = stopped.promise;
    const next = f.capture.start(f.publish);
    const late = f.paint();
    expect(f.frames).toHaveLength(0);
    expect(f.calls('Page.screencastFrameAck')).toHaveLength(0);
    expect(f.calls('Page.startScreencast')).toHaveLength(1);
    stopped.resolve();
    await next;
    expect(f.calls('Page.startScreencast')).toHaveLength(2);
    f.paint();
    expect(f.frames).toHaveLength(1);
    expect(f.calls('Page.screencastFrameAck').map(([, params]) => params)).not.toContainEqual({ sessionId: late.sessionId });
    f.capture.stop();
    f.paint();
    expect(f.frames).toHaveLength(1);
  });

  it('omits a pointer on a pinch-zoomed page and reports a failed start once', async () => {
    const f = fixture();
    f.model.dispatched('Input.dispatchMouseEvent', { x: 50, y: 60 }, Promise.resolve()); await Promise.resolve();
    try {
      await f.capture.start(f.publish);
      f.paint(2);
      expect(f.frames[0]?.feedback).toBeDefined();
      expect(f.frames[0]?.feedback).not.toHaveProperty('cursor');
      f.state.startError = new Error('Capture failed');
      await f.capture.start(f.publish);
      f.paint();
      expect(f.frames).toHaveLength(1); expect(f.failed).toHaveBeenCalledOnce();
    } finally { f.capture.stop(); }
  });
});
