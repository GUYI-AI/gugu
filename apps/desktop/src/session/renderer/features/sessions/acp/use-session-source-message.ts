import { useObserver } from 'mobx-react-lite';
import { useCallback, useEffect, useRef, useState, type MutableRefObject } from 'react';
import { createChatState, resolveConversationMessageReference } from '@gugu/session-chat-ui/headless';
import type { ChatContext, ChatState, ChatView, TranscriptTurn } from '@gugu/session-chat-ui';
import type { TimelineSourceWindow, TimelineWindowQuery } from '@gugu/session-core/session-record/contract';
import { takeSessionReveal } from '@/hooks/useSourceMessageReveal';
import { revealSourceMessage, SOURCE_MESSAGE_FLASH_MS } from '@/lib/sourceMessageReveal';
import { UI_EVENTS } from '@/lib/uiEvents';
import { parseMessageQuoteLink } from '@gugu/core/shared/ui/messageQuote';

type SourceStore = {
  sessionId: string;
  chatState: { transcript: { state: { committedTurns: readonly TranscriptTurn[]; activeTurnSnapshot?: TranscriptTurn | null } } };
  chatContext?: ChatContext;
  sourceHistory?: { readWindow(query: TimelineWindowQuery): Promise<TimelineSourceWindow | null> } | null;
  canLoadOlderHistory: boolean;
  /** The page above what is loaded; with `until` (a turn far above, or a message in it), as far back as its host reads at once. */
  loadOlderHistory(until?: string): Promise<TranscriptTurn[]>;
  /** Changes whenever the store starts its history over (reattach, revert): pages read before that belong to nothing. */
  historyEpoch?: number;
  /** The store draws the pages it reads itself (a timeline it follows): the list is not handed them. */
  historyManagedByHost?: boolean;
};

/** The chat reveal controller, with the session's history loader and virtual list. */
export function useSessionSourceMessage(store: SourceStore | null | undefined, view: MutableRefObject<ChatView | null>, onMissing: () => void, onError?: (error: unknown) => void) {
  const latest = useRef(store);
  latest.current = store;
  const missing = useRef(onMissing);
  missing.current = onMissing;
  const failed = useRef(onError);
  failed.current = onError;
  const request = useRef(0);
  const detached = useRef<{ owner: SourceStore; state: ChatState; page: TimelineSourceWindow; generation?: number } | null>(null);
  const [, showPage] = useState<TimelineSourceWindow | null>(null);
  const closeWindow = useCallback(() => {
    request.current++;
    const held = detached.current;
    if (!held) return;
    detached.current = null;
    if (latest.current === held.owner) view.current?.setModel(held.owner.chatState as ChatState);
    showPage(null);
    held.state.dispose();
  }, [view]);
  const generation = useObserver(() => store?.historyEpoch);
  useEffect(() => {
    if (detached.current && (detached.current.owner !== store || detached.current.generation !== generation)) closeWindow();
  }, [store, generation, closeWindow]);
  const mounted = useRef(true);
  const loading = useRef<{ store: SourceStore; promise: Promise<TranscriptTurn[]> } | null>(null);
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const [flashMessageId, setFlashMessageId] = useState<string | null>(null);
  useEffect(() => {
    mounted.current = true;
    setFlashMessageId(null);
    return () => {
      mounted.current = false;
      const held = detached.current;
      if (held && held.owner === store) {
        detached.current = null;
        held.state.dispose();
      }
      request.current++;
      if (timer.current) clearTimeout(timer.current);
    };
  }, [store]);

  // Top-edge pagination and quote navigation share this request, so one page is prepended once.
  // `until` (a reveal reading back to a far message): the host is told where the read is going.
  const loadOlder = useCallback(async (until?: string) => {
    const current = latest.current;
    if (!current || detached.current) return [];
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
    const snapshot = current.historyEpoch;
    const attached = () => valid() && current.historyEpoch === snapshot && mounted.current;
    const highlight = (id: string) => {
      currentView.scrollToItem(id, { align: 'center' });
      setFlashMessageId(id);
      if (timer.current) clearTimeout(timer.current);
      timer.current = setTimeout(() => setFlashMessageId(null), SOURCE_MESSAGE_FLASH_MS);
    };
    const held = detached.current;
    const target = () => within(current.chatState);
    const reader = current.sourceHistory;
    if (reader && current.chatContext) {
      const loaded = within(held?.state ?? current.chatState);
      if (loaded) { highlight(loaded); return; }
      const context = current.chatContext;
      void (async () => {
        const page = await reader.readWindow({ source: reference });
        if (!attached()) return;
        if (!page) { missing.current(); return; }
        const state = held?.state ?? createChatState(context, { uri: current.sessionId });
        state.transcript.history.seed(page.turns);
        detached.current = { owner: current, state, page, generation: snapshot };
        showPage(page);
        currentView.setModel(state);
        await new Promise<void>(done => requestAnimationFrame(() => done()));
        if (attached()) highlight(page.itemId);
      })().catch(error => { if (attached()) failed.current?.(error); });
      return;
    }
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
        setFlashMessageId(target());
        if (timer.current) clearTimeout(timer.current);
        timer.current = setTimeout(() => setFlashMessageId(null), SOURCE_MESSAGE_FLASH_MS);
      },
    });
  }, [loadOlder, view]);
  const moveWindow = useCallback((direction: 'before' | 'after') => {
    const held = detached.current;
    const reader = held?.owner.sourceHistory;
    if (!held || !reader) return;
    const edge = direction === 'before' ? held.page.turns[0] : held.page.turns.at(-1);
    if (!edge) return;
    const token = ++request.current;
    const valid = () => token === request.current && detached.current === held && held.owner.historyEpoch === held.generation;
    void reader.readWindow({ turnId: edge.id, direction }).then(page => {
      if (!valid()) return;
      if (!page || page.epoch !== held.page.epoch) { closeWindow(); return; }
      held.state.transcript.history.seed(page.turns);
      detached.current = { ...held, page };
      showPage(page);
      setFlashMessageId(null);
      if (direction === 'after') view.current?.scrollToTop(); else view.current?.scrollToBottom();
    }).catch(error => { if (valid()) failed.current?.(error); });
  }, [closeWindow, view]);
  const activeWindow = detached.current?.owner === store && detached.current?.generation === generation ? detached.current : null;
  return { reveal, loadOlder, flashMessageId, windowState: activeWindow?.state ?? null,
    page: activeWindow?.page, moveWindow, closeWindow };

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
