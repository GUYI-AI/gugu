import { READING_LINE } from './session-timeline-geometry';

/** Scrolled to the end, within a pixel or two of rounding: nothing below the viewport is left to read. */
const AT_BOTTOM_SLACK = 2;

/**
 * Read the first row crossing the reading line from browser-owned intersection geometry — except at the bottom, where
 * the turn being read is the last one: the reading line sits near the top, so the last few turns never reach it once the
 * transcript is scrolled to its end, and what the reader is looking at there is the newest turn (白石 2026-12-05).
 */
export function observeReadingTurn(
  host: HTMLElement,
  turnOfItem: ReadonlyMap<string, string>,
  onChange: (turn: string | null) => void,
  lastTurn: string | null = null,
): () => void {
  let scroller: HTMLElement | null = null;
  let intersection: IntersectionObserver | null = null;
  let stopped = false;
  let atBottom = false;
  const rows = new Set<HTMLElement>();
  const visible = new Set<HTMLElement>();
  // The scroller's own extent, read when it scrolls, is attached, or it or its canvas changes size — never on a text
  // mutation (rows' geometry stays unread). The end moves without a scroll (a reply growing, steps folding, the window
  // resizing): read only on scroll, a reader left at the end by a shrink, or pushed off it by growth, kept the old turn.
  const readBottom = () => {
    atBottom = !!scroller && scroller.scrollTop + scroller.clientHeight >= scroller.scrollHeight - AT_BOTTOM_SLACK;
  };
  const onScroll = () => { readBottom(); publish(); };
  const extent = typeof ResizeObserver === 'undefined' ? null : new ResizeObserver(() => { if (!stopped) onScroll(); });
  const publish = () => {
    if (atBottom && lastTurn !== null) { onChange(lastTurn); return; }
    let first: HTMLElement | null = null;
    for (const row of visible) {
      if (!turnOfItem.has(row.dataset.itemId ?? '')) continue;
      if (!first || first.compareDocumentPosition(row) & Node.DOCUMENT_POSITION_PRECEDING) first = row;
    }
    onChange(first ? turnOfItem.get(first.dataset.itemId!) ?? null : null);
  };
  const syncRows = () => {
    const next = host.querySelector<HTMLElement>('[data-chat-scroll]');
    if (next !== scroller) {
      intersection?.disconnect(); rows.clear(); visible.clear();
      scroller?.removeEventListener('scroll', onScroll);
      extent?.disconnect();
      scroller = next;
      scroller?.addEventListener('scroll', onScroll, { passive: true });
      if (scroller) for (const box of [scroller, scroller.querySelector('[data-chat-canvas]')]) if (box) extent?.observe(box);
      readBottom();
      // Match the positive-area predicate below: threshold 0 misses a row that
      // was already intersecting with zero area exactly at the viewport edge.
      intersection = scroller ? new IntersectionObserver(entries => {
        if (stopped) return;
        for (const entry of entries) {
          const row = entry.target as HTMLElement;
          if (!rows.has(row)) continue;
          if (entry.isIntersecting && entry.intersectionRect.height > 0) visible.add(row);
          else visible.delete(row);
        }
        publish();
      }, { root: scroller, rootMargin: `-${READING_LINE}px 0px 0px 0px`, threshold: Number.EPSILON }) : null;
    }
    if (!scroller || !intersection) { onChange(null); return; }
    const current = new Set(scroller.querySelectorAll<HTMLElement>('[data-item-id]'));
    let removed = false;
    for (const row of rows) if (!current.has(row)) {
      intersection.unobserve(row); rows.delete(row); visible.delete(row); removed = true;
    }
    for (const row of current) if (!rows.has(row)) { rows.add(row); intersection.observe(row); }
    if (visible.size || removed || current.size === 0) publish();
  };
  // Rows are virtualised and the scroll root can be replaced. Updating this membership
  // reads the DOM tree only; text arrivals never synchronously flush layout.
  const mutation = new MutationObserver(syncRows);
  mutation.observe(host, { childList: true, subtree: true, attributes: true, attributeFilter: ['data-item-id'] });
  syncRows();
  return () => { stopped = true; mutation.disconnect(); extent?.disconnect(); intersection?.disconnect(); scroller?.removeEventListener('scroll', onScroll); rows.clear(); visible.clear(); };
}
