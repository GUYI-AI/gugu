// @vitest-environment jsdom
import { act, useRef } from 'react';
import { createRoot } from 'react-dom/client';
import { expect, it, vi } from 'vitest';
import type { ChatView, TranscriptTurn } from '@gugu/session-chat-ui';
import { useSessionSourceMessage } from './use-session-source-message';

it('stops looking for a missing source while leaving manual pagination available', async () => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  vi.stubGlobal('requestAnimationFrame', (callback: FrameRequestCallback) => setTimeout(() => callback(0), 0));
  const history: TranscriptTurn[] = Array.from({ length: 2150 }, (_, seq) => ({
    id: 'turn-' + seq, seq, initiator: 'user', items: [],
  }));
  const turns = history.slice(-50);
  const read = vi.fn(async (target?: string) => {
    const before = turns[0]!.seq;
    return history.slice(Math.max(0, before - (target ? 1024 : 100)), before);
  });
  const store = { sessionId: 'session', chatState: { transcript: { state: { committedTurns: turns } } },
    get canLoadOlderHistory() { return turns[0]!.seq > 0; }, loadOlderHistory: read };
  const view = { loadOlder: (page: TranscriptTurn[]) => turns.unshift(...page), scrollToItem: vi.fn() } as unknown as ChatView;
  const missing = vi.fn();
  let actions!: ReturnType<typeof useSessionSourceMessage>;
  function Harness() {
    actions = useSessionSourceMessage(store, useRef(view), missing);
    return null;
  }
  const root = createRoot(document.createElement('div'));
  try {
    await act(async () => { root.render(<Harness />); });
    actions.reveal('never-present');
    await vi.waitFor(() => expect(missing).toHaveBeenCalledOnce());
    expect(read.mock.calls).toEqual([['never-present']]);
    expect(turns).toHaveLength(1074);
    expect(store.canLoadOlderHistory).toBe(true);
    expect(view.scrollToItem).not.toHaveBeenCalled();
    await actions.loadOlder();
    expect(turns).toHaveLength(1174);
    expect(read.mock.lastCall).toEqual([undefined]);
  } finally {
    await act(async () => { root.unmount(); });
    vi.unstubAllGlobals();
  }
});
