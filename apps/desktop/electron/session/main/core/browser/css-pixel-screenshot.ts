type Command = (method: string, params?: Record<string, unknown>) => Promise<unknown>;

/** The side of the corner captured to learn how many pixels Chrome draws per CSS pixel. */
const PROBE_SIDE = 100;

/**
 * @@@css-pixel-picture - A picture of a page for an agent: one pixel per CSS pixel of what the page shows, whatever the
 * display's scale, so a point in it is a point to click and a 2x display does not give the model four times the pixels.
 *
 * The scale is read off a capture, not computed from the layout metrics: on a page whose scale is emulated (every page
 * of the standalone browser) the layout viewport is reported in CSS pixels as well, so `css / layout` reads 1 there and a
 * 400×800 page at 2x came out 800×1600 (measured on Chrome 155). A small corner is captured at scale 1 and its pixel
 * width divided by its CSS width.
 *
 * A capture the agent clipped itself is passed as asked: its own `clip.scale` already says what it wants. One that asks
 * for the whole page (`captureBeyondViewport`) is clipped to the page's content instead of its viewport.
 * Pinch zoom is not undone: the picture is of the layout viewport, as it was before.
 */
export async function cssPixelScreenshot(command: Command, params: Record<string, unknown> = {}): Promise<{ data: string }> {
  if (params.clip) return await command('Page.captureScreenshot', params) as { data: string };
  const { cssLayoutViewport: view, cssContentSize: content } = await command('Page.getLayoutMetrics') as {
    cssLayoutViewport: { pageX: number; pageY: number; clientWidth: number; clientHeight: number };
    cssContentSize: { x: number; y: number; width: number; height: number };
  };
  const side = Math.min(PROBE_SIDE, view.clientWidth, view.clientHeight);
  const probe = await command('Page.captureScreenshot', { format: 'png', clip: { x: view.pageX, y: view.pageY, width: side, height: side, scale: 1 } }) as { data: string };
  const scale = side / pngWidth(probe.data);
  const area = params.captureBeyondViewport === true
    ? { x: content.x, y: content.y, width: content.width, height: content.height }
    : { x: view.pageX, y: view.pageY, width: view.clientWidth, height: view.clientHeight };
  return await command('Page.captureScreenshot', { ...params, clip: { ...area, scale } }) as { data: string };
}

/** A PNG's width, from its header (the IHDR chunk is first). */
function pngWidth(base64: string): number {
  const header = Buffer.from(base64.slice(0, 32), 'base64');
  if (header.length < 20 || header.toString('latin1', 12, 16) !== 'IHDR') throw new Error('Chrome returned no PNG for the page scale');
  return header.readUInt32BE(16);
}
