/**
 * The zoom and pan of a page opened large. The live frame is scaled where it is (moving it would reload it) and its
 * dialog, which scrolls, is what pans. Wheels, pinches, drags and keys inside the sandbox never reach this document:
 * the page's bootstrap reports them as gestures (page.ts), and they are applied here.
 */

import {
  clampZoom, DOCUMENT_MAX_ZOOM, isZoomCommand, pinchZoom, ZOOM_TARGET_ATTRIBUTE, ZOOM_TARGET_EVENT, zoomForCommand,
  type ZoomCommand,
} from '@gugu/session-shared/zoom';
import { HTML_RENDER_VIEW_METHOD, type HtmlRenderGesture } from './page';

export function htmlRenderView(dialog: HTMLElement, frame: () => HTMLIFrameElement | undefined, showZoom?: (on: Element, ratio: number) => void) {
  let zoom = 1;
  let listeners: AbortController | undefined;

  /** The frame takes its scale, the room it takes to scroll over, and hears how it is being looked at. */
  const paint = () => {
    const page = frame();
    if (!page) return;
    const open = !!listeners;
    page.style.transformOrigin = zoom === 1 ? '' : '0 0';
    page.style.transform = zoom === 1 ? '' : `scale(${zoom})`;
    page.style.marginBottom = zoom === 1 ? '' : `${page.offsetHeight * (zoom - 1)}px`;
    // A page taller than its dialog is read by scrolling, so a plain wheel is left to scroll it.
    const view = open ? { zoom, long: page.offsetHeight > dialog.clientHeight } : null;
    page.contentWindow?.postMessage({ method: HTML_RENDER_VIEW_METHOD, view }, '*');
  };

  /** Zooms with the point of the page under (x, y), in this window's coordinates, staying there. */
  const zoomTo = (next: number, x?: number, y?: number) => {
    const page = frame();
    const to = clampZoom(next, 1, DOCUMENT_MAX_ZOOM);
    if (!page || to === zoom) return;
    const box = dialog.getBoundingClientRect();
    const anchorX = x ?? box.left + box.width / 2;
    const anchorY = y ?? box.top + box.height / 2;
    const before = page.getBoundingClientRect();
    const pageX = (anchorX - before.left) / zoom;
    const pageY = (anchorY - before.top) / zoom;
    zoom = to;
    paint();
    // Measured again: a dialog that grew to hold the page has moved.
    const after = page.getBoundingClientRect();
    dialog.scrollLeft += after.left + pageX * zoom - anchorX;
    dialog.scrollTop += after.top + pageY * zoom - anchorY;
    showZoom?.(dialog, zoom);
  };

  const command = (name: ZoomCommand) => zoomTo(zoomForCommand(zoom, name));

  return {
    command,
    paint,
    open() {
      listeners = new AbortController();
      const { signal } = listeners;
      dialog.setAttribute(ZOOM_TARGET_ATTRIBUTE, '');
      dialog.addEventListener(ZOOM_TARGET_EVENT, (event) => {
        const detail = (event as CustomEvent<{ command?: unknown; handled?: boolean }>).detail;
        if (!isZoomCommand(detail?.command)) return;
        detail.handled = true;
        command(detail.command);
      }, { signal });
      // Over the dialog itself (beside the frame); inside the frame the page reports it.
      dialog.addEventListener('wheel', (event) => {
        if (!event.ctrlKey && !event.metaKey) return;
        event.preventDefault();
        zoomTo(pinchZoom(zoom, event.deltaY, 1, DOCUMENT_MAX_ZOOM), event.clientX, event.clientY);
      }, { passive: false, signal });
      // A page loaded again (a theme flip) is told again.
      dialog.addEventListener('load', paint, { capture: true, signal });
      paint();
    },
    close() {
      listeners?.abort();
      listeners = undefined;
      dialog.removeAttribute(ZOOM_TARGET_ATTRIBUTE);
      zoom = 1;
      paint();
    },
    gesture(gesture: HtmlRenderGesture) {
      const page = frame();
      if (!listeners || !page) return;
      if (gesture.kind === 'command') return command(gesture.command);
      if (gesture.kind === 'pan') {
        // Screen distances are not scaled by the window's zoom, as this window's CSS pixels are.
        const window = dialog.ownerDocument.defaultView!.top!;
        const perScreen = window.innerWidth / window.outerWidth;
        dialog.scrollLeft -= gesture.dx * perScreen;
        dialog.scrollTop -= gesture.dy * perScreen;
        return;
      }
      const box = page.getBoundingClientRect();
      const next = gesture.kind === 'wheel' ? pinchZoom(zoom, gesture.deltaY, 1, DOCUMENT_MAX_ZOOM) : zoom * gesture.factor;
      zoomTo(next, box.left + gesture.x * zoom, box.top + gesture.y * zoom);
    },
  };
}
