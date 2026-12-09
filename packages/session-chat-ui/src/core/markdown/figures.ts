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

import {
  clampHtmlRenderHeight,
  htmlRenderDocument,
  htmlRenderOpeningHeight,
  htmlRenderRootCss,
  htmlRenderSurface,
  HTML_RENDER_NEAR_MARGIN,
  keepHtmlRenderPage,
  readHtmlRenderContentSize,
  readHtmlRenderLinkRequest,
} from '@session-chat/core/html-render/page';
import { subscribeHostTheme, svgFigure, svgPalette } from '@session-chat/core/svg/figure';

export type FigureHost = {
  labels: {
    diagram: string;
    diagramFailed: string;
    viewDiagram: string;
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
  /** The host's popup layer, outside pane-local stacking contexts. */
  popupContainer?(): HTMLElement | undefined;
  /** Let a retained transcript dismiss an expanded page when its anchor becomes hidden. */
  onExpandedPage?(dismiss: () => void): () => void;
  /** Opens a drawn diagram large (`drawn`: its `<svg>` on the page); without it a diagram is not a button. */
  viewMermaid?(chart: string, drawn: HTMLElement | null): void;
};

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
  if (!view) return () => (abort.abort(), clearTimeout(idle));
  const open = (event: Event) => {
    event.preventDefault();
    event.stopPropagation();
    view(chart, box.querySelector<HTMLElement>('svg'));
  };
  const onKey = (event: KeyboardEvent) => (event.key === 'Enter' || event.key === ' ') && open(event);
  box.setAttribute('role', 'button');
  box.setAttribute('aria-label', host.labels.viewDiagram);
  box.tabIndex = 0;
  box.addEventListener('click', open);
  box.addEventListener('keydown', onKey);
  return () => {
    abort.abort();
    clearTimeout(idle);
    box.removeEventListener('click', open);
    box.removeEventListener('keydown', onKey);
  };
}

/**
 * One frame of a page, before `before` in `parent`: themed from the surface it sits on (read again when the host theme
 * flips, which reloads it), it reports the page's own height and opens its links in the host.
 * Ported from T3 Code `apps/web/src/components/chat/HtmlRenderFrame.tsx` and `HtmlRenderDialog.tsx`
 * (https://github.com/pingdotgg/t3code, MIT, Copyright (c) 2026 T3 Tools Inc.; full notice in core/html-render/page.ts).
 */
function mountPage(parent: HTMLElement, before: Node | null, source: string, host: FigureHost, height: number, onSize: (size: { width: number; height: number }) => void) {
  // An opaque sandbox: scripts run, but the page reaches neither this window, its storage, popups nor top navigation.
  const frame = make('iframe', 'gg-md-page', { title: host.labels.page, sandbox: 'allow-scripts', height: String(height) });
  const load = () => {
    const mono = getComputedStyle(document.documentElement).getPropertyValue('--font-mono').trim() || 'ui-monospace, monospace';
    const page = htmlRenderDocument(source, htmlRenderRootCss(htmlRenderSurface(parent, svgPalette(document.documentElement)), { sans: getComputedStyle(document.body).fontFamily, mono }));
    // Only a page that reads differently loads again: the theme attribute is also written with the value it has.
    if (frame.srcdoc !== page) frame.srcdoc = page;
  };
  const onMessage = (event: MessageEvent) => {
    if (event.source !== frame.contentWindow) return;
    const reported = readHtmlRenderContentSize(event.data);
    if (reported && reported.width === frame.clientWidth) return onSize(reported);
    const url = readHtmlRenderLinkRequest(event.data, frame);
    if (url) host.openLink(url);
  };
  parent.insertBefore(frame, before);
  load();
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
    },
  };
}

function drawPage(box: HTMLElement, host: FigureHost): () => void {
  const source = sourceOf(box);
  const declared = declaredOf(box);
  const opening = () => htmlRenderOpeningHeight(host.pageHeight(source, box.clientWidth), declared);
  const expand = make('button', 'gg-md-html-render__expand', { type: 'button', 'aria-label': host.labels.expandPage, title: host.labels.expandPage });
  expand.innerHTML = MAXIMIZE;
  show(box, expand);

  // The frame is mounted only while the box is near the viewport: a page loads just before it scrolls in and unloads
  // once it is past, so a long chat runs no page it is not showing. The box keeps its height either way.
  let page: ReturnType<typeof mountPage> | null = null;
  const observer = new IntersectionObserver((entries) => {
    const near = entries[entries.length - 1]!.isIntersecting;
    if (!near) {
      page?.unmount();
      page = null;
    } else if (!page) {
      const initialHeight = opening();
      sizePage(box, initialHeight);
      page = mountPage(box, expand, source, host, initialHeight, ({ width, height: reported }) => {
        host.setPageHeight(source, width, reported);
        const height = clampHtmlRenderHeight(reported);
        sizePage(box, height);
        if (page) page.frame.height = String(height);
      });
    }
  }, { rootMargin: HTML_RENDER_NEAR_MARGIN });
  observer.observe(box);

  // Expanded pages share the host's window overlay rather than the clipped transcript pane.
  let shut: (() => void) | null = null;
  expand.addEventListener('click', (event) => {
    event.stopPropagation();
    const backdrop = make('div', 'gg-md-page-backdrop', { role: 'presentation' });
    const dialog = make('div', 'gg-md-page-dialog', { role: 'dialog', 'aria-modal': 'true', 'aria-label': host.labels.page });
    const close = make('button', 'gg-md-page-close', { type: 'button', 'aria-label': host.labels.closePage });
    close.innerHTML = CLOSE;
    backdrop.append(dialog);
    dialog.append(close);
    (host.popupContainer?.() ?? box.ownerDocument.body).append(backdrop);
    const large = mountPage(dialog, null, source, host, clampHtmlRenderHeight(opening()), ({ height }) => (large.frame.height = String(clampHtmlRenderHeight(height))));
    let unregister: (() => void) | undefined;
    shut = () => {
      unregister?.();
      large.unmount();
      backdrop.remove();
      shut = null;
    };
    unregister = host.onExpandedPage?.(() => shut?.());
    const leave = () => (shut?.(), expand.focus());
    backdrop.addEventListener('click', (click) => click.target === backdrop && leave());
    // Escape is the open dialog's own key: focus starts on its close button, so the key reaches it.
    dialog.addEventListener('keydown', (key) => key.key === 'Escape' && leave());
    close.addEventListener('click', leave);
    close.focus();
  });

  return () => {
    observer.disconnect();
    page?.unmount();
    shut?.();
  };
}

/** Draws every figure under `root`; returns the undo (stops what is loading, unloads the pages). */
export function drawFigures(root: HTMLElement, host: FigureHost): () => void {
  const lay = () => layFigures(root, (source, box) => host.pageHeight(source, box.clientWidth), host.labels.svgFailed);
  lay();
  const undo: (() => void)[] = [];
  // A figure's colours are the theme's when it was drawn: a light/dark flip draws it again.
  if (boxes(root, 'svg').length) undo.push(subscribeHostTheme(lay));
  for (const box of boxes(root, 'mermaid')) undo.push(drawMermaid(box, host));
  for (const box of boxes(root, 'html-render')) undo.push(drawPage(box, host));
  return () => undo.forEach((stop) => stop());
}
