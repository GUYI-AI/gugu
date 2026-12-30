import { useEffect, useState } from 'react';

/** Whether a scrolling box holds more of itself below what it shows. */
export function useMoreBelow(box: HTMLElement | null) {
  const [more, setMore] = useState(false);
  useEffect(() => {
    if (!box || typeof ResizeObserver === 'undefined') return;
    const read = () => setMore(box.scrollHeight - box.clientHeight - box.scrollTop > 1);
    const observer = new ResizeObserver(read);
    observer.observe(box);
    for (const child of box.children) observer.observe(child);
    box.addEventListener('scroll', read, { passive: true });
    read();
    return () => { observer.disconnect(); box.removeEventListener('scroll', read); };
  }, [box]);
  return more;
}
