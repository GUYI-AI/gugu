/**
 * layout.ts — lay an html block out offscreen and read its box.
 *
 * Same contract as display math: the markup that is measured here is the markup
 * that gets painted, under the same classes, font and width, so the reserved
 * height and the painted height are one measurement. The block's font comes from
 * the chat theme, the typography (line height included) from `.gg-md`.
 *
 * Two readings per block: the height at the row width, and the natural width
 * (widest line, capped at the row width) that the user pill hugs.
 *
 * Requires a DOM, like pretext and the math typesetter.
 */

import '@gugu/session-shared/markdown.css';
import 'katex/dist/katex.min.css';
import type { ResolvedTheme } from '@session-chat/core/config';
import type { HtmlLeafLayout } from '@session-chat/core/layout/layout-types';
import type { HtmlBlock } from '@session-chat/core/markdown/document';
import { layFigures } from '@session-chat/core/markdown/figures';
import { offscreenMeasureHost } from '../measure-host';

type HtmlMetrics = { height: number; width: number };

const MAX_CACHE_ENTRIES = 2000;
const metricsCache = new Map<string, HtmlMetrics>();
const proseLineCache = new Map<string, number>();
const measureHost = offscreenMeasureHost('data-chat-html-measure');

export function htmlBlockClass(block: HtmlBlock): string {
  return `gg-md gg-md--compact gg-md--transcript${block.flat ? ' gg-md--flat' : ''}`;
}

/**
 * The chat theme's body font and mono family, set inline so measure and paint cannot disagree: both are
 * measurement inputs, and the offscreen host sits outside the chat root that defines the theme's variables.
 * The shorthand also resets line-height to `normal`; dropping that leaves `.gg-md--compact`'s rhythm, the
 * same as every other compact markdown surface.
 */
export function applyBodyType(el: HTMLElement, theme: ResolvedTheme): void {
  el.style.font = theme.fonts.body.font;
  el.style.removeProperty('line-height');
  el.style.setProperty('--font-family-mono', theme.themeVars.fontMono);
}

/** A paragraph of pictures at the height it was last drawn at; before that, the one its stylesheet holds for it. */
export function holdPictures(root: HTMLElement, height: number | undefined): void {
  const row = root.querySelector<HTMLElement>('.gg-md-pictures');
  if (row && height !== undefined) row.style.height = `${height}px`;
}

export function applyDetails(root: HTMLElement, details: HtmlLeafLayout['details']): void {
  if (!details) return;
  root.querySelectorAll('details').forEach((element, i) => {
    const state = details[i]!;
    element.dataset.markdownDisclosure = state.id;
    if (element.open !== state.open) element.open = state.open;
  });
}

function measure(block: HtmlBlock, width: number, theme: ResolvedTheme, pageHeight: number | undefined, details: HtmlLeafLayout['details']): HtmlMetrics {
  const el = document.createElement('div');
  el.className = htmlBlockClass(block);
  applyBodyType(el, theme);
  el.innerHTML = block.html;
  applyDetails(el, details);
  const host = measureHost.get();
  host.appendChild(el);
  // A figure's box is sized as it is painted (a diagram's by `.gg-md--transcript` alone).
  if (block.figure) layFigures(el, () => pageHeight);
  if (block.figure?.kind === 'pictures') holdPictures(el, pageHeight);
  el.style.width = 'max-content';
  el.style.maxWidth = `${width}px`;
  const natural = el.getBoundingClientRect().width;
  el.style.maxWidth = '';
  el.style.width = `${width}px`;
  // Rounded up, never down: a band that under-reserves by a fraction clips the last line's descenders.
  const height = Math.ceil(el.getBoundingClientRect().height);
  host.removeChild(el);
  return { height, width: Math.min(width, Math.ceil(natural)) };
}

/** `pageHeight`: what a page block's page last reported (the caller's read of the caches, so it measures again on a report). */
export function measureHtml(block: HtmlBlock, width: number, theme: ResolvedTheme, pageHeight?: number, details?: HtmlLeafLayout['details']): HtmlMetrics {
  // Hard breaks make line widths independent. Reuse their measurements without splitting the paragraph in the DOM.
  if (block.paragraph) {
    const { start, groups } = block.paragraph;
    const metrics = { ...measureHtml({ ...start, flat: block.flat }, width, theme, undefined, details) };
    groups.forEach(group => {
      const html = '<p>' + group + '</p>';
      const part = measureHtml({ ...start, html, flat: block.flat }, width, theme);
      metrics.height += part.height;
      metrics.width = Math.max(metrics.width, part.width);
    });
    return metrics;
  }
  const type = `${theme.fonts.body.font}\u0000${theme.themeVars.fontMono}`;
  const key = `${details?.map(box => Number(box.open)).join('') ?? ''}\u0000${block.flat ? 'f' : 'b'}\u0000${pageHeight ?? ''}\u0000${width}\u0000${type}\u0000${block.html}`;
  const hit = metricsCache.get(key);
  if (hit !== undefined) {
    metricsCache.delete(key);
    metricsCache.set(key, hit);
    return hit;
  }
  const metrics = measure(block, width, theme, pageHeight, details);
  if (metricsCache.size >= MAX_CACHE_ENTRIES) metricsCache.delete(metricsCache.keys().next().value!);
  metricsCache.set(key, metrics);
  return metrics;
}

/**
 * `lines` lines of transcript prose, at the line height `.gg-md--compact` gives the theme's body font (read off the
 * stylesheet the way a block is laid out) and rounded up as `measure()` rounds. Estimates count lines with it, so a
 * row reserved before it is measured is reserved at the rhythm its lines will paint at, in whole pixels like a
 * measured row: a fractional reservation leaves a sub-pixel remainder in every scroll compensation.
 */
export function proseLinesHeight(lines: number, theme: ResolvedTheme): number {
  const font = theme.fonts.body.font;
  let lineHeight = proseLineCache.get(font);
  if (lineHeight === undefined) {
    const el = document.createElement('div');
    el.className = 'gg-md gg-md--compact gg-md--transcript';
    applyBodyType(el, theme);
    measureHost.get().appendChild(el);
    lineHeight = Number.parseFloat(getComputedStyle(el).lineHeight);
    el.remove();
    // Before the stylesheet applies, line-height reads `normal` (NaN): not kept, and the theme's line stands in.
    if (!Number.isFinite(lineHeight)) return Math.ceil(lines * theme.fonts.body.lineHeight);
    proseLineCache.set(font, lineHeight);
  }
  return Math.ceil(lines * lineHeight);
}

/** Called with the font-load flush: every cached box was laid out against the faces resolved at the time. */
export function clearHtmlMeasure(): void {
  metricsCache.clear();
  proseLineCache.clear();
  measureHost.drop();
}
