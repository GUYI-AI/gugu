import { afterEach, describe, expect, it, vi } from 'vitest';
import type { BrowserPageFeedback } from '@shared/browser-page-feedback';
import { PageScreencast, type ScreencastFrame } from './page-screencast';

afterEach(() => { vi.useRealTimers(); });

const feedback = { snapshot: () => ({ stamp: 0, target: { id: 'page', revision: 1 } }), subscribe: () => () => {} } as unknown as BrowserPageFeedback;
const frame = (sessionId: number): ScreencastFrame => ({ data: 'aGk=', sessionId, metadata: { deviceWidth: 10, deviceHeight: 10, pageScaleFactor: 1 } });

describe('the pace of a watched page', () => {
  it('shows each picture at once and asks for no more than thirty a second', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'performance'] });
    const acked: number[] = [], shown = vi.fn();
    const screencast = new PageScreencast(async (method, params) => {
      if (method === 'Page.screencastFrameAck') acked.push((params as { sessionId: number }).sessionId);
    }, feedback, () => true, () => {});
    await vi.advanceTimersByTimeAsync(1000);
    await screencast.start(shown);
    // Chrome has a few pictures on the way before the first acknowledgement.
    for (const id of [1, 2, 3]) screencast.frame(frame(id));
    expect(shown).toHaveBeenCalledTimes(3);
    expect(acked).toEqual([1]);
    await vi.advanceTimersByTimeAsync(34);
    expect(acked).toEqual([1, 2]);
    await vi.advanceTimersByTimeAsync(34);
    expect(acked).toEqual([1, 2, 3]);
    // A page that paints now and then is not made to wait.
    await vi.advanceTimersByTimeAsync(500);
    screencast.frame(frame(4));
    expect(acked).toEqual([1, 2, 3, 4]);
  });
});
