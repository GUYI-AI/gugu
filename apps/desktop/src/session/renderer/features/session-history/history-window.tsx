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

/**
 * The scrollbar stands for the whole list from the start (`total`); only the visible range is mounted, and a row not
 * read yet is a blank of its height. `loadTo` asks for the rows up to the lowest one in view.
 */
export function HistoryWindow<T>({ rows, total, rowKey, renderRow, loadTo, estimatedRowHeight = 60 }: {
  estimatedRowHeight?: number;
  rows: readonly T[];
  total: number;
  rowKey: (row: T) => string;
  renderRow: (row: T, index: number) => ReactNode;
  loadTo: (index: number) => void;
}) {
  const [scroller, setScroller] = useState<HTMLDivElement | null>(null);
  const list = useGrowingList({
    scroller, count: Math.max(total, rows.length), getKey: index => index < rows.length ? rowKey(rows[index]!) : 'unread:' + index,
    estimateSize: () => estimatedRowHeight, overscan: 6,
  });
  // In view, ❌ mounted: the list also mounts lines ahead while idle, which would read the whole history unasked.
  const lowest = list.range?.endIndex ?? 0;
  const wanted = total > rows.length && lowest + 6 >= rows.length ? lowest : null;
  const read = useRef(loadTo);
  read.current = loadTo;
  useEffect(() => {
    if (wanted !== null) read.current(wanted);
  }, [wanted]);
  return <div ref={setScroller} data-growing-list className="min-h-0 flex-1 overflow-y-auto">
    <div className="relative" style={{ height: list.getTotalSize() }}>
      {list.getVirtualItems().map(item =>
        <div key={item.key} ref={list.measureElement} data-index={item.index}
          className="absolute top-0 left-0 w-full" style={{ transform: `translateY(${item.start}px)` }}>
          {item.index < rows.length ? renderRow(rows[item.index]!, item.index) : <div style={{ height: estimatedRowHeight }} />}
        </div>)}
    </div>
  </div>;
}
