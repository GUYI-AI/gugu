/** The most pictures ever on their way to one viewer on another computer. */
export const PICTURE_WINDOW_MAX = 8;
/** How long the shortest round trip seen is believed: a route can change. */
const BASE_MS = 10_000;

/**
 * @@@picture-window - How many pictures may be on their way at once, by TCP Vegas's rule, as TigerVNC uses it for screens
 * over an ordered channel: what the shortest round trip does not account for is pictures waiting in a queue. Under one
 * waiting, one more may go; over three, one fewer. A slow link is so given fewer pictures, never a backlog.
 */
export function pictureWindow(now: () => number = () => performance.now()) {
  let size = 2, adjusted = 0;
  // The shortest round trip of this stretch and of the one before it.
  let stretch = { since: now(), least: Infinity }, before = Infinity;
  return {
    get size() { return size; },
    /** A picture sent at `sent` was shown; `full`: the window held it back just before, so a larger one would be used. */
    shown(sent: number, full: boolean): void {
      const at = now(), trip = Math.max(1, at - sent);
      if (at - stretch.since > BASE_MS) { before = stretch.least; stretch = { since: at, least: Infinity }; }
      stretch.least = Math.min(stretch.least, trip);
      // Once a round trip: a picture sent before the last change says nothing about it.
      if (sent < adjusted) return;
      const waiting = size * (1 - Math.min(before, stretch.least) / trip);
      if (waiting > 3 && size > 1) size -= 1;
      else if (waiting < 1 && full && size < PICTURE_WINDOW_MAX) size += 1;
      else return;
      adjusted = at;
    },
  };
}
