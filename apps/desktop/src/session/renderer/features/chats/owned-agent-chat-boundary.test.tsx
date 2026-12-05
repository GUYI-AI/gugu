// @vitest-environment jsdom
// The one guard where a chat becomes a block: an owned agent's DM opens its task instead, also when the peer's identity
// arrives after the chat's summary (a block restored after a restart). Other DMs keep their chat.
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';

(globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const state = vi.hoisted(() => ({ owned: new Set<string>(), known: new Set<string>(), listeners: new Set<() => void>(), open: vi.fn(() => true), forget: vi.fn() }));
vi.mock('@renderer/app/screen-layout', () => ({ screenLayout: { forgetContent: state.forget } }));
vi.mock('@/lib/chatSummariesBridge', () => ({ useChatSummaries: () => new Map([['dm-1', { kind: 'dm', peerUserId: 'agent-1' }]]) }));
vi.mock('@/lib/readableTopic', () => ({ readableTopic: {} }));
vi.mock('@/lib/replica', () => ({ useReplica: () => ({ state: 'idle' }), valueOf: () => undefined }));
vi.mock('@/lib/avatarIdentity', async () => {
  const { useSyncExternalStore } = await import('react');
  return { useAvatarIdentity: (id: string) => useSyncExternalStore(
    (listener: () => void) => { state.listeners.add(listener); return () => state.listeners.delete(listener); },
    () => (state.known.has(id) ? id : null)) };
});
vi.mock('@/lib/ownedAgentConversation', () => ({
  useOwnedAgentEntries: () => true,
  // Ownership is read from the identity the shell holds: unknown until it arrives.
  agentConversationOf: (chat?: { kind: string; peerUserId?: string }) =>
    chat?.kind === 'dm' && chat.peerUserId && state.known.has(chat.peerUserId) && state.owned.has(chat.peerUserId) ? chat.peerUserId : null,
  openOwnedAgentEntry: state.open,
}));

import { OwnedAgentChatBoundary } from './owned-agent-chat-boundary';

let host: HTMLDivElement, root: Root;
beforeEach(() => { state.owned.clear(); state.known.clear(); state.open.mockClear(); state.forget.mockClear(); host = document.createElement('div'); root = createRoot(host) });
afterEach(async () => { await act(async () => root.unmount()) });
const draw = () => act(async () => root.render(<OwnedAgentChatBoundary chatId="dm-1"><p>chat</p></OwnedAgentChatBoundary>));
const arrive = (id: string) => act(async () => { state.known.add(id); for (const listener of state.listeners) listener() });

it('opens the task when the owned agent is recognised only after the summary', async () => {
  state.owned.add('agent-1');
  await draw();
  expect(host.textContent).toBe('chat');
  await arrive('agent-1');
  expect(host.textContent).toBe('');
  expect(state.open).toHaveBeenCalledExactlyOnceWith('dm-1');
  // The block leaves the layout: a split it was restored in cannot bring it back.
  expect(state.forget).toHaveBeenCalledExactlyOnceWith({ kind: 'chat', chatId: 'dm-1' });
});

it('keeps the chat of someone else\'s agent', async () => {
  await draw();
  await arrive('agent-1');
  expect(host.textContent).toBe('chat');
  expect(state.open).not.toHaveBeenCalled();
  expect(state.forget).not.toHaveBeenCalled();
});
