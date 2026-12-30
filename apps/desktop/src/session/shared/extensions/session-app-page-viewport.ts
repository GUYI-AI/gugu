import type { ExtensionSurfaceMetrics } from './bridge-protocol';
type NativePageRect = { x: number; y: number; width: number; height: number };

/** The App's box and the host's clip of it are measured and rounded apart. */
const ROUNDING = 1;

/**
 * Where the page an App mounted is drawn, in the host window; null: not drawn now. Its size is the box the App gave it,
 * within the App's own surface. What the host shows of that surface never sizes it: a native view cannot be cut, so while
 * the host cuts into the box (a side panel folding over it) the page is not drawn, and keeps the size it had.
 */
export function sessionAppPageViewport(metrics: ExtensionSurfaceMetrics, rect: NativePageRect, scale: number): NativePageRect | null {
  if (!metrics.visible || metrics.occluded || !Number.isFinite(metrics.x) || !Number.isFinite(metrics.y) || !Number.isFinite(scale) || scale <= 0) return null;
  const x = metrics.x! + rect.x * scale, y = metrics.y! + rect.y * scale;
  const width = rect.width * scale, height = rect.height * scale;
  if (![x, y, width, height, x + width, y + height].every(Number.isFinite)) return null;
  const left = Math.max(metrics.x!, x), top = Math.max(metrics.y!, y);
  const right = Math.min(metrics.x! + metrics.width, x + width), bottom = Math.min(metrics.y! + metrics.height, y + height);
  if (right <= left || bottom <= top) return null;
  const clip = metrics.clip;
  if (clip && (left < clip.x - ROUNDING || top < clip.y - ROUNDING
    || right > clip.x + clip.width + ROUNDING || bottom > clip.y + clip.height + ROUNDING)) return null;
  return { x: left, y: top, width: right - left, height: bottom - top };
}
