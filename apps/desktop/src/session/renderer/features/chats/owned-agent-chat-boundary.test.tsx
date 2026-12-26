// @vitest-environment jsdom
// The one guard where a chat becomes a block: an owned agent's DM opens its task instead, also when the peer's identity
// arrives after the chat's summary (a block restored after a restart). Other DMs keep their chat.
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';

(globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

type Receipt = { resolve(): void; reject(error: unknown): void };
const state = vi.hoisted(() => ({ owned: new Set<string>(), known: new Set<string>(), listeners: new Set<() => void>(), open: vi.fn((_chatId: string, _receipt: Receipt) => true), forget: vi.fn(), notify: vi.fn(),
  machines: [] as { device_id: string; is_online: boolean; capabilities: object }[], loading: false, listing: false, told: new Set<() => void>() }));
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
  agentConversationOf: (kind?: string, peer?: string) =>
    kind === 'dm' && peer && state.known.has(peer) && state.owned.has(peer) ? peer : null,
  openOwnedAgentBlock: state.open,
  OpeningSuperseded: class extends Error {},
  isMissingConversation: (error: { code?: string }) => !!error.code?.endsWith('agent_conversation_missing'),
}));
vi.mock('@/lib/notices', () => ({ notify: state.notify }));
vi.mock('@/lib/userFacingError', () => ({ messageForUser: (error: Error) => error.message }));
vi.mock('@/components/chat/ChatAreaEmpty', () => ({ ChatAreaEmpty: ({ caption }: { caption: string }) => <p>{caption}</p> }));
vi.mock('@renderer/localization/use-session-messages', () => ({ useSessionMessages: () => ({ translate: (key: string) => key }) }));
vi.mock('@renderer/lib/remote-sessions/session-directory', async () => {
  const { useSyncExternalStore } = await import('react');
  return {
    useDirectoryDevices: () => state.machines,
    directoryRows: () => state.listing ? [{ session: { agent: { userId: 'agent-1' } } }] : [],
    useDeviceSessions: (select: (live: object) => unknown) => useSyncExternalStore(
      (listener: () => void) => { state.told.add(listener); return () => state.told.delete(listener); },
      () => select({ mac: { loading: state.loading } })) };
});

import { OwnedAgentChatBoundary } from './owned-agent-chat-boundary';

let host: HTMLDivElement, root: Root;
beforeEach(() => { state.owned.clear(); state.known.clear(); state.open.mockClear(); state.forget.mockClear(); state.notify.mockClear(); Object.assign(state, { machines: [], loading: false, listing: false }); host = document.createElement('div'); root = createRoot(host) });
afterEach(async () => { await act(async () => root.unmount()) });
const draw = () => act(async () => root.render(<OwnedAgentChatBoundary chatId="dm-1"><p>chat</p></OwnedAgentChatBoundary>));
const arrive = (id: string) => act(async () => { state.known.add(id); for (const listener of state.listeners) listener() });

it('opens the task when the owned agent is recognised only after the summary', async () => {
  state.owned.add('agent-1');
  await draw();
  expect(host.textContent).toBe('chat');
  await arrive('agent-1');
  expect(host.textContent).toBe('');
  expect(state.open).toHaveBeenCalledExactlyOnceWith('dm-1', expect.anything());
  expect(state.forget).not.toHaveBeenCalled();
  await act(async () => state.open.mock.calls[0]![1].resolve());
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

const tell = () => act(async () => { for (const listener of state.told) listener() });
async function drawOwned() {
  state.owned.add('agent-1'); state.known.add('agent-1');
  await draw();
  return state.open.mock.calls[0]![1];
}

it('says there is no record once every reachable machine has answered, and opens the conversation when one lists it', async () => {
  Object.assign(state, { machines: [{ device_id: 'mac', is_online: true, capabilities: {} }], loading: true });
  const receipt = await drawOwned();
  await act(async () => receipt.reject({ code: 'agent_conversation_missing' }));
  expect(host.textContent).toBe('');
  state.loading = false;
  await tell();
  expect(host.textContent).toBe('agentConversation.missingHere');
  expect(state.forget).not.toHaveBeenCalled();
  expect(state.open).toHaveBeenCalledOnce();

  state.listing = true;
  await tell();
  expect(state.open).toHaveBeenCalledTimes(2);
  await act(async () => state.open.mock.calls[1]![1].resolve());
  expect(state.forget).toHaveBeenCalledExactlyOnceWith({ kind: 'chat', chatId: 'dm-1' });
});

it('says when the conversation was only on a phone', async () => {
  const receipt = await drawOwned();
  await act(async () => receipt.reject({ code: 'phone_agent_conversation_missing' }));
  expect(host.textContent).toBe('agentConversation.missingOnPhone');
});

it('any other failure is told and the block goes; an opening another one replaced says nothing', async () => {
  const receipt = await drawOwned();
  const { OpeningSuperseded } = await import('@/lib/ownedAgentConversation');
  await act(async () => receipt.reject(new OpeningSuperseded()));
  expect(state.notify).not.toHaveBeenCalled();
  expect(state.forget).not.toHaveBeenCalled();
  await act(async () => receipt.reject(new Error('unreadable')));
  expect(state.notify).toHaveBeenCalledExactlyOnceWith({ tier: 'error', title: 'unreadable' });
  expect(state.forget).toHaveBeenCalledOnce();
});

it('does not wait for the list of an online phone, which nothing has asked for', async () => {
  state.machines = [{ device_id: 'phone', is_online: true, capabilities: { host_kind: 'phone' } }];
  const receipt = await drawOwned();
  await act(async () => receipt.reject({ code: 'agent_conversation_missing' }));
  expect(host.textContent).toBe('agentConversation.missingHere');
  expect(state.forget).not.toHaveBeenCalled();
});
