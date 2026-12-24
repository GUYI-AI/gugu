import { useContext, useEffect, useState } from 'react';
import { isAnimationWindowVisible, subscribeAnimationWindowVisibility } from '@gugu/session-shared/animation-visibility';
import { SurfaceShownContext } from '@/lib/retainedSurface';

/** The project's own sync is minutes apart; a check can finish seconds after a pull request is opened. */
const PR_REFRESH_INTERVAL_MS = 30_000;

/**
 * Re-reads an open pull request (merge state and checks) while it is on screen: not from a retained page that is hidden,
 * and not while its window is minimized or in the tray. Every read spends the user's own GitHub quota.
 *
 * Returns the ref of the element whose window counts: a review tab can be opened in a window of its own.
 */
export function useKeepPullRequestFresh(refresh: (url: string) => void, url: string, isOpen: boolean): (element: Element | null) => void {
  const shown = useContext(SurfaceShownContext);
  const [element, setElement] = useState<Element | null>(null);
  useEffect(() => {
    if (!isOpen || !shown || !element) return;
    const page = element.ownerDocument;
    // ❌ `page.visibilityState`: the main window turns background throttling off, so it stays 'visible' in the tray.
    let visible = isAnimationWindowVisible(page);
    const read = () => { if (isAnimationWindowVisible(page)) refresh(url); };
    read();
    const timer = setInterval(read, PR_REFRESH_INTERVAL_MS);
    const unsubscribe = subscribeAnimationWindowVisibility(() => {
      const now = isAnimationWindowVisible(page);
      if (now && !visible) refresh(url);
      visible = now;
    }, page);
    return () => { clearInterval(timer); unsubscribe(); };
  }, [refresh, url, isOpen, shown, element]);
  return setElement;
}
