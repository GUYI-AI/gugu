import { useEffect, useId, useRef, useState, type RefObject } from 'react';
import { createPortal } from 'react-dom';
import { htmlSelections } from './html-preview-selection';
import { useHtmlPreviewAnnotations, type HtmlPreviewAnnotationContext } from './use-html-preview-annotations';
import { PREVIEW_LINK_MESSAGE_TYPE, PREVIEW_SCROLL_MESSAGE_TYPE, PREVIEW_RESTORE_MESSAGE_TYPE, PREVIEW_RESTORED_MESSAGE_TYPE, PREVIEW_ZOOM_MESSAGE_TYPE, PREVIEW_SET_ZOOM_MESSAGE_TYPE, PREVIEW_SELECTION_MESSAGE_TYPE } from '@/session/shared/preview/preview-link-script';
import { isFileZoomCommand } from '@/session/shared/preview/file-zoom';
import { DOCUMENT_MIN_ZOOM, DOCUMENT_MAX_ZOOM, pinchZoom, clampZoom } from '@/session/shared/preview/pinch-zoom';
import { useFileZoom, zoomForCommand } from './file-content-zoom';
import { followLink } from '@/lib/guguLinks';
import { notify } from '@/lib/notices';
import { translateSessionMessage } from '@renderer/localization/locale-store';

/**
 * A link the page handed out: Gugu's own (a message, a file) opens the way it does in a chat message; the rest is the
 * host's (`onLink` answers whether it opened it). What nobody opens says so, rather than a click doing nothing.
 */
function openPreviewLink(href: string, onLink: (href: string) => boolean) {
  if (followLink(href) || onLink(href)) return;
  notify({ tier: 'error', title: translateSessionMessage('attachmentViewer.linkUnavailable', { href }) });
}

/** Keep the last page painted until its replacement has loaded and restored its scroll. */
export function HtmlPreviewSurface({ fileName, url, document: pageDocument, onLink, scrollPosition, anchor, annotation }: { fileName: string; url: string; /** A page given in place (srcdoc) rather than loaded from its address. */ document?: (url: string) => string | undefined; onLink: (href: string) => boolean; scrollPosition?: { x: number; y: number }; anchor?: { id: string }; annotation?: HtmlPreviewAnnotationContext }) {
  const id = useId();
  const rootRef = useRef<HTMLDivElement>(null);
  const [visible, setVisible] = useState(url);
  const frames = useRef(new Map<string, HTMLIFrameElement>());
  // Loaded frames whose injected script has answered (it always answers the restore posted on load). A page CSP can block it;
  // then nothing would apply the zoom, so the window zooms. Keyed by element: the inline ref below re-runs on every render.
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
  // A load's fallback belongs to its URL, not to the current link callback.
  useEffect(() => {
    if (loaded?.frame !== frames.current.get(url) || visible === url) return;
    const timer = setTimeout(() => setVisible(url), 500);
    return () => clearTimeout(timer);
  }, [loaded, url, visible]);
  useEffect(() => listenToPreviewFrames({ frames: frames.current, scripted: scripted.current, url, visible, onLink, scroll, setZoom, setVisible }),
    [url, visible, onLink, scroll, setZoom]);
  return (
    <>
      {annotations.toolbar && (annotation?.toolbar
        ? createPortal(annotations.toolbar, annotation.toolbar)
        : <div className="flex shrink-0 justify-end border-b border-border px-2 py-1">{annotations.toolbar}</div>)}
      <div ref={rootRef} className="relative min-h-0 flex-1">
        {renderPreviewFrames({ visible, url, id, fileName, pageDocument, frames: frames.current,
          scripted: scripted.current, zoom, scroll, pendingAnchor, setLoaded,
        })}
        {annotations.overlay}
      </div>
    </>
  );
}

type PreviewScroll = { x: number; y: number };
type PreviewFrameMessage = { type?: string; href?: string; x?: number; y?: number; deltaY?: number; command?: unknown };
type SetPreviewZoom = ReturnType<typeof useFileZoom>['setZoom'];

function updatePreviewSelection(frame: HTMLIFrameElement, message: unknown) {
  const pick = message as { text?: unknown; rect?: Partial<DOMRect> | null };
  const { x, y, width, height } = pick.rect ?? {};
  if (typeof pick.text === 'string' && pick.text.length > 0 && pick.text.length <= 16384
    && typeof x === 'number' && Number.isFinite(x) && typeof y === 'number' && Number.isFinite(y)
    && typeof width === 'number' && Number.isFinite(width) && width >= 0
    && typeof height === 'number' && Number.isFinite(height) && height >= 0) {
    htmlSelections.set(frame, { text: pick.text, rect: { x, y, width, height } });
  } else htmlSelections.delete(frame);
}

function markScriptedPreview(data: PreviewFrameMessage | null, frame: HTMLIFrameElement, scripted: WeakSet<HTMLIFrameElement>) {
  if (data?.type === PREVIEW_RESTORED_MESSAGE_TYPE || data?.type === PREVIEW_SCROLL_MESSAGE_TYPE || data?.type === PREVIEW_ZOOM_MESSAGE_TYPE) scripted.add(frame);
}

function openVisiblePreviewLink(data: PreviewFrameMessage | null, source: string, visible: string, frame: HTMLIFrameElement, onLink: (href: string) => boolean) {
  // @@@link-gesture - the page is anyone's HTML and can post this itself; only a person's input in it opens a link.
  // The browser tells this window of input in its frames, so a click or key inside counts and a script on its own does
  // not. Input anywhere else in the window counts too, so the input must also have left focus in this frame.
  if (data?.type === PREVIEW_LINK_MESSAGE_TYPE && source === visible && typeof data.href === 'string'
    && navigator.userActivation?.isActive && document.activeElement === frame) openPreviewLink(data.href, onLink);
}

function updateVisiblePreviewViewport(data: PreviewFrameMessage | null, source: string, visible: string, setZoom: SetPreviewZoom, scroll: PreviewScroll) {
  if (data?.type === PREVIEW_ZOOM_MESSAGE_TYPE && source === visible) {
    if (typeof data.deltaY === 'number' && Number.isFinite(data.deltaY)) setZoom(value => pinchZoom(value, data.deltaY!, DOCUMENT_MIN_ZOOM, DOCUMENT_MAX_ZOOM));
    else if (isFileZoomCommand(data.command)) {
      const command = data.command;
      setZoom(value => clampZoom(zoomForCommand(value, command), DOCUMENT_MIN_ZOOM, DOCUMENT_MAX_ZOOM));
    }
  }
  if (data?.type === PREVIEW_SCROLL_MESSAGE_TYPE && source === visible && Number.isFinite(data.x) && Number.isFinite(data.y)) {
    scroll.x = Math.max(0, data.x!);
    scroll.y = Math.max(0, data.y!);
  }
}

function listenToPreviewFrames({ frames, scripted, url, visible, onLink, scroll, setZoom, setVisible }: {
  frames: Map<string, HTMLIFrameElement>;
  scripted: WeakSet<HTMLIFrameElement>;
  url: string;
  visible: string;
  onLink: (href: string) => boolean;
  scroll: PreviewScroll;
  setZoom: SetPreviewZoom;
  setVisible: (url: string) => void;
}): () => void {
  function onMessage(event: MessageEvent) {
    const [source, frame] = [...frames].find(([, frame]) => frame.contentWindow === event.source) ?? [];
    if (!source || !frame) return;
    const data = event.data as PreviewFrameMessage | null;
    if (data?.type === PREVIEW_SELECTION_MESSAGE_TYPE && source === visible) updatePreviewSelection(frame, event.data);
    markScriptedPreview(data, frame, scripted);
    openVisiblePreviewLink(data, source, visible, frame, onLink);
    updateVisiblePreviewViewport(data, source, visible, setZoom, scroll);
    if (data?.type === PREVIEW_RESTORED_MESSAGE_TYPE && source === url) {
      setVisible(url);
    }
  }
  window.addEventListener('message', onMessage);
  return () => window.removeEventListener('message', onMessage);
}

function renderPreviewFrames({ visible, url, id, fileName, pageDocument, frames, scripted, zoom, scroll, pendingAnchor, setLoaded }: {
  visible: string;
  url: string;
  id: string;
  fileName: string;
  pageDocument?: (url: string) => string | undefined;
  frames: Map<string, HTMLIFrameElement>;
  scripted: WeakSet<HTMLIFrameElement>;
  zoom: number;
  scroll: PreviewScroll;
  pendingAnchor: RefObject<string | undefined>;
  setLoaded: (loaded: { frame: HTMLIFrameElement }) => void;
}) {
  return [...new Set([visible, url])].map(source => (
    <iframe
      key={source}
      ref={frame => { if (frame) frames.set(source, frame); else frames.delete(source); }}
      title={fileName}
      data-html-preview-frame=""
      name={`gugu-preview-${id}-${source}`}
      {...(pageDocument ? { srcDoc: pageDocument(source) } : { src: source })}
      // Keep the existing opaque sandbox; scroll/link messages never grant same-origin access.
      sandbox="allow-scripts"
      className={`absolute inset-0 h-full w-full border-0 bg-[var(--bg-primary)] ${source === visible ? 'visible' : 'invisible'}`}
      onLoad={(event) => {
        if (source !== url) return;
        scripted.delete(event.currentTarget);
        htmlSelections.delete(event.currentTarget);
        frames.get(source)?.contentWindow?.postMessage({ type: PREVIEW_SET_ZOOM_MESSAGE_TYPE, zoom }, '*');
        frames.get(source)?.contentWindow?.postMessage({ type: PREVIEW_RESTORE_MESSAGE_TYPE, ...(pendingAnchor.current === undefined ? scroll : { anchor: pendingAnchor.current }) }, '*');
        pendingAnchor.current = undefined;
        // A page's own CSP can block the injected script. Still reveal that page after load.
        setLoaded({ frame: event.currentTarget });
      }}
    />
  ));
}
