import type { ExtensionSurfaceCover, ExtensionSurfaceMetrics } from '@shared/extensions/bridge-protocol';
import type { ElementBox as Box } from '@/lib/elementVisibility';
import { isBrowserPageOccluded } from '../browser/browser-page-occlusion';

const edges = (b: Box) => ({ x: b.left, y: b.top, right: b.left + b.width, bottom: b.top + b.height });

/**
 * Only the trusted renderer measures native embedding bounds; App HTML cannot enlarge this box. `occluded`: the last sample,
 * for a placing that only follows the page as it moves (no hit test then; overlays coming and going are sampled on their own).
 */
export function nativeAppSurfaceMetrics(element: HTMLElement, clipElement: HTMLElement, visible: boolean,
  width: number, height: number, occluded?: boolean, placed?: { page: Box; clip: Box }, cover?: ExtensionSurfaceCover): ExtensionSurfaceMetrics {
  // `placed`: the page's and the clip's boxes as the caller has just placed them (viewport px). Read back off the elements
  // right after those writes, each would lay the whole page out again in the middle of a moving panel's frame.
  const box = placed ? edges(placed.page) : element.getBoundingClientRect(), clip = placed ? edges(placed.clip) : clipElement.getBoundingClientRect();
  const doc = element.ownerDocument, win = doc.defaultView!;
  const x = Math.max(0, clip.x, box.x), y = Math.max(0, clip.y, box.y);
  const clipped = { x, y, width: Math.max(0, Math.min(win.innerWidth, clip.right, box.right) - x),
    height: Math.max(0, Math.min(win.innerHeight, clip.bottom, box.bottom) - y) };
  const shown = visible && clipped.width > 0 && clipped.height > 0;
  return { visible: shown,
    occluded: shown && (occluded ?? isBrowserPageOccluded(element, { left: x, top: y, width: clipped.width, height: clipped.height })),
    width, height, x: box.x, y: box.y, clip: clipped, ...(cover ? { cover } : {}) };
}

/**
 * @@@page-cover — the host controls drawn over a page's edges, as the place the page is put in says them (`--page-cover-top`,
 * `--page-cover-right`, `--page-cover-bottom`, written by whoever draws them: the chat workspace's full view). Read off the
 * slot's own style, so a page anywhere under that place is told, and nothing is told while nothing covers it.
 */
export function pageCover(style: CSSStyleDeclaration): ExtensionSurfaceCover | undefined {
  const px = (edge: string) => Math.round(parseFloat(style.getPropertyValue(`--page-cover-${edge}`)) || 0);
  const cover = { top: px('top'), right: px('right'), bottom: px('bottom') };
  return cover.top || cover.right || cover.bottom ? cover : undefined;
}

/** Menus/toasts/drag layers sit below native views. Hide that view while they occlude its App. */
export function observeNativeSurfaceOcclusion(report: () => void, doc: Document = document): () => void {
  const observer = new MutationObserver(report);
  observer.observe(doc.body, { childList: true });
  observer.observe(doc.documentElement, { attributes: true, attributeFilter: ['data-gugu-dragging'] });
  const timer = window.setInterval(report, 250);
  return () => { observer.disconnect(); window.clearInterval(timer); };
}
