import { useLayoutEffect, useState, type CSSProperties } from 'react';

/** A fixed portal and its anchor must both use the document that contains them, not the opener. */
export function usePopupEdge(anchor: HTMLElement | null | undefined, document: Document): number | null {
  const [top, setTop] = useState<number | null>(null);
  useLayoutEffect(() => {
    const view = document.defaultView;
    if (!anchor || !view || anchor.ownerDocument !== document) {
      setTop(null);
      return;
    }
    const measure = () => setTop(anchor.getBoundingClientRect().top);
    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(anchor);
    view.addEventListener('resize', measure);
    document.addEventListener('scroll', measure, true);
    return () => {
      observer.disconnect();
      view.removeEventListener('resize', measure);
      document.removeEventListener('scroll', measure, true);
    };
  }, [anchor, document]);
  return top;
}

export function popupPosition(caret: DOMRect, viewportHeight: number, edge: number | null): CSSProperties {
  if (edge !== null) {
    const docked = {
      position: 'fixed', left: caret.left, bottom: `calc(100% - ${edge}px)`,
      '--combobox-space-above': `${Math.max(0, edge)}px`,
    } as const;
    return docked;
  }
  const below = viewportHeight - caret.bottom;
  return below < 200 && caret.top > below
    ? { position: 'fixed', left: caret.left, bottom: viewportHeight - caret.top + 4 }
    : { position: 'fixed', left: caret.left, top: caret.bottom + 4 };
}
