import { useEffect, useRef, useState, type ReactNode } from 'react';
import { useGrowingList } from '@gugu/session-ui/react/growing-list';
import { useRetainedHiddenStyle } from '@/lib/retainedSurface';

// Keep the virtual list measured at its last visible size. Hiding it with display:none reports
// zero-height rows, and letting it grow into the header's space clamps the scroll offset at the end.
export function HistoryPicker({ previewing, children }: { previewing: boolean; children: ReactNode }) {
  const area = useRef<HTMLDivElement>(null);
  const hidden = useRetainedHiddenStyle(area, !previewing);
  return <div ref={area} className="flex min-h-0 flex-1 flex-col" style={previewing ? hidden : undefined}>{children}</div>;
}

/** Only the visible range is mounted initially. Fetch the next page near the end of this scrollport. */
export function HistoryWindow<T>({ rows, rowKey, renderRow, more, loadMore, estimatedRowHeight = 60 }: {
  estimatedRowHeight?: number;
  rows: readonly T[];
  rowKey: (row: T) => string;
  renderRow: (row: T, index: number) => ReactNode;
  more: boolean;
  loadMore: () => void;
}) {
  const [scroller, setScroller] = useState<HTMLDivElement | null>(null);
  const end = useRef<HTMLDivElement>(null);
  const list = useGrowingList({
    scroller, count: rows.length, getKey: index => rowKey(rows[index]!),
    estimateSize: () => estimatedRowHeight, overscan: 6,
  });
  const next = useRef(loadMore);
  next.current = loadMore;
  useEffect(() => {
    if (!scroller || !more || !end.current) return;
    const observer = new IntersectionObserver(entries => {
      if (entries.some(entry => entry.isIntersecting)) next.current();
    }, { root: scroller, rootMargin: '160px' });
    observer.observe(end.current);
    return () => observer.disconnect();
  }, [scroller, more, rows.length]);
  return <div ref={setScroller} data-growing-list className="min-h-0 flex-1 overflow-y-auto">
    <div className="relative" style={{ height: list.getTotalSize() }}>
      {list.getVirtualItems().map(item =>
        <div key={item.key} ref={list.measureElement} data-index={item.index}
          className="absolute top-0 left-0 w-full" style={{ transform: `translateY(${item.start}px)` }}>
          {renderRow(rows[item.index]!, item.index)}
        </div>)}
    </div>
    {more && <div ref={end} className="h-px" />}
  </div>;
}
