import { useEffect } from 'react';

/** The project's own sync is minutes apart; a check can finish seconds after a pull request is opened. */
const PR_REFRESH_INTERVAL_MS = 30_000;

/** Re-reads an open pull request (merge state and checks) while it is on screen. */
export function useKeepPullRequestFresh(refresh: (url: string) => void, url: string, isOpen: boolean): void {
  useEffect(() => {
    if (!isOpen) return;
    refresh(url);
    const timer = setInterval(() => {
      if (document.visibilityState === 'visible') refresh(url);
    }, PR_REFRESH_INTERVAL_MS);
    return () => clearInterval(timer);
  }, [refresh, url, isOpen]);
}
