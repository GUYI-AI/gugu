/**
 * CachesContext — Solid context that provides the per-instance ChatCaches bundle
 * to all descendant Render components in the chat tree.
 *
 * ChatRoot (or any test harness) provides the bundle via:
 *   <CachesContext.Provider value={caches}>…</CachesContext.Provider>
 *
 * Render leaf components that need caches (the html block, Diff.tsx, etc.) call
 * `useCaches()` to read the bundle rather than accessing module-level state.
 */

import type { ChatCaches } from '@session-chat/core/caches';
import { createContext, useContext } from 'solid-js';

export const CachesContext = createContext<ChatCaches>();

/** Returns the current ChatCaches bundle from the nearest CachesContext. */
export const useCaches = (): ChatCaches => {
  const caches = useContext(CachesContext);
  if (!caches) throw new Error('[chat-ui] useCaches() called without a CachesContext.Provider');
  return caches;
};
