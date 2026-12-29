import { describe, expect, it } from 'vitest';
import { sessionAppPageViewport } from './session-app-page-viewport';

/** An App surface 500×800 at (800, 80) in the host window, all of it shown, and its page box beside a 200px sidebar. */
const surface = { visible: true, x: 800, y: 80, width: 500, height: 800, clip: { x: 800, y: 80, width: 500, height: 800 } };
const box = { x: 200, y: 40, width: 300, height: 700 };
const whole = { x: 1000, y: 120, width: 300, height: 700 };

describe('where the page an App mounted is drawn', () => {
  it('is the App box in the host window, within the App surface', () => {
    expect(sessionAppPageViewport(surface, box, 1)).toEqual(whole);
    expect(sessionAppPageViewport(surface, { ...box, width: 900, height: 900 }, 1)).toEqual({ x: 1000, y: 120, width: 300, height: 760 });
  });

  it('is never the slice the host shows: a panel folding over the surface takes the page off, at the size it had', () => {
    for (const width of [498, 300, 202, 1]) {
      expect(sessionAppPageViewport({ ...surface, clip: { ...surface.clip, width } }, box, 1)).toBeNull();
    }
  });

  it('takes boxes rounded apart for the same edge', () => {
    expect(sessionAppPageViewport({ ...surface, clip: { x: 800.4, y: 80, width: 499.2, height: 799.5 } }, box, 1)).toEqual(whole);
  });

  it('is nowhere while the surface is off screen or under an overlay', () => {
    expect(sessionAppPageViewport({ ...surface, visible: false }, box, 1)).toBeNull();
    expect(sessionAppPageViewport({ ...surface, occluded: true }, box, 1)).toBeNull();
  });
});
