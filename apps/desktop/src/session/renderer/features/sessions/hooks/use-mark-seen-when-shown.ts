import { useEffect } from 'react';
import { rpc } from '@renderer/lib/ipc';

/**
 * 「看见即已读」: a session's unread / needs-you state is cleared only while it is actually on screen.
 * Retained session pages stay mounted while hidden (@@@retained-session-pages), so being mounted is not
 * being seen — callers pass whether this session is on screen.
 */
export function useMarkSeenWhenShown(
  session: { seen: boolean; markSeen: () => void | Promise<boolean> } | null | undefined,
  shown: boolean,
  sessionId?: string,
): void {
  const seen = session?.seen;
  useEffect(() => {
    if (!shown || session?.seen || !session && !sessionId) return;
    let active = true;
    let retry: ReturnType<typeof setTimeout> | undefined;
    const mark = async () => {
      if (!active) return;
      // A native/remote transcript may be shown before the legacy session registry has its store.
      // Opening still acknowledges the host's error; loading a second renderer store is not a prerequisite.
      if (!session) { await rpc.sessions.markSessionSeen(sessionId!); return; }
      // Accepted but a newer status arrived meanwhile (the store keeps it unseen): acknowledge that one too while shown.
      if (await session.markSeen() && active && !session.seen) retry = setTimeout(() => { void mark(); }, 1000);
    };
    void mark();
    return () => { active = false; clearTimeout(retry); };
  }, [shown, session, seen, sessionId]);
}
