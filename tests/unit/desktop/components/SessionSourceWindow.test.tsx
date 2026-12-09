// @vitest-environment jsdom
import { act, useRef } from 'react';
import { createRoot } from 'react-dom/client';
import { expect, it, vi } from 'vitest';
import { createChatContext, createChatState } from '@gugu/session-chat-ui/headless';
import type { ChatView, TranscriptTurn } from '@gugu/session-chat-ui';
import type { TimelineSourceWindow } from '@gugu/session-core/session-record/contract';
import { useSessionSourceMessage } from '@/session/renderer/features/sessions/acp/use-session-source-message';

;(globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const turn = (seq: number): TranscriptTurn => ({ id: 'turn-' + seq, seq, initiator: 'user',
  items: [{ id: 'item-' + seq, seq: 0, kind: 'message', role: 'user', text: String(seq) }] });

it('shows only the source window, preserves the live tail and distinguishes absence from a failed read', async () => {
  const context = createChatContext({ locale: () => 'en-US' });
  const live = createChatState(context, { uri: 's' });
  const rows = Array.from({ length: 2150 }, (_, i) => turn(i));
  live.transcript.history.seed(rows.slice(-50));
  const page: TimelineSourceWindow = { epoch: 'e', turns: rows.slice(0, 50), hasOlder: false, hasNewer: true, itemId: 'item-0', anchorTurnId: 'turn-0' };
  const readWindow = vi.fn().mockResolvedValueOnce(page).mockResolvedValueOnce(null).mockRejectedValueOnce(new Error('link closed'));
  const store = { sessionId: 's', chatContext: context, chatState: live, sourceHistory: { readWindow },
    canLoadOlderHistory: true, loadOlderHistory: vi.fn() };
  const view = { setModel: vi.fn(), scrollToItem: vi.fn() } as unknown as ChatView;
  const missing = vi.fn(), failed = vi.fn();
  let actions!: ReturnType<typeof useSessionSourceMessage>;
  function Surface() { actions = useSessionSourceMessage(store, useRef(view), missing, failed); return null; }
  const root = createRoot(document.createElement('div'));
  try {
    await act(async () => root.render(<Surface />));
    await act(async () => {
      actions.reveal('item-0');
      await new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)));
    });
    expect(readWindow).toHaveBeenCalledExactlyOnceWith({ source: 'item-0' });
    expect(view.scrollToItem).toHaveBeenCalledWith('item-0', { align: 'center' });
    expect(actions.flashMessageId).toBe('item-0');
    expect(actions.windowState!.transcript.state.committedTurns).toEqual(rows.slice(0, 50));
    expect(live.transcript.state.committedTurns).toEqual(rows.slice(-50));
    await act(async () => actions.reveal('absent'));
    expect(missing).toHaveBeenCalledOnce();
    await act(async () => actions.reveal('network-failure'));
    expect(failed).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ message: 'link closed' }));
    expect(missing).toHaveBeenCalledOnce();
    expect(store.loadOlderHistory).not.toHaveBeenCalled();
    await act(async () => actions.closeWindow());
    expect(actions.windowState).toBeNull();
    expect(view.setModel).toHaveBeenLastCalledWith(live);
  } finally {
    await act(async () => root.unmount());
    live.dispose();
    context.dispose();
  }
});
