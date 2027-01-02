/**
 * figures — the fences that are drawn rather than read: a ```mermaid diagram, a ```svg figure, a ```html-render page.
 *
 * The shared pipeline leaves each as a box holding its source (`div[data-gg-figure] > pre > code`, to-html.ts); every
 * surface that paints that HTML (the transcript, a chat bubble, a document, an App page) hands its root here. The
 * source stays in the box, hidden by `.gg-md`, and what is drawn is added beside it, so a second pass over the same
 * HTML draws the same figures.
 *
 * `layFigures` is the part that decides a box's size, with no page loaded and no diagram drawn: the transcript calls
 * it when it measures a block, so the reserved height is the painted one.
 */

import { holdOpenLayer } from '@gugu/session-shared/open-layer';
import {
  clampHtmlRenderHeight,
  htmlRenderDocument,
  htmlRenderOpeningHeight,
  htmlRenderRootCss,
  htmlRenderSurface,
  HTML_RENDER_NEAR_MARGIN,
  keepHtmlRenderPage,
  readHtmlRenderContentSize,
  readHtmlRenderLinkRequest, readHtmlRenderReplyRequest,
  readHtmlRenderControl,
  readHtmlRenderGesture,
} from '@session-chat/core/html-render/page';
import { htmlRenderView } from '@session-chat/core/html-render/view';
import { zoomCommandForKey } from '@gugu/session-shared/zoom';
import { subscribeHostTheme, svgFigure, svgPalette } from '@session-chat/core/svg/figure';

export type FigureHost = {
  labels: {
    diagram: string;
    diagramFailed: string;
    viewDiagram: string;
    viewSvg?: string;
    page: string;
    expandPage: string;
    closePage: string;
    /** Why a figure could not be drawn; without it the source alone says so. */
    svgFailed?(reason: 'too-large' | 'invalid' | 'no-viewbox'): string;
  };
  /** A diagram already drawn (never draws). */
  peekMermaid(source: string): string | null;
  /** Null: the source is no diagram. */
  renderMermaid(source: string, signal?: AbortSignal): Promise<string | null>;
  /** The height a page last reported, so a box opens at it before its page loads. */
  pageHeight(source: string, width: number): number | undefined;
  setPageHeight(source: string, width: number, height: number): void;
  /** A link clicked inside a page. */
  openLink(url: string): void;
  /** Where words a page offers go, as the reader, once they confirm them; without it a page cannot reply. */
  reply?: PageReply;
  /** A retained transcript can leave the screen without unmounting its rows. */
  watchShown?(changed: (shown: boolean) => void): () => void;
  /** Opens a drawn diagram large (`drawn`: its `<svg>` on the page); without it a diagram is not a button. */
  viewMermaid?(chart: string, drawn: HTMLElement | null): void;
  /** Opens the already themed SVG as an image, never as live SVG markup. */
  viewSvg?(svg: string, drawn: HTMLImageElement): void;
  /** Says the ratio over a page opened large while it changes, as a file view does. */
  showZoom?(on: Element, ratio: number): void;
  /**
   * A page's own address, an origin of its own (never the app's, nor another page's): the page keeps it and can script
   * the about:blank frames it makes. Without it (the web) a page is srcdoc in an opaque sandbox, where it cannot.
   */
  servePage?(): ServedPage;
};

/** `label` says over the offered words that they will go out as the reader's own. */
/** `ready`: whether the host can send right now, where that can change; without it, always. */
export type PageReply = { label: string; send: string; cancel: string; ready?(): boolean; submit(text: string): void };

/** One page's address: `address` registers this version of the page and says where to load it; `release` ends it. */
export type ServedPage = { address(page: string): Promise<string>; release(): void };

const MAXIMIZE = '<svg viewBox="0 0 24 24" width="14" height="14" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M15 3h6v6"/><path d="m21 3-7 7"/><path d="m3 21 7-7"/><path d="M9 21H3v-6"/></svg>';
const CLOSE = '<svg viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M18 6 6 18"/><path d="m6 6 12 12"/></svg>';

const boxes = (root: HTMLElement, kind: string) => root.querySelectorAll<HTMLElement>(`[data-gg-figure="${kind}"]`);
/** As the pipeline's `figureOf` reads it: the fence's text without its last line break. */
const sourceOf = (box: HTMLElement) => (box.querySelector(':scope > pre > code')?.textContent ?? '').replace(/\n$/, '');
const declaredOf = (box: HTMLElement) => (box.dataset.declared ? Number(box.dataset.declared) : undefined);

function make<K extends keyof HTMLElementTagNameMap>(tag: K, className: string, attributes: Record<string, string> = {}): HTMLElementTagNameMap[K] {
  const made = document.createElement(tag);
  made.className = className;
  for (const [name, value] of Object.entries(attributes)) made.setAttribute(name, value);
  return made;
}

/** What a box shows now, in place of what it showed before; its source stays. */
function show(box: HTMLElement, ...nodes: HTMLElement[]): void {
  for (const old of box.querySelectorAll(':scope > [data-gg-drawn]')) old.remove();
  for (const node of nodes) node.setAttribute('data-gg-drawn', '');
  box.append(...nodes);
}

function sizePage(box: HTMLElement, height: number): void {
  box.dataset.height = String(height);
  box.style.minHeight = `${height}px`;
}

/**
 * Every box at the size it will keep: a figure is its image, sized by its viewBox and coloured for the theme as it is
 * now (one that cannot be drawn shows its source), a page's box is as tall as its page last reported.
 */
export function layFigures(root: HTMLElement, pageHeight: (source: string, box: HTMLElement) => number | undefined, svgFailed?: FigureHost['labels']['svgFailed']): void {
  for (const box of boxes(root, 'svg')) {
    const figure = svgFigure(sourceOf(box), svgPalette(document.documentElement));
    if (figure.ok) {
      box.removeAttribute('data-failed');
      const image = make('img', 'gg-md-svg', { alt: '', draggable: 'false', width: String(figure.width), height: String(figure.height) });
      image.src = figure.src;
      show(box, image);
      continue;
    }
    box.dataset.failed = figure.reason;
    const why = svgFailed?.(figure.reason);
    if (!why) show(box);
    else {
      const note = make('div', 'gg-md-svg-failed', { role: 'alert' });
      note.textContent = why;
      show(box, note);
    }
  }
  for (const box of boxes(root, 'html-render')) sizePage(box, htmlRenderOpeningHeight(pageHeight(sourceOf(box), box), declaredOf(box)));
}

function drawMermaid(box: HTMLElement, host: FigureHost): () => void {
  const chart = sourceOf(box);
  const note = (text: string, failed: boolean) => {
    const label = make('span', 'gg-md-figure-note');
    label.textContent = text;
    box.toggleAttribute('data-failed', failed);
    show(box, label);
  };
  const draw = (svg: string | null) => {
    if (!svg) return note(host.labels.diagramFailed, true);
    const canvas = make('div', 'gg-md-mermaid-canvas');
    canvas.innerHTML = svg;
    box.removeAttribute('data-failed');
    show(box, canvas);
  };
  const abort = new AbortController();
  // A diagram drawn before (a scroll back, a repaint) is there with the words; a new one is drawn when the page is idle.
  const cached = host.peekMermaid(chart);
  let idle: ReturnType<typeof setTimeout> | undefined;
  if (cached) draw(cached);
  else {
    note(host.labels.diagram, false);
    idle = setTimeout(() => void host.renderMermaid(chart, abort.signal).then((svg) => abort.signal.aborted || draw(svg)), 0);
  }
  const view = host.viewMermaid;
  const unview = view && figureViewer(box, host.labels.viewDiagram, () => view(chart, box.querySelector<HTMLElement>('svg')));
  return () => {
    abort.abort();
    clearTimeout(idle);
    unview?.();
  };
}

function figureViewer(box: HTMLElement, label: string, open: () => void): () => void {
  const activate = (event: Event) => {
    if (box.hasAttribute('data-failed')) return;
    event.preventDefault();
    event.stopPropagation();
    open();
  };
  const onKey = (event: KeyboardEvent) => (event.key === 'Enter' || event.key === ' ') && activate(event);
  box.setAttribute('role', 'button');
  box.setAttribute('aria-label', label);
  box.tabIndex = 0;
  box.addEventListener('click', activate);
  box.addEventListener('keydown', onKey);
  return () => {
    box.removeEventListener('click', activate);
    box.removeEventListener('keydown', onKey);
  };
}

/** The first time a page takes focus, its transcript row joins the existing mounted range. */
export const HTML_RENDER_RETAIN_ROW = 'gugu-html-render-retain-row';

/**
 * One frame of a page, in its permanent `parent`: themed from the surface it sits on (read again when the host theme
 * flips, which reloads it), it reports the page's own height and opens its links in the host.
 * Ported from T3 Code `apps/web/src/components/chat/HtmlRenderFrame.tsx` and `HtmlRenderDialog.tsx`
 * (https://github.com/pingdotgg/t3code, MIT, Copyright (c) 2026 T3 Tools Inc.; full notice in core/html-render/page.ts).
 */
function mountPage(parent: HTMLElement, source: string, host: FigureHost, height: number, callbacks: {
  size(height: number): void;
  focus(): void;
  escape(): void;
  openLink(url: string): void;
  reply(text: string): void;
  gesture(data: unknown): void;
}) {
  // Scripts run, but the page reaches neither this window, its storage, popups nor top navigation: its origin is its own
  // address's when served (the frame only ever loads that address), else opaque.
  const served = host.servePage?.();
  const frame = make('iframe', 'gg-md-page', { title: host.labels.page, sandbox: served ? 'allow-scripts allow-same-origin' : 'allow-scripts', height: String(height) });
  let shown: string | undefined;
  const load = () => {
    const mono = getComputedStyle(document.documentElement).getPropertyValue('--font-mono').trim() || 'ui-monospace, monospace';
    const page = htmlRenderDocument(source, htmlRenderRootCss(htmlRenderSurface(parent, svgPalette(document.documentElement)), { sans: getComputedStyle(document.body).fontFamily, mono }));
    // Only a page that reads differently loads again: the theme attribute is also written with the value it has.
    if (shown === page) return;
    shown = page;
    if (!served) frame.srcdoc = page;
    else void served.address(page).then(
      (address) => { if (shown === page) frame.src = address; },
      (error: unknown) => console.error('[chat-ui] an html-render page could not be served', error),
    );
  };
  const onMessage = (event: MessageEvent) => {
    if (event.source !== frame.contentWindow) return;
    callbacks.gesture(event.data);
    const reported = readHtmlRenderContentSize(event.data);
    if (reported) return callbacks.size(reported.height);
    if (frame === frame.ownerDocument.activeElement) {
      const control = readHtmlRenderControl(event.data);
      if (control === 'focus') return callbacks.focus();
      if (control === 'escape') return callbacks.escape();
    }
    const url = readHtmlRenderLinkRequest(event.data, frame);
    if (url) callbacks.openLink(url);
    const reply = readHtmlRenderReplyRequest(event.data, frame);
    if (reply) callbacks.reply(reply);
  };
  load();
  parent.append(frame);
  window.addEventListener('message', onMessage);
  const unkeep = keepHtmlRenderPage(frame);
  const untheme = subscribeHostTheme(load);
  return {
    frame,
    unmount() {
      window.removeEventListener('message', onMessage);
      unkeep();
      untheme();
      frame.remove();
      served?.release();
    },
  };
}

function pageExpansion(wrapper: HTMLElement, host: FigureHost, frame: () => HTMLIFrameElement | undefined, reflow: () => void, retain: () => void) {
  const events = wrapper.ownerDocument.defaultView!;
  const view = htmlRenderView(wrapper, frame, host.showZoom);
  let listeners: AbortController | undefined;
  const leave = (focus: boolean) => {
    if (!wrapper.hasAttribute('popover')) return;
    if (wrapper.matches(':popover-open')) wrapper.hidePopover();
    for (const name of ['popover', 'role', 'aria-label', 'aria-modal']) wrapper.removeAttribute(name);
    listeners?.abort();
    view.close();
    reflow();
    if (focus) expand.focus({ preventScroll: true });
  };
  const onKey = (event: KeyboardEvent) => {
    const zoom = (event.ctrlKey || event.metaKey) && !event.altKey ? zoomCommandForKey(event.key) : undefined;
    if (zoom) {
      event.preventDefault();
      event.stopImmediatePropagation();
      view.command(zoom);
      return;
    }
    if (event.key !== 'Escape') return;
    event.preventDefault();
    event.stopImmediatePropagation();
    leave(true);
  };
  // A manual popover's native backdrop paints but does not take pointer events. Capture outside hits before the
  // underlying chat can take focus or act. Nothing is mounted behind (or over) the existing frame.
  const outside = (event: Event) => {
    if (wrapper.contains(event.target as Node)) return;
    event.preventDefault();
    event.stopImmediatePropagation();
    if (event.type === 'click') leave(true);
  };
  const expand = make('button', 'gg-md-html-render__expand', { type: 'button', 'aria-label': host.labels.expandPage, title: host.labels.expandPage });
  expand.innerHTML = MAXIMIZE;
  const close = make('button', 'gg-md-page-close', { type: 'button', 'aria-label': host.labels.closePage });
  close.innerHTML = CLOSE;
  const open = (event: Event) => {
    event.stopPropagation();
    wrapper.setAttribute('role', 'dialog');
    wrapper.setAttribute('aria-label', host.labels.page);
    wrapper.setAttribute('aria-modal', 'true');
    wrapper.setAttribute('popover', 'manual');
    wrapper.showPopover();
    retain();
    listeners = new AbortController();
    listeners.signal.addEventListener('abort', holdOpenLayer(wrapper.ownerDocument, 'scrim'), { once: true });
    const options = { capture: true, passive: false, signal: listeners.signal };
    events.addEventListener('keydown', onKey, options);
    for (const type of ['pointerdown', 'click', 'wheel', 'touchmove']) events.addEventListener(type, outside, options);
    view.open();
    close.focus({ preventScroll: true });
  };
  expand.addEventListener('click', open);
  close.addEventListener('click', (event) => { event.stopPropagation(); leave(true); });
  wrapper.append(close);
  return { expand, leave, view, open: () => wrapper.hasAttribute('popover') };
}

/** Asks the reader, over the page and outside its frame, before its words go out under their name. */
function replyConfirmation(wrapper: HTMLElement, host: FigureHost) {
  let bar: HTMLElement | undefined;
  let watch: ReturnType<typeof setInterval> | undefined;
  const dismiss = () => { clearInterval(watch); bar?.remove(); bar = undefined; };
  const offer = (text: string) => {
    const reply = host.reply;
    if (!reply) return;
    dismiss();
    const words = make('div', 'gg-md-page-reply__words');
    words.textContent = text;
    const label = make('span', 'gg-md-page-reply__label');
    label.textContent = reply.label;
    words.prepend(label);
    const button = (name: string, className: string, act: () => void) => {
      const made = make('button', className, { type: 'button' });
      made.textContent = name;
      made.addEventListener('click', (event) => { event.stopPropagation(); act(); });
      return made;
    };
    const ready = () => reply.ready?.() ?? true;
    // While the host cannot send, the words stay on offer and Send waits, as the composer's own button does.
    const send = button(reply.send, 'gg-md-page-reply__send', () => { if (ready()) { dismiss(); reply.submit(text); } });
    const show = () => { send.disabled = !ready(); };
    show();
    // The host says when asked, not when it changes: asked while the offer is up.
    if (reply.ready) watch = setInterval(show, 200);
    bar = make('div', 'gg-md-page-reply', { role: 'group' });
    bar.append(words, button(reply.cancel, 'gg-md-page-reply__cancel', dismiss), send);
    wrapper.append(bar);
  };
  return { offer, dismiss };
}

function drawPage(box: HTMLElement, host: FigureHost): () => void {
  const source = sourceOf(box);
  const declared = declaredOf(box);
  const opening = () => htmlRenderOpeningHeight(host.pageHeight(source, box.clientWidth), declared);
  const wrapper = make('div', 'gg-md-page-dialog');
  const confirmation = replyConfirmation(wrapper, host);
  let page: ReturnType<typeof mountPage> | null = null;
  let interacted = false;
  let visible = false;
  let near = false;
  const unload = () => { confirmation.dismiss(); page?.unmount(); page = null; };
  const restoreHeight = () => {
    if (!near && !interacted) unload();
    if (page) page.frame.height = box.dataset.height!;
  };
  const focus = () => {
    if (interacted) return;
    interacted = true;
    box.dispatchEvent(new Event(HTML_RENDER_RETAIN_ROW, { bubbles: true }));
  };
  const popup = typeof wrapper.showPopover === 'function' ? pageExpansion(wrapper, host, () => page?.frame, restoreHeight, focus) : undefined;
  show(box, wrapper, ...(popup ? [popup.expand] : []));
  const size = (reported: number) => {
    if (!page) return;
    const height = clampHtmlRenderHeight(reported);
    page.frame.height = String(height);
    if (popup?.open()) return popup.view.paint(); // Wide reports must not change the bubble or the list's scroll anchor.
    // Keyed by the width it is read back by: the page's innerWidth can round a fractional frame the other way.
    host.setPageHeight(source, box.clientWidth, reported);
    sizePage(box, height);
  };
  const observer = new IntersectionObserver((entries) => {
    if (!visible) return;
    near = entries.at(-1)!.isIntersecting;
    if (!near) {
      // An enlarged page is already in use; movement of its inline anchor must not dismiss it.
      if (!interacted) unload();
    } else if (!page) {
      const height = opening();
      sizePage(box, height);
      page = mountPage(wrapper, source, host, height, {
        size, focus,
        gesture: (data) => {
          const gesture = readHtmlRenderGesture(data);
          if (gesture) popup?.view.gesture(gesture);
        },
        escape: () => popup?.leave(true),
        openLink: (url) => { popup?.leave(true); host.openLink(url); },
        reply: (text) => { focus(); confirmation.offer(text); },
      });
    }
  }, { rootMargin: HTML_RENDER_NEAR_MARGIN });
  const shown = (show: boolean) => {
    visible = show;
    if (show) observer.observe(box);
    else {
      observer.disconnect();
      near = interacted = false;
      popup?.leave(false);
      unload();
    }
  };
  const unwatch = host.watchShown?.(shown);
  if (!unwatch) shown(true);
  return () => { unwatch?.(); shown(false); };
}

/** Draws every figure under `root`; returns the undo (stops what is loading, unloads the pages). */
export function drawFigures(root: HTMLElement, host: FigureHost): () => void {
  const lay = () => layFigures(root, (source, box) => host.pageHeight(source, box.clientWidth), host.labels.svgFailed);
  lay();
  const undo: (() => void)[] = [];
  // A figure's colours are the theme's when it was drawn: a light/dark flip draws it again.
  if (boxes(root, 'svg').length) undo.push(subscribeHostTheme(lay));
  const viewSvg = host.viewSvg;
  for (const box of boxes(root, 'svg')) {
    if (viewSvg && !box.hasAttribute('data-failed')) undo.push(figureViewer(box, host.labels.viewSvg ?? host.labels.diagram, () => {
      const image = box.querySelector<HTMLImageElement>('img.gg-md-svg');
      if (image) viewSvg(decodeURIComponent(image.src.slice(image.src.indexOf(',') + 1)), image);
    }));
  }
  for (const box of boxes(root, 'mermaid')) undo.push(drawMermaid(box, host));
  for (const box of boxes(root, 'html-render')) undo.push(drawPage(box, host));
  return () => undo.forEach((stop) => stop());
}
