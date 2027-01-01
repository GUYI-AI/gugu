import { describe, expect, it } from 'vitest';
import { PICTURE_WINDOW_MAX, pictureWindow } from './picture-window';

describe('the window of pictures on their way to another computer', () => {
  it('grows while round trips stay short and shrinks when pictures start to queue', () => {
    let at = 0;
    const window = pictureWindow(() => at);
    const roundTrip = (ms: number) => { const sent = at; at += ms; window.shown(sent, true); };
    for (let i = 0; i < 20; i++) roundTrip(300);
    expect(window.size).toBe(PICTURE_WINDOW_MAX);
    // The link slows: each picture now waits behind the others.
    for (let i = 0; i < 6; i++) roundTrip(1200);
    expect(window.size).toBeLessThanOrEqual(4);
  });
  it('does not grow when it is not what holds pictures back', () => {
    let at = 0;
    const window = pictureWindow(() => at);
    for (let i = 0; i < 10; i++) { const sent = at; at += 300; window.shown(sent, false); }
    expect(window.size).toBe(2);
  });
});
