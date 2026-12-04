import { useEffect, useSyncExternalStore } from 'react';
import { rpc } from '@renderer/lib/ipc';
import type { SessionOutlineCursor, SessionOutlinePage, SessionOutlineRequest } from '@shared/core/sessions/session-outline';

/** Keep one rail page per conversation. A loaded transcript page always supplies its own current previews. */
type Entry = {
  request: SessionOutlineRequest;
  epoch: number;
  page: SessionOutlinePage;
  asking: boolean;
  /** A changed transcript boundary is read once the current request finishes. */
  again?: { beforeTurnId: string; epoch: number };
};
const KEPT_CONVERSATIONS = 8;
const EMPTY: SessionOutlinePage = { turns: [] };
const entries = new Map<string, Entry>();
const listeners = new Set<() => void>();
const publish = () => { for (const listener of listeners) listener(); };
const subscribe = (listener: () => void) => { listeners.add(listener); return () => { listeners.delete(listener); }; };

function ensureOutline(sessionId: string, beforeTurnId: string, epoch: number, cursor?: SessionOutlineCursor): void {
  const entry = entries.get(sessionId);
  const current = entry?.epoch === epoch ? entry : undefined;
  if (!cursor && current?.request.beforeTurnId === beforeTurnId) {
    if (current.asking) current.again = undefined;
    return;
  }
  if (entry?.asking) {
    if (!cursor) entry.again = { beforeTurnId, epoch };
    return;
  }
  const heldCursor = cursor ?? current?.request.cursor;
  const request = { beforeTurnId, ...(heldCursor === undefined ? {} : { cursor: heldCursor }) };
  const next: Entry = { request, epoch, page: current?.page ?? EMPTY, asking: true };
  entries.delete(sessionId);
  entries.set(sessionId, next);
  for (const oldest of entries.keys()) {
    if (entries.size <= KEPT_CONVERSATIONS) break;
    entries.delete(oldest);
  }
  publish();
  const finish = (page?: SessionOutlinePage) => {
    if (entries.get(sessionId) !== next) return;
    const settledRequest = page ? request : { beforeTurnId, cursor: current?.request.cursor };
    entries.set(sessionId, { request: settledRequest, epoch, page: page ?? next.page, asking: false });
    if (next.again !== undefined) ensureOutline(sessionId, next.again.beforeTurnId, next.again.epoch);
    else publish();
  };
  // The paged channel is separate so an older linked machine cannot reply with a whole transcript outline.
  void rpc.sessions.getOutlinePage({ sessionId, ...request }).then(finish, () => finish());
}

export function useOutline(sessionId: string | undefined, beforeTurnId: string | undefined, hasOlder: boolean, epoch = 0) {
  const enabled = Boolean(sessionId && beforeTurnId && hasOlder);
  useEffect(() => {
    if (sessionId && beforeTurnId && enabled) ensureOutline(sessionId, beforeTurnId, epoch);
  }, [sessionId, beforeTurnId, enabled, epoch]);
  const entry = useSyncExternalStore(subscribe, () => {
    const saved = enabled && sessionId ? entries.get(sessionId) : undefined;
    return saved?.epoch === epoch ? saved : undefined;
  });
  const page = entry?.page ?? EMPTY;
  return {
    page, asking: entry?.asking ?? false,
    move(direction: SessionOutlineCursor['direction']) {
      const turnId = page[direction];
      if (enabled && sessionId && beforeTurnId && turnId) ensureOutline(sessionId, beforeTurnId, epoch, { turnId, direction });
    },
  };
}

/** For tests. */
export function resetOutlines(): void {
  entries.clear();
  publish();
}
