import { useObserver } from 'mobx-react-lite';
import { useCallback, useEffect, useRef, useState, type MutableRefObject } from 'react';
import { resolveConversationMessageReference } from '@gugu/session-chat-ui/headless';
import type { ChatView, TranscriptTurn } from '@gugu/session-chat-ui';
import { takeSessionReveal } from '@/hooks/useSourceMessageReveal';
import { revealSourceMessage, SOURCE_MESSAGE_FLASH_MS } from '@/lib/sourceMessageReveal';
import { UI_EVENTS } from '@/lib/uiEvents';
import { parseMessageQuoteLink } from '@gugu/core/shared/ui/messageQuote';

type SourceStore = {
  sessionId: string;
  chatState: { transcript: { state: { committedTurns: readonly TranscriptTurn[]; activeTurnSnapshot?: TranscriptTurn | null } } };
  canLoadOlderHistory: boolean;
  /** The page above what is loaded; with `until` (a turn far above, or a message in it), as far back as its host reads at once. */
  loadOlderHistory(until?: string): Promise<TranscriptTurn[]>;
  /** Changes whenever the store starts its history over (reattach, revert): pages read before that belong to nothing. */
  historyEpoch?: number;
  /** The store draws the pages it reads itself (a timeline it follows): the list is not handed them. */
  historyManagedByHost?: boolean;
  /**
   * Told after the list drew a page it was handed: a store whose readers follow its transcript through a revision bumps it.
   * Every owner says what it does here (a no-op where nothing follows a revision), so a new one cannot leave its readers behind.
   */
  olderTurnsShown(): void;
};

/** The chat reveal controller, with the session's history loader and virtual list. */
export function useSessionSourceMessage(store: SourceStore | null | undefined, view: MutableRefObject<ChatView | null>, onMissing: () => void) {
  const latest = useRef(store);
  latest.current = store;
  const missing = useRef(onMissing);
  missing.current = onMissing;
  const request = useRef(0);
  const mounted = useRef(true);
  const loading = useRef<{ store: SourceStore; promise: Promise<TranscriptTurn[]> } | null>(null);
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);
  // A flash belongs to the store it was revealed in.
  const [flash, setFlash] = useState<{ of: SourceStore; id: string } | null>(null);
  const flashMessageId = flash && flash.of === store ? flash.id : null;
  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
      request.current++;
      if (timer.current) clearTimeout(timer.current);
      // @@@flash-reset-on-leave - dropped on the way out of a store, never on the way in. An effect's body can run after a
      // reveal has already set its flash (a frame may come first), and React then applies both before it draws: nothing flashed.
      setFlash(held => held && held.of === store ? null : held);
    };
  }, [store]);

  // Top-edge pagination and quote navigation share this request, so one page is prepended once.
  // `until` (a reveal reading back to a far message): the host is told where the read is going.
  const loadOlder = useCallback(async (until?: string) => {
    const current = latest.current;
    if (!current) return [];
    if (loading.current?.store === current) return loading.current.promise;
    const currentView = view.current;
    const epoch = current.historyEpoch;
    // A store that started over while pages were being read has drawn its history anew, without them.
    const shown = () => mounted.current && latest.current === current && view.current === currentView && current.historyEpoch === epoch;
    const land = async (turns: TranscriptTurn[]) => {
      if (!shown() || !currentView || !turns.length) return;
      if (!current.historyManagedByHost) {
        currentView.loadOlder(turns);
        current.olderTurnsShown();
      }
      // History is committed before the virtual list publishes its rows and height map.
      // Let that layout frame finish before resolving an anchor or starting its flash.
      await new Promise<void>(resolve => requestAnimationFrame(() => resolve()));
    };
    // The pages are in hand, so this request is over: prepending them re-arms the list, and what the list asks for
    // next is the page above. Kept as "in flight" through the frame a prepend waits, that ask got this finished request back.
    const over = () => { if (loading.current?.promise === request) loading.current = null; };
    const request: Promise<TranscriptTurn[]> = (async () => {
      const held = await current.loadOlderHistory(until);
      over();
      await land(held);
      return held;
    })();
    loading.current = { store: current, promise: request };
    try { return await request; }
    finally { over(); }
  }, [view]);

  const reveal = useCallback((reference: string) => {
    const current = latest.current;
    const currentView = view.current;
    if (!current || !currentView) return;
    const token = ++request.current;
    const source = parseMessageQuoteLink(reference);
    if (source?.kind === 'session' && source.sessionId !== current.sessionId) {
      missing.current();
      return;
    }
    const valid = () => request.current === token && latest.current === current && view.current === currentView;
    const within = (chat: SourceStore['chatState']) => {
      const state = chat.transcript.state;
      return resolveConversationMessageReference([...state.committedTurns, ...(state.activeTurnSnapshot ? [state.activeTurnSnapshot] : [])], reference, current.sessionId);
    };
    const target = () => within(current.chatState);
    const showLoaded = () => {
      const id = target();
      if (!id || !valid()) return false;
      currentView.scrollToItem(id, { align: 'center' });
      return true;
    };
    void revealSourceMessage(reference, {
      showLoaded,
      load: async () => {
        // The message as its host knows it: a session's own by its reference, one delivered from a chat by its id.
        const until = source?.kind === 'session' ? source.itemId : source?.kind === 'chat' ? `msg:${source.messageId}` : reference;
        // Read back until the message is held: a host that reads to it answers once, any other a page at a time.
        while (valid() && current.canLoadOlderHistory) {
          const turns = await loadOlder(until);
          if (showLoaded()) return;
          if (!turns.length) break;
        }
        throw new Error('Original session message is unavailable');
      },
      current: valid,
      missing: () => missing.current(),
      flash: () => {
        const id = target();
        setFlash(id ? { of: current, id } : null);
        if (timer.current) clearTimeout(timer.current);
        timer.current = setTimeout(() => setFlash(null), SOURCE_MESSAGE_FLASH_MS);
      },
    });
  }, [loadOlder, view]);
  return { reveal, loadOlder, flashMessageId };
}

/**
 * A message found by the global search panel is revealed once this task's view and first history page are in, now or
 * when it opens. Taking the request any earlier spends it: nothing is loaded yet and there is no cursor to page back with.
 */
export function useSearchedSessionReveal(store: { sessionId: string; historyLoading: boolean } | null | undefined, view: ChatView | null, reveal: (reference: string) => void) {
  const sessionId = store?.sessionId;
  const ready = useObserver(() => !!view && store?.historyLoading === false);
  useEffect(() => {
    if (!ready || !sessionId) return;
    const take = () => {
      const reference = takeSessionReveal(sessionId);
      if (reference) reveal(reference);
    };
    take();
    window.addEventListener(UI_EVENTS.chatAsked, take);
    return () => window.removeEventListener(UI_EVENTS.chatAsked, take);
  }, [ready, sessionId, reveal]);
}
