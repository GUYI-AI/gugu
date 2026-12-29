import { useCommandProvider } from '@renderer/lib/commands/use-command-provider';
import { useCallback, useEffect, useLayoutEffect, useRef, useState, type RefObject } from 'react';

export type FindStatus = { currentIndex: number; total: number };

/**
 * What a find bar searches: `find` starts over from the first match, `step` moves from the current one.
 * A backend may answer later (a long conversation is read between tasks); null = a newer call took over.
 */
type Answer = FindStatus | Promise<FindStatus | null>;
export type FindBackend = {
  find(query: string): Answer;
  step(direction: 'next' | 'prev'): Answer;
  clear(): void;
};

const EMPTY: FindStatus = { currentIndex: 0, total: 0 };

/**
 * ⌘F / Ctrl+F with focus inside `rootRef` opens the bar (or refocuses it); closing returns focus to where it was.
 * A new backend takes over the open query; no backend closes the bar. `debounceMs` 0 searches on every keystroke.
 */
export function useFindBar({
  rootRef,
  backend,
  debounceMs = 0,
  enabled = true,
  onOpen,
  isActive,
}: {
  rootRef: RefObject<HTMLElement | null>;
  backend: FindBackend | null;
  debounceMs?: number;
  enabled?: boolean;
  onOpen?: () => void;
  isActive?: (element: HTMLElement) => boolean;
}) {
  const searchInputRef = useRef<HTMLInputElement>(null);
  const returnFocus = useRef<HTMLElement | null>(null);
  const pending = useRef<{ cancel: () => void; query: string } | null>(null);
  /** Counts backend calls: only the latest call's answer shows, and closing drops any still on the way. */
  const calls = useRef(0);
  const [isOpen, setIsOpen] = useState(false);
  const [searchQuery, setQuery] = useState('');
  const [searchStatus, setStatus] = useState<FindStatus>(EMPTY);
  const latest = useRef({ isOpen, searchQuery });
  latest.current = { isOpen, searchQuery };

  const focusInput = () => {
    searchInputRef.current?.focus();
    searchInputRef.current?.select();
  };

  const show = useCallback((answer: Answer) => {
    const call = ++calls.current;
    if (!(answer instanceof Promise)) return setStatus(answer);
    void answer.then((status) => {
      if (status && call === calls.current) setStatus(status);
    });
  }, []);

  const takePending = useCallback(() => {
    const queued = pending.current;
    queued?.cancel();
    pending.current = null;
    return queued?.query ?? null;
  }, []);

  const reset = useCallback(() => {
    takePending();
    calls.current++;
    setQuery('');
    setStatus(EMPTY);
    setIsOpen(false);
  }, [takePending]);

  const onClose = useCallback(() => {
    backend?.clear();
    reset();
    if (returnFocus.current?.isConnected) returnFocus.current.focus();
    returnFocus.current = null;
  }, [backend, reset]);

  const onQueryChange = useCallback(
    (next: string) => {
      setQuery(next);
      takePending();
      if (!backend) return;
      if (!debounceMs || !next) {
        show(backend.find(next));
        return;
      }
      const timer = window.setTimeout(() => {
        pending.current = null;
        show(backend.find(next));
      }, debounceMs);
      pending.current = { cancel: () => window.clearTimeout(timer), query: next };
    },
    [backend, debounceMs, show, takePending]
  );

  // Enter right after typing runs the queued search instead of stepping past it.
  const onStep = useCallback(
    (direction: 'next' | 'prev') => {
      if (!backend || !searchQuery) return;
      const queued = takePending();
      show(queued !== null ? backend.find(queued) : backend.step(direction));
    },
    [backend, searchQuery, show, takePending]
  );

  useEffect(() => {
    if (!backend) {
      const id = requestAnimationFrame(reset);
      return () => cancelAnimationFrame(id);
    }
    const { isOpen: open, searchQuery: query } = latest.current;
    // The handoff is a queued find too: typing, Enter or closing can supersede it before the frame.
    if (open && query) {
      const id = requestAnimationFrame(() => {
        pending.current = null;
        show(backend.find(query));
      });
      pending.current = { cancel: () => cancelAnimationFrame(id), query };
    }
    return () => {
      takePending();
      calls.current++;
      backend.clear();
    };
  }, [backend, reset, show, takePending]);

  // Focus in the commit that mounts the bar, so the very next keystroke after ⌘F already lands in it.
  useLayoutEffect(() => {
    if (isOpen) focusInput();
  }, [isOpen]);

  useCommandProvider({
    scopeId: 'session-sub',
    isActive: (element) => enabled && !!element && !!rootRef.current?.contains(element) && (!isActive || isActive(element)),
    getCommands: () => !backend ? [] : [{
      id: 'app.find',
      execute: () => {
        if (latest.current.isOpen) return focusInput();
        returnFocus.current = document.activeElement instanceof HTMLElement ? document.activeElement : null;
        onOpen?.();
        setIsOpen(true);
      },
    }],
  });

  return { isOpen, searchQuery, searchStatus, searchInputRef, onQueryChange, onStep, onClose };
}
