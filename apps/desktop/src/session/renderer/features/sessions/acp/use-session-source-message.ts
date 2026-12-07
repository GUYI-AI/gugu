import { useObserver } from 'mobx-react-lite';
import { useCallback, useEffect, useRef, useState, type MutableRefObject } from 'react';
import { resolveConversationMessageReference, type ChatView, type TranscriptTurn } from '@gugu/session-chat-ui';
import { takeSessionReveal } from '@/hooks/useSourceMessageReveal';
import { revealSourceMessage, SOURCE_MESSAGE_FLASH_MS } from '@/lib/sourceMessageReveal';
import { UI_EVENTS } from '@/lib/uiEvents';
import { parseMessageQuoteLink } from '@gugu/core/shared/ui/messageQuote';
import { outlinedBackTo } from '../view/session-timeline-outline';

type SourceStore = {
  sessionId: string;
  chatState: { transcript: { state: { committedTurns: readonly TranscriptTurn[]; activeTurnSnapshot?: TranscriptTurn | null } } };
  canLoadOlderHistory: boolean;
  /** `back`: turns known to lie above what is loaded, newest first, the last one the turn to reach (the stream's `older`). */
  loadOlderHistory(back?: readonly string[]): Promise<TranscriptTurn[]>;
  /** Changes whenever the store starts its history over (reattach, revert): pages read before that belong to nothing. */
  historyEpoch?: number;
  /** The store draws the pages it reads itself (a timeline it follows): the list is not handed them. */
  historyManagedByHost?: boolean;
};

/** How many turns a reveal reading back to a far message lets pile up before it prepends them. */
const REVEAL_BATCH_TURNS = 300;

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
  const [flashMessageId, setFlashMessageId] = useState<string | null>(null);
  useEffect(() => {
    mounted.current = true;
    setFlashMessageId(null);
    return () => {
      mounted.current = false;
      request.current++;
      if (timer.current) clearTimeout(timer.current);
    };
  }, [store]);

  // Top-edge pagination and quote navigation share this request, so one page is prepended once.
  // `until` (a reveal reading back to a far message): keep reading pages until one of them satisfies it, prepending
  // them a batch at a time. Each prepend rebuilds the list, so thirty pages landed one by one are thirty rebuilds on
  // the way to a place the reader has not seen yet, while all of them landed at once is one rebuild that holds the
  // window for seconds. The list's own asks meanwhile join this request.
  const loadOlder = useCallback(async (until?: (turns: readonly TranscriptTurn[]) => boolean, back?: readonly string[]) => {
    const current = latest.current;
    if (!current) return [];
    if (loading.current?.store === current) return loading.current.promise;
    const currentView = view.current;
    const epoch = current.historyEpoch;
    // A store that started over while pages were being read has drawn its history anew, without them.
    const shown = () => mounted.current && latest.current === current && view.current === currentView && current.historyEpoch === epoch;
    const land = async (turns: TranscriptTurn[]) => {
      if (!shown() || !currentView || !turns.length) return;
      if (!current.historyManagedByHost) currentView.loadOlder(turns);
      // History is committed before the virtual list publishes its rows and height map.
      // Let that layout frame finish before resolving an anchor or starting its flash.
      await new Promise<void>(resolve => requestAnimationFrame(() => resolve()));
    };
    // The pages are in hand, so this request is over: prepending them re-arms the list, and what the list asks for
    // next is the page above. Kept as "in flight" through the frame a prepend waits, that ask got this finished request back.
    const over = () => { if (loading.current?.promise === request) loading.current = null; };
    const request: Promise<TranscriptTurn[]> = (async () => {
      let held = await current.loadOlderHistory(back);
      if (until) {
        let found = until(held);
        while (!found && held.length && current.canLoadOlderHistory && shown()) {
          const older = await current.loadOlderHistory();
          if (!older.length) break;
          found = until(older);
          if (!found && held.length + older.length > REVEAL_BATCH_TURNS) {
            await land(held);
            held = older;
          } else held = [...older, ...held];
        }
        if (!shown()) held = [];
      }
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
        const holds = (turns: readonly TranscriptTurn[]) => resolveConversationMessageReference(turns, reference, current.sessionId) !== null;
        // What the rail's outline knows of the way there: the first read goes back along it in one go.
        let back = source?.kind === 'session' ? outlinedBackTo(current.sessionId, source.itemId) : [];
        while (valid() && current.canLoadOlderHistory) {
          const turns = await loadOlder(holds, back);
          back = [];
          if (showLoaded()) return;
          if (!turns.length) break;
        }
        throw new Error('Original session message is unavailable');
      },
      current: valid,
      missing: () => missing.current(),
      flash: () => {
        setFlashMessageId(target());
        if (timer.current) clearTimeout(timer.current);
        timer.current = setTimeout(() => setFlashMessageId(null), SOURCE_MESSAGE_FLASH_MS);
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
