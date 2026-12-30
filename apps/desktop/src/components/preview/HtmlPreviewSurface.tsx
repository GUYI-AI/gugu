import { useEffect, useId, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { HTML_SELECTION_EVENT, htmlSelections } from './html-preview-selection';
import { useHtmlPreviewAnnotations, type HtmlPreviewAnnotationContext } from './use-html-preview-annotations';
import { PREVIEW_LINK_MESSAGE_TYPE, PREVIEW_SCROLL_MESSAGE_TYPE, PREVIEW_RESTORE_MESSAGE_TYPE, PREVIEW_RESTORED_MESSAGE_TYPE, PREVIEW_ZOOM_MESSAGE_TYPE, PREVIEW_SET_ZOOM_MESSAGE_TYPE, PREVIEW_SELECTION_MESSAGE_TYPE } from '@/session/shared/preview/preview-link-script';
import { isFileZoomCommand } from '@/session/shared/preview/file-zoom';
import { isPhonePreviewPageUrl, isPreviewPageUrl } from '@/session/shared/preview/preview-url';
import { DOCUMENT_MIN_ZOOM, DOCUMENT_MAX_ZOOM, pinchZoom, clampZoom } from '@/session/shared/preview/pinch-zoom';
import { useFileZoom, zoomForCommand } from './file-content-zoom';
import { followLink } from '@/lib/guguLinks';
import { notify } from '@/lib/notices';
import { translateSessionMessage } from '@renderer/localization/locale-store';

// Gugu links follow the chat behavior; the host handles other links. If neither opens it, tell the user.
function openPreviewLink(href: string, onLink: (href: string) => boolean) {
  if (followLink(href) || onLink(href)) return;
  notify({ tier: 'error', title: translateSessionMessage('attachmentViewer.linkUnavailable', { href }) });
}

/** Keep the last page painted until its replacement has loaded and restored its scroll. */
export function HtmlPreviewSurface({ fileName, url, document: pageDocument, onLink, scrollPosition, anchor, annotation }: { fileName: string; url: string; /** A page given in place (srcdoc) rather than loaded from its address. */ document?: (url: string) => string | undefined; onLink: (href: string) => boolean; scrollPosition?: { x: number; y: number }; anchor?: { id: string }; annotation?: HtmlPreviewAnnotationContext }) {
  const id = useId();
  const rootRef = useRef<HTMLDivElement>(null);
  const [visible, setVisible] = useState(url);
  // The shell stays out of the page's reach: scroll and link messages do not grant same-origin access (see `sandbox` below).
  const frames = useRef(new Map<string, HTMLIFrameElement>());
  // Key readiness by frame. The inline ref can run again on any render, independently of a frame's restore reply.
  // A frame blocked by its CSP cannot apply document zoom, so fall back to window zoom.
  const scripted = useRef(new WeakSet<HTMLIFrameElement>());
  const { zoom, setZoom } = useFileZoom('html', rootRef, command => {
    const frame = frames.current.get(visible);
    if (!frame || !scripted.current.has(frame)) return false;
    setZoom(value => clampZoom(zoomForCommand(value, command), DOCUMENT_MIN_ZOOM, DOCUMENT_MAX_ZOOM));
  });
  const [loaded, setLoaded] = useState<{ frame: HTMLIFrameElement }>();
  const annotations = useHtmlPreviewAnnotations({
    context: annotation, root: rootRef, frames, source: visible, ready: !!loaded, id,
  });
  const localScroll = useRef({ x: 0, y: 0 });
  const scroll = scrollPosition ?? localScroll.current;
  // A link's anchor: the page shown now scrolls to it; one still loading goes there instead of the kept position.
  const pendingAnchor = useRef<string | undefined>(undefined);
  useEffect(() => {
    if (!anchor) return;
    const frame = frames.current.get(url);
    if (visible === url && frame && scripted.current.has(frame)) frame.contentWindow?.postMessage({ type: PREVIEW_RESTORE_MESSAGE_TYPE, anchor: anchor.id }, '*');
    else pendingAnchor.current = anchor.id;
    // eslint-disable-next-line react-hooks/exhaustive-deps -- only a newly named anchor moves the page
  }, [anchor]);
  useEffect(() => {
    frames.current.get(visible)?.contentWindow?.postMessage({ type: PREVIEW_SET_ZOOM_MESSAGE_TYPE, zoom }, '*');
  }, [zoom, visible]);
  useEffect(() => {
    if (loaded?.frame !== frames.current.get(url) || visible === url) return;
    const timer = setTimeout(() => setVisible(url), 500);
    return () => clearTimeout(timer);
  }, [loaded, url, visible]);
  useEffect(() => {
    function onMessage(event: MessageEvent) {
      const [source, frame] = [...frames.current].find(([, frame]) => frame.contentWindow === event.source) ?? [];
      if (!source || !frame) return;
      const data = event.data as PreviewFrameMessage | null;
      const type = data?.type;
      if (type === PREVIEW_RESTORED_MESSAGE_TYPE || type === PREVIEW_SCROLL_MESSAGE_TYPE || type === PREVIEW_ZOOM_MESSAGE_TYPE) scripted.current.add(frame);
      if (source === visible) handleVisibleMessage(data, frame, onLink, setZoom, scroll);
      if (type === PREVIEW_RESTORED_MESSAGE_TYPE && source === url) setVisible(url);
    }
    // A sandbox posts to its own parent window, including when the preview lives in a portal.
    const parent = rootRef.current?.ownerDocument.defaultView;
    parent?.addEventListener('message', onMessage);
    return () => parent?.removeEventListener('message', onMessage);
  }, [url, visible, onLink, scroll, setZoom]);
  return <>
    {annotations.toolbar && (annotation?.toolbar ? createPortal(annotations.toolbar, annotation.toolbar)
      : <div className="flex shrink-0 justify-end border-b border-border px-2 py-1">{annotations.toolbar}</div>)}
    <div ref={rootRef} className="relative min-h-0 flex-1">
      {[...new Set([visible, url])].map(source => <iframe key={source}
        ref={frame => { if (frame) frames.current.set(source, frame); else frames.current.delete(source); }}
        title={fileName} data-html-preview-frame="" name={`gugu-preview-${id}-${source}`}
        {...(pageDocument ? { srcDoc: pageDocument(source) } : { src: source })}
        // A page at its own preview address (`gugu-preview://<id>`, the phone's `https://<id>.preview.gugu.invalid`) keeps that
        // origin, a new one for each preview and never the app's: a stage that writes its demo into an about:blank iframe of
        // its own needs it, as a browser tab would give it.
        // A page without such an address (srcdoc, a blob: the app made) would take the app's origin, so it stays opaque.
        sandbox={!pageDocument && (isPreviewPageUrl(source) || isPhonePreviewPageUrl(source)) ? 'allow-scripts allow-same-origin' : 'allow-scripts'}
        // The author's page, painted as a browser tab would: a page that sets no colors is light whatever the app's theme
        // (a frame's canvas is transparent, so our dark background would sit under its default black text). A page that
        // asks for `color-scheme: dark` still gets its dark canvas.
        className={`absolute inset-0 h-full w-full border-0 bg-[color:Canvas] [color-scheme:light] ${source === visible ? 'visible' : 'invisible'}`}
        onLoad={event => {
          if (source !== url) return;
          const frame = event.currentTarget;
          scripted.current.delete(frame);
          htmlSelections.delete(frame);
          const target = frames.current.get(source)?.contentWindow;
          target?.postMessage({ type: PREVIEW_SET_ZOOM_MESSAGE_TYPE, zoom }, '*');
          target?.postMessage({ type: PREVIEW_RESTORE_MESSAGE_TYPE, ...(pendingAnchor.current === undefined ? scroll : { anchor: pendingAnchor.current }) }, '*');
          pendingAnchor.current = undefined;
          setLoaded({ frame });
        }}
      />)}
      {annotations.overlay}
    </div>
  </>;
}

type PreviewScroll = { x: number; y: number };
type PreviewFrameMessage = { type?: string; href?: string; x?: number; y?: number; deltaY?: number; command?: unknown };
type SetPreviewZoom = ReturnType<typeof useFileZoom>['setZoom'];

function updatePreviewSelection(frame: HTMLIFrameElement, message: unknown) {
  const pick = message as { text?: unknown; rect?: Partial<DOMRect> | null; held?: unknown };
  const { x, y, width, height } = pick.rect ?? {};
  if (typeof pick.text === 'string' && pick.text.length > 0 && pick.text.length <= 16384
    && typeof x === 'number' && Number.isFinite(x) && typeof y === 'number' && Number.isFinite(y)
    && typeof width === 'number' && Number.isFinite(width) && width >= 0
    && typeof height === 'number' && Number.isFinite(height) && height >= 0) {
    htmlSelections.set(frame, { text: pick.text, rect: { x, y, width, height }, held: pick.held === true });
  } else htmlSelections.delete(frame);
  frame.dispatchEvent(new Event(HTML_SELECTION_EVENT, { bubbles: true }));
}

function handleVisibleMessage(data: PreviewFrameMessage | null, frame: HTMLIFrameElement, onLink: (href: string) => boolean,
  setZoom: SetPreviewZoom, scroll: PreviewScroll) {
  switch (data?.type) {
    case PREVIEW_SELECTION_MESSAGE_TYPE:
      updatePreviewSelection(frame, data);
      break;
    case PREVIEW_LINK_MESSAGE_TYPE:
      // @@@link-gesture — Untrusted HTML can post this message itself. Require active user input and focus in its frame.
      if (typeof data.href === 'string' && frame.ownerDocument.defaultView?.navigator.userActivation?.isActive && frame.ownerDocument.activeElement === frame) openPreviewLink(data.href, onLink);
      break;
    case PREVIEW_ZOOM_MESSAGE_TYPE: {
      const { deltaY, command } = data;
      if (typeof deltaY === 'number' && Number.isFinite(deltaY)) setZoom(value => pinchZoom(value, deltaY, DOCUMENT_MIN_ZOOM, DOCUMENT_MAX_ZOOM));
      else if (isFileZoomCommand(command)) setZoom(value => clampZoom(zoomForCommand(value, command), DOCUMENT_MIN_ZOOM, DOCUMENT_MAX_ZOOM));
      break;
    }
    case PREVIEW_SCROLL_MESSAGE_TYPE:
      if (Number.isFinite(data.x) && Number.isFinite(data.y)) {
        scroll.x = Math.max(0, data.x!);
        scroll.y = Math.max(0, data.y!);
      }
  }
}
