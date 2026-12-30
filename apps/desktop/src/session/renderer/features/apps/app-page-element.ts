import { rpc, events } from '@renderer/lib/ipc';
import { log } from '@renderer/utils/logger';
import { appPageEventChannel, type AppPageEvent } from '@shared/events/appPageEvents';
import type { BrowserWebviewElement } from '@renderer/features/browser/browser-webview-types';
import { forgetPageFocus, guardHostFocus, notePageFocus } from '@renderer/features/browser/browser-host-focus';
import { PagePlaceholder } from '@renderer/features/browser/page-placeholder';

/**
 * The box in the UI where an App page is (@@@app-page-view): it answers as a `<webview>` does (its events, its id,
 * reload, focus, zoom), and the page itself is a view the main process places over it.
 */
export function openAppPage(element: HTMLElement, page: { partition: string; url: string }): { element: BrowserWebviewElement; close(): void } {
  const pageId = crypto.randomUUID();
  const doc = element.ownerDocument;
  const windowName = doc.defaultView!.name;
  guardHostFocus(doc.defaultView!);
  element.setAttribute('data-app-page', '');
  element.setAttribute('data-browser-page', pageId);
  element.tabIndex = -1;
  let webContentsId: number | null = null;
  let closed = false;
  const report = (error: unknown) => log.warn('An App page could not be reached', error);
  const rectOf = () => {
    const box = element.getBoundingClientRect();
    return { x: box.left, y: box.top, width: box.width, height: box.height };
  };
  // The colour under the page is the pane's (app-page-views.ts).
  const groundOf = () => doc.defaultView!.getComputedStyle(element).backgroundColor;
  let laid: Parameters<typeof rpc.extensions.layoutPage>[0] | null = null;
  const placeholder = new PagePlaceholder(element, {
    browserId: pageId,
    visible: false,
    covered: () => false,
    unseen: () => !!element.closest('[data-agent-stage]'),
    clips: true,
    report: (mode, rect) => rpc.extensions.layoutPage(laid = {
      pageId,
      windowName,
      mode,
      rect: rect ? { x: rect.left, y: rect.top, width: rect.width, height: rect.height } : null,
      ground: groundOf(),
      radius: parseFloat(doc.defaultView!.getComputedStyle(element.closest('[data-extension-view]') ?? element).borderBottomLeftRadius) || 0,
    }),
    snapshot: () => rpc.extensions.snapshotPage(pageId),
  });

  // A theme change moves nothing, so the placeholder says nothing of it: the last layout is sent again in the new colour.
  const themed = new doc.defaultView!.MutationObserver(() => {
    const ground = groundOf();
    if (!laid || laid.ground === ground) return;
    void rpc.extensions.layoutPage(laid = { ...laid, ground }).catch(report);
  });
  themed.observe(doc.documentElement, { attributes: true, attributeFilter: ['data-theme'] });
  themed.observe(doc.head, { childList: true, subtree: true, characterData: true }); // a theme pack's stylesheet

  const hostFocus = HTMLElement.prototype.focus;
  const receive = ({ type, detail }: AppPageEvent) => {
    if (type === 'focus') {
      // The person went into the page. A driver's input leaves the window's keyboard where it was.
      if (doc.hasFocus()) return;
      notePageFocus(pageId, windowName, true);
      element.ownerDocument.defaultView!.HTMLElement.prototype.focus.call(element, { preventScroll: true });
      // What closes on a press outside hears it (guest-press.ts).
      element.dispatchEvent(new PointerEvent('pointerdown', { bubbles: false, composed: true, pointerType: 'mouse', isPrimary: true }));
      return;
    }
    if (type === 'blur') {
      notePageFocus(pageId, windowName, false);
      placeholder.takePicture();
      return;
    }
    if (type === 'input-idle' || type === 'did-finish-load') placeholder.takePicture();
    if (type !== 'input-idle') element.dispatchEvent(Object.assign(new Event(type), detail));
  };
  // Events may arrive before the call that made the page has answered with its id.
  const early: AppPageEvent[] = [];
  const stopEvents = events.on(appPageEventChannel, (event) => {
    if (event.pageId !== pageId) return;
    if (webContentsId === null) early.push(event);
    else receive(event);
  });

  const view = Object.assign(element, {
    getWebContentsId() {
      if (webContentsId === null) throw new Error('The App page is not there yet');
      return webContentsId;
    },
    reload: () => { void rpc.extensions.pageCommand({ pageId, command: 'reload' }).catch(report); },
    focus(options?: FocusOptions) {
      hostFocus.call(element, options);
      void rpc.extensions.pageCommand({ pageId, command: 'focus' }).catch(report);
    },
    setZoomFactor: (factor: number) => { void rpc.extensions.setPageZoom({ pageId, factor }).catch(report); },
  }) as unknown as BrowserWebviewElement;

  void rpc.extensions.mountPage({ pageId, ...page, windowName, rect: rectOf() }).then((result) => {
    if (closed) return;
    if (!result.success) {
      element.dispatchEvent(Object.assign(new Event('did-fail-load'), { errorCode: -2, errorDescription: result.error, isMainFrame: true }));
      return;
    }
    webContentsId = result.webContentsId;
    for (const event of early.splice(0)) receive(event);
    placeholder.start();
  }).catch(report);
  const stopPlacing = placeholder.setVisible(true);

  return {
    element: view,
    close() {
      if (closed) return;
      closed = true;
      stopPlacing?.();
      themed.disconnect();
      placeholder.dispose();
      stopEvents();
      forgetPageFocus(pageId);
      element.style.backgroundImage = '';
      void rpc.extensions.releasePage(pageId).catch(report);
    },
  };
}
