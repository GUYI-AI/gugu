// @vitest-environment jsdom
import { afterEach, expect, it, vi } from 'vitest';
import { createChatContext } from '../chat-context';
import type { TranscriptTurn } from '../model';
import { connectSession, createChatState } from './chat-state';

vi.mock('../core/measure/pretext-cache', async (importOriginal) => ({
  ...await importOriginal<typeof import('../core/measure/pretext-cache')>(),
  registerFontsReadyClear: () => {},
}));

const cleanup: Array<() => void> = [];
afterEach(() => { while (cleanup.length) cleanup.pop()?.(); });

function live<T>(initial: T) {
  let value = initial;
  const listeners = new Set<() => void>();
  return {
    getSnapshot: () => value,
    subscribe(listener: () => void) {
      listeners.add(listener);
      return () => { listeners.delete(listener); };
    },
    set(next: T) {
      value = next;
      for (const listener of listeners) listener();
    },
  };
}

function attach(initial: TranscriptTurn | null) {
  const context = createChatContext({ locale: () => 'en-US' });
  const state = createChatState(context);
  const activeTurn = live(initial);
  const sessionState = live({ pendingPermissions: [], isGenerating: false });
  const onTurnCommitted = vi.fn(() => state.transcript.state.activeTurnSnapshot?.id);
  const disconnect = connectSession(state, { activeTurn, plan: live(null), sessionState }, { onTurnCommitted });
  cleanup.push(() => { disconnect(); state.dispose(); context.dispose(); });
  return { state, activeTurn, sessionState, onTurnCommitted, disconnect };
}

it('notifies the host before replacing a turn and retains the last frame until reconciliation', () => {
  const first: TranscriptTurn = { id: 'a', seq: 0, initiator: 'user', items: [] };
  const second: TranscriptTurn = { id: 'b', seq: 1, initiator: 'user', items: [] };
  const { state, activeTurn, sessionState, onTurnCommitted, disconnect } = attach(first);

  activeTurn.set(second);
  expect(onTurnCommitted).toHaveNthReturnedWith(1, 'a');
  expect(state.transcript.state.activeTurnSnapshot?.id).toBe('b');
  activeTurn.set(null);
  expect(onTurnCommitted).toHaveNthReturnedWith(2, 'b');
  expect(state.transcript.state.activeTurnSnapshot?.id).toBe('b');

  sessionState.set({ pendingPermissions: [], isGenerating: true });
  expect(state.session.state.generating).toBe(true);
  disconnect();
  sessionState.set({ pendingPermissions: [], isGenerating: false });
  activeTurn.set(first);
  expect(state.session.state.generating).toBe(true);
  expect(onTurnCommitted).toHaveBeenCalledTimes(2);
  expect(state.transcript.state.activeTurnSnapshot?.id).toBe('b');
});

it('keeps a pending input until its own live user message arrives', () => {
  const { state, activeTurn } = attach(null);
  state.session.setPendingPrompt({ id: 'own', text: 'Own input', delivery: { state: 'receiving' } });
  const turn: TranscriptTurn = { id: 'live', seq: 0, initiator: 'user', items: [] };

  activeTurn.set(turn);
  expect(state.session.state.pendingPrompt?.id).toBe('own');
  activeTurn.set({ ...turn, items: [{ kind: 'message', id: 'own', seq: 0, role: 'user', text: 'Own input' }] });
  expect(state.session.state.pendingPrompt).toBeNull();
  expect(state.transcript.state.activeTurnSnapshot?.items.map(item => item.id)).toEqual(['own']);
});

it('keeps the publication projection cache stable across unchanged timeline pushes, while denial and ACK invalidate it', () => {
  const { state } = attach(null);
  const empty = state.session.state.nativePublicationFailures;
  state.session.setNativePublicationFailures([]);
  expect(state.session.state.nativePublicationFailures).toBe(empty);
  state.session.setNativePublicationFailures(['publication-one']);
  const failed = state.session.state.nativePublicationFailures;
  expect(failed).not.toBe(empty);
  state.session.setNativePublicationFailures(['publication-one']);
  expect(state.session.state.nativePublicationFailures).toBe(failed);
  state.session.setNativePublicationFailures(['publication-two']);
  expect(state.session.state.nativePublicationFailures).not.toBe(failed);
  state.session.setNativePublicationFailures([]);
  expect(state.session.state.nativePublicationFailures?.size).toBe(0);
});
