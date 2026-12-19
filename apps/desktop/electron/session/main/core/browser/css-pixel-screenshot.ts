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
 * for the whole page (`captureBeyondViewport`) is clipped to the page's content instead of its viewport, and is never
 * narrower than the viewport: the content's width leaves the classic scrollbar out as well.
 * Pinch zoom is not undone: the picture is of the layout viewport, as it was before.
 *
 * The viewport is the one the user sees, scrollbar included, so a point in the picture is the same point on screen:
 * `cssLayoutViewport.clientWidth` leaves a classic scrollbar out (385 of 400 on Linux), so the size is read as
 * `innerWidth`/`innerHeight` in an isolated world, where the page cannot redefine them. Overlay scrollbars (macOS)
 * take no room, and the two agree there.
 */
export async function cssPixelScreenshot(command: Command, params: Record<string, unknown> = {}): Promise<{ data: string }> {
  if (params.clip) return await command('Page.captureScreenshot', params) as { data: string };
  const { cssLayoutViewport: view, cssContentSize: content } = await command('Page.getLayoutMetrics') as {
    cssLayoutViewport: { pageX: number; pageY: number; clientWidth: number; clientHeight: number };
    cssContentSize: { x: number; y: number; width: number; height: number };
  };
  const { width, height } = await viewportSize(command);
  const side = Math.min(PROBE_SIDE, view.clientWidth, view.clientHeight);
  const probe = await command('Page.captureScreenshot', { format: 'png', clip: { x: view.pageX, y: view.pageY, width: side, height: side, scale: 1 } }) as { data: string };
  const scale = side / pngWidth(probe.data);
  const area = params.captureBeyondViewport === true
    ? { x: content.x, y: content.y, width: Math.max(content.width, width), height: Math.max(content.height, height) }
    : { x: view.pageX, y: view.pageY, width, height };
  return await command('Page.captureScreenshot', { ...params, clip: { ...area, scale } }) as { data: string };
}

/**
 * The viewport in CSS pixels, scrollbars included, as the page's main frame reports it to a script it cannot touch.
 * Chrome keeps one isolated world per name and frame, so asking for it on every capture returns the same context rather
 * than a new one (50 captures, one context, on Chrome 1217), and it is never stale after a navigation.
 */
async function viewportSize(command: Command): Promise<{ width: number; height: number }> {
  const { frameTree } = await command('Page.getFrameTree') as { frameTree: { frame: { id: string } } };
  const { executionContextId } = await command('Page.createIsolatedWorld', { frameId: frameTree.frame.id, worldName: 'gugu-css-pixel-picture' }) as { executionContextId: number };
  const read = await command('Runtime.evaluate', { contextId: executionContextId, expression: '[innerWidth, innerHeight]', returnByValue: true }) as { result?: { value?: unknown }; exceptionDetails?: unknown };
  const value = read.result?.value;
  if (read.exceptionDetails || !Array.isArray(value) || !value.every(side => typeof side === 'number' && side > 0)) throw new Error('Chrome returned no viewport size for the page');
  return { width: value[0], height: value[1] };
}

/** A PNG's width, from its header (the IHDR chunk is first). */
function pngWidth(base64: string): number {
  const header = Buffer.from(base64.slice(0, 32), 'base64');
  if (header.length < 20 || header.toString('latin1', 12, 16) !== 'IHDR') throw new Error('Chrome returned no PNG for the page scale');
  return header.readUInt32BE(16);
}
