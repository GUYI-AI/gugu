import { describe, expect, it, vi } from 'vitest';
import { cssPixelScreenshot } from './css-pixel-screenshot';

/** A PNG header that says it is `width` pixels wide: all the probe reads. */
function png(width: number) {
  const header = Buffer.alloc(24);
  Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]).copy(header);
  header.writeUInt32BE(13, 8); header.write('IHDR', 12, 'latin1'); header.writeUInt32BE(width, 16);
  return header.toString('base64');
}

/** Chrome as a page shows itself: `layout` is what the layout metrics say, `pixels` how many pixels a CSS pixel is drawn with. */
function chrome({ pixels, layout }: { pixels: number; layout: number }) {
  return vi.fn(async (method: string, params: Record<string, unknown> = {}) => {
    if (method === 'Page.getLayoutMetrics') return {
      cssLayoutViewport: { pageX: 0, pageY: 500, clientWidth: 400, clientHeight: 800 },
      layoutViewport: { pageX: 0, pageY: 500, clientWidth: 400 * layout, clientHeight: 800 * layout },
      cssContentSize: { x: 0, y: 0, width: 400, height: 3000 },
    };
    if (method !== 'Page.captureScreenshot') throw new Error(`Unexpected ${method}`);
    const clip = params.clip as { width: number; scale: number } | undefined;
    return { data: png(Math.round((clip?.width ?? 400) * (clip?.scale ?? 1) * pixels)) };
  });
}
const finalClip = (command: ReturnType<typeof chrome>) => command.mock.calls.at(-1)![1]!.clip;

describe('an agent\'s picture of a page is in CSS pixels', () => {
  it('on a page whose 2x scale is emulated, where the layout metrics are in CSS pixels too', async () => {
    // The standalone browser's pages: the layout viewport says 400 as the CSS one does, yet Chrome draws 2 pixels per CSS pixel.
    const command = chrome({ pixels: 2, layout: 1 });
    await cssPixelScreenshot(command, { format: 'png' });
    expect(finalClip(command)).toEqual({ x: 0, y: 500, width: 400, height: 800, scale: 0.5 });
  });

  it('on a display that is 2x itself, and at 1x', async () => {
    const retina = chrome({ pixels: 2, layout: 2 });
    await cssPixelScreenshot(retina, { format: 'png' });
    expect(finalClip(retina)).toMatchObject({ width: 400, height: 800, scale: 0.5 });
    const plain = chrome({ pixels: 1, layout: 1 });
    await cssPixelScreenshot(plain, { format: 'jpeg', quality: 80 });
    expect(plain.mock.calls.at(-1)![1]).toEqual({ format: 'jpeg', quality: 80, clip: { x: 0, y: 500, width: 400, height: 800, scale: 1 } });
  });

  it('pictures the whole page when the agent asks beyond the viewport', async () => {
    const command = chrome({ pixels: 2, layout: 1 });
    await cssPixelScreenshot(command, { format: 'png', captureBeyondViewport: true });
    expect(command.mock.calls.at(-1)![1]).toEqual({ format: 'png', captureBeyondViewport: true, clip: { x: 0, y: 0, width: 400, height: 3000, scale: 0.5 } });
  });

  it('passes a capture the agent clipped itself as it asked', async () => {
    const command = chrome({ pixels: 2, layout: 1 });
    const params = { format: 'png', clip: { x: 10, y: 20, width: 30, height: 40, scale: 0.5 } };
    await cssPixelScreenshot(command, params);
    expect(command.mock.calls).toEqual([['Page.captureScreenshot', params]]);
  });
});
