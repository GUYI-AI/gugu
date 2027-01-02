import { browserAnnotationScript, type BrowserAnnotationInspection, type BrowserAnnotationTarget } from '@shared/browser-annotation';
import type { HtmlPreviewAnnotationRequest } from '@shared/preview/html-preview-annotation';
import { isPreviewPageUrl } from '@shared/preview/preview-url';
import { resolveBrowserHostWindow } from './placed-page';

/** The named iframe is kept in its opaque sandbox. Only the host reads and captures its visible contents. */
export async function inspectHtmlPreviewAnnotation(args: HtmlPreviewAnnotationRequest, senderId: number): Promise<BrowserAnnotationInspection> {
  const host = resolveBrowserHostWindow(args.windowName);
  if (!host || host.isDestroyed() || host.webContents.id !== senderId || !isPreviewPageUrl(args.url)) throw new Error('The HTML preview is unavailable');
  const contents = host.webContents;
  const frame = contents.mainFrame.frames.find(child => child.name === args.frameName && child.url === args.url);
  if (!frame || frame.detached) throw new Error('The selected HTML preview is no longer open');
  const target = await frame.executeJavaScript(browserAnnotationScript(args.query, args.capture)) as BrowserAnnotationTarget;
  if (!args.capture) return { target };
  const changed = (expected: { url: string }) => frame.detached || frame.url !== expected.url;
  if (changed(target) || frame.url !== args.url) throw new Error('The HTML preview changed during selection');
  const zoom = contents.getZoomFactor();
  const [maxWidth, maxHeight] = host.getContentSize();
  const axis = (origin: number, size: number, limit: number): [number, number] => {
    const start = Math.floor(origin * zoom), end = Math.ceil((origin + size) * zoom);
    if (![start, end].every(Number.isSafeInteger) || start < 0 || end > limit + 1 || end <= start)
      throw new Error('The HTML preview is outside its window');
    return [start, end - start];
  };
  const [x, width] = axis(args.bounds.x, args.bounds.width, maxWidth);
  const [y, height] = axis(args.bounds.y, args.bounds.height, maxHeight);
  const image = await contents.capturePage({ x, y, width, height }, { stayHidden: true });
  if (image.isEmpty() || changed(args)) throw new Error('Could not capture the HTML preview');
  return { target, screenshot: image.toDataURL() };
}
