import { randomUUID } from 'node:crypto';
import type { WebContents } from 'electron';
import { recordLiveWindowActivity } from '../apps/live-window-activity';
import { liveWindowSourcesChanged } from '../app-pages/live-window-source-changes';

/** A web page is named by its `browserId`; an App tab's page, which no browser lists, is given as `app`. */
interface HeldTaskPage { id: string; browserId?: string; app?: HeldAppPage; signal: AbortSignal }
/** `title`: the tab's, which an App page's document may not have. */
export interface HeldAppPage { page: WebContents; title: string }
/** A session's own pages its agent holds through `js`, the one it worked last at the end. */
const held = new Map<string, HeldTaskPage[]>();

/** The page its people watch while the agent works: the one worked last. */
export function heldTaskPage(sessionId: string): HeldTaskPage | undefined { return held.get(sessionId)?.at(-1); }

/** Held until `signal` ends. Call the answer at each action on the page. */
export function holdTaskPage(sessionId: string, signal: AbortSignal, browserId?: string, app?: HeldAppPage): () => void {
  signal.throwIfAborted();
  const page = { id: randomUUID(), signal, browserId, app };
  const others = () => (held.get(sessionId) ?? []).filter(one => one !== page);
  held.set(sessionId, [page, ...others()]);
  liveWindowSourcesChanged(sessionId);
  signal.addEventListener('abort', () => {
    const rest = others();
    if (rest.length) held.set(sessionId, rest); else held.delete(sessionId);
    liveWindowSourcesChanged(sessionId);
  }, { once: true });
  return () => {
    if (signal.aborted) return;
    held.set(sessionId, [...others(), page]);
    recordLiveWindowActivity(sessionId, 'browser-use');
  };
}
