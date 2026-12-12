import { expect, it, vi } from 'vitest';
import type { NativePublication } from './native-publication-journal';

const broadcast = vi.hoisted(() => vi.fn());
vi.mock('@main/lib/host-ipc', () => ({ getHostIpc: () => ({ broadcast }) }));
vi.mock('@main/lib/logger', () => ({ log: { warn: vi.fn() } }));
vi.mock('./native-publication-journal', () => ({
  onNativePublicationQueued: () => () => {},
  pendingNativePublications: () => [{ id: 'publication-a', sessionId: 'session-a', ownerUserId: 'owner-a', deviceId: 'device-a', agentUserId: 'agent-a', chatId: 'chat-a' } as NativePublication],
  saveNativePublication: vi.fn(), nativePublicationInputId: () => [],
  rememberNativePublicationRefusal: (id: string) => ({ id, sessionId: 'session-a', refused: true }),
}));
vi.mock('../session-timeline/session-rows', () => ({ readSessionRow: () => ({ runtime: 'acp' }), recordReadable: () => true }));
vi.mock('../session-timeline/timeline-entries', () => ({
  // Subscriptions read through `acquireForReader` (a record not written yet is a stand-in to a reader).
  acquireForReader: async () => ({ ok: true, value: { timeline: { getCursor: () => ({ epoch: 'e', seq: 1 }), subscribe: () => () => {} } } }),
  release: vi.fn(), entries: new Map(), evict: vi.fn(), onRecordSourceFailed: vi.fn(),
  fail: (code: string, message: string) => ({ ok: false, error: { code, message } }),
}));
import { startNativeConversationPublicationHost } from './native-publication-host';
import { subscribe, unsubscribe, unsubscribeAll } from '../session-timeline/subscriptions';

it('delivers refusals only to the matching timeline subscription without broadcasting them to host connections', async () => {
  const own = vi.fn(), foreign = vi.fn();
  await subscribe({ conversationId: 'session-a', subscriptionId: 'own', cursor: { epoch: 'e', seq: 1 } }, own);
  await subscribe({ conversationId: 'session-b', subscriptionId: 'foreign', cursor: { epoch: 'e', seq: 1 } }, foreign);
  const host = startNativeConversationPublicationHost({
    context: async () => ({ ownerUserId: 'owner-a', deviceId: 'device-a', agentUserId: 'agent-a' }),
    address: async () => ({ chatId: 'chat-a', agentUserId: 'agent-a' }),
    publish: async () => { throw new Error('refused', { cause: { code: '42501', message: 'native_conversation_publication_denied' } }); },
    failed: vi.fn(),
  });
  try {
    await host.flush();
    expect(own).toHaveBeenCalledExactlyOnceWith({ subscriptionId: 'own', result: { ok: true, batch: {
      from: 1, cursor: { epoch: 'e', seq: 1 }, turns: [], removedTurnIds: [], settlements: [], nativePublicationFailures: ['publication-a'],
    } } });
    expect(foreign).not.toHaveBeenCalled();
    expect(broadcast).not.toHaveBeenCalled();
    unsubscribe('own');
    host.identityChanged();
    await host.flush();
    expect(own).toHaveBeenCalledTimes(1);
    expect(foreign).not.toHaveBeenCalled();
    expect(broadcast).not.toHaveBeenCalled();
  } finally {
    host.dispose();
    unsubscribeAll();
  }
});
