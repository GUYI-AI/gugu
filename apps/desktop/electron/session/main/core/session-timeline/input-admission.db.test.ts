import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { openFixture } from '@tooling/utils/db';
import type { AppDb } from '@main/db/client';
import type { SessionWriteTarget } from './write-bridge';

const state = vi.hoisted(() => ({ db: undefined as AppDb | undefined, enqueue: vi.fn() }));
vi.mock('@main/db/client', () => ({ get db() { if (!state.db) throw new Error('No fixture'); return state.db; } }));
vi.mock('@main/core/sessions/session-life', () => ({ sessionLife: () => ({ enqueue: state.enqueue }) }));
vi.mock('@gugu/session-plugins/agents', () => ({ resolveSessionpageSessionIntegration: () => ({ identity: 'addressable', messageTransport: 'router' }) }));
vi.mock('@main/core/projects/utils', () => ({ resolveSession: () => null }));
vi.mock('@main/core/projects/resolve-session', () => ({ resolveSession: () => null }));
vi.mock('@main/lib/logger', () => ({ log: { warn: vi.fn(), info: vi.fn(), error: vi.fn() } }));
vi.mock('@main/lib/events', () => ({ events: { emit: vi.fn() } }));
vi.mock('@main/core/acp/runtime-process/host', () => ({ getAcpRuntimeClient: vi.fn() }));
vi.mock('@main/core/acp/session-summary-reader', () => ({ readAcpSessionSummaries: async () => ({}) }));
vi.mock('@main/core/pty/answer-question', () => ({ writeKeyBeats: vi.fn() }));
vi.mock('@main/core/agents/plugin-registry', () => ({ isValidProviderId: () => true, getPlugin: vi.fn() }));

import { enqueuePending } from '../sessions/session-pending';
import { forkStore, openRuntimeFork } from '../sessions/session-life-forks';
import { acceptPendingSessionDirectMessage, readAcceptedMessage, rejectPendingSessionDirectMessage } from '../sessions/sendMessage';
import { setSessionMessageRouter } from '../sessions/session-message-router';
import { deliverSessionText } from './write-bridge';
import { priorInputAdmission } from './input-admission';
import { startNativeConversationPublicationHost } from '../sessions/native-publication-host';
import { nativeInputPublication, pendingNativePublications } from '../sessions/native-publication-journal';
import { recordNativePublicationTurn } from '../sessions/native-publication-turn';

describe('task input custody from the real write receipts', () => {
  let fixture: Awaited<ReturnType<typeof openFixture>>;
  let publications: ReturnType<typeof startNativeConversationPublicationHost> | undefined;
  beforeEach(async () => {
    fixture = await openFixture('empty'); state.db = fixture.db;
    fixture.sqlite.exec(`INSERT INTO projects (id,name,path) VALUES ('p','P','/repo');
      INSERT INTO sessions (id,project_id,provider,runtime,config) VALUES ('s','p','codex','pty','{"version":"1","type":"pty"}');`);
    state.enqueue.mockImplementation(enqueuePending);
    setSessionMessageRouter(async (_sessionId, message) => ({ status: 'accepted', messageId: message.id }));
  });
  afterEach(() => { publications?.dispose(); publications = undefined; setSessionMessageRouter(null); fixture.close(); state.db = undefined; state.enqueue.mockReset(); });

  it('retains the side chat receipt only for its original input and steering mode', () => {
    const forkId = 'side-chat';
    const file = { itemId: 'd01ce639-d1ab-4880-b578-c9cba0ff31d8', name: 'a.txt', mimeType: 'text/plain', sizeBytes: 4, promptText: 'a.txt' };
    openRuntimeFork({ forkId, parentId: 's', forkFromProviderSessionId: 'provider-parent' });
    try {
      forkStore.enqueue({ sessionId: forkId, messageId: 'fork-input', text: '  original  ', kind: 'ordinary',
        delivery: { queue: true, origin: 'manual', steerIfBusy: true, files: [file] } });
      const replay = { conversationId: forkId, clientMessageId: 'fork-input', text: 'original', files: [file], steerIfBusy: true as const };
      expect(readAcceptedMessage(replay.clientMessageId)).toBeUndefined();
      expect(priorInputAdmission(replay)).toBe('accepted');
      expect(priorInputAdmission({ ...replay, steerIfBusy: undefined })).toBe('uncertain');
      expect(priorInputAdmission({ ...replay, files: [{ ...file, itemId: 'b7c2a0f4-5a51-4d8e-9a43-2f6b6f0e1c11' }] })).toBe('uncertain');
    } finally { forkStore.remove(forkId); }
  });

  it.each(['acp', 'pty'] as const)('journals manual %s input at admission and reuses its ID after lost ACK and transcript settlement', async runtime => {
    fixture.sqlite.prepare('UPDATE sessions SET runtime=? WHERE id=?').run(runtime, 's');
    publications = startNativeConversationPublicationHost({
      context: async () => ({ ownerUserId: 'owner', deviceId: 'device', agentUserId: 'agent' }),
      address: async () => ({ chatId: 'dm', agentUserId: 'agent' }),
      publish: async () => { throw Error('offline'); }, failed: () => {},
    });
    const target = { id: 's', projectId: 'p', runtime, providerId: 'codex' } as SessionWriteTarget;
    await deliverSessionText(target, { text: 'personal input', clientMessageId: 'manual-input' });
    const admission = nativeInputPublication('s', 'manual-input');
    expect(admission).toMatchObject({ sessionId: 's', ownerUserId: 'owner', deviceId: 'device' });
    await deliverSessionText(target, { text: 'personal input', clientMessageId: 'manual-input' });
    expect(nativeInputPublication('s', 'manual-input')?.id).toBe(admission!.id);
    const settled = recordNativePublicationTurn({ sessionId: 's', rowId: 'turn', source: 'live', context: null,
      turn: { id: 'turn', seq: 0, initiator: 'user', trigger: { kind: 'owner' }, startedAt: Date.now(),
        items: [{ kind: 'message', id: 'provider-input', seq: 0, role: 'user', text: 'personal input', _meta: { guguClientMessageId: 'manual-input' } }] },
    }, fixture.db);
    expect(settled.items[0]).toMatchObject({ _meta: { guguPublicationId: admission!.id, guguPublicationAt: admission!.occurredAt } });
    expect(pendingNativePublications()).toHaveLength(1);
  });

  it.each(['accepted', 'failed'] as const)('retains the original PTY file payload when a queued receipt becomes %s', async state => {
    publications = startNativeConversationPublicationHost({
      context: async () => ({ ownerUserId: 'owner', deviceId: 'device' }),
      address: async () => ({ chatId: 'dm', agentUserId: 'agent' }),
      publish: async () => { throw Error('offline'); }, failed: () => {},
    });
    setSessionMessageRouter(async () => ({ status: 'not-ready', preserve: true, reason: 'provider unavailable' }));
    const files = [{ itemId: 'd01ce639-d1ab-4880-b578-c9cba0ff31d8', name: 'a.txt', mimeType: 'text/plain', sizeBytes: 4, promptText: '[附件] a.txt (text/plain)' }];
    const target = { id: 's', projectId: 'p', runtime: 'pty', providerId: 'codex' } as SessionWriteTarget;
    await expect(deliverSessionText(target, { text: 'caption', clientMessageId: 'input', files })).rejects.toThrow('kept');
    const publication = nativeInputPublication('s', 'input');
    expect(publication).toMatchObject({ sessionId: 's', ownerUserId: 'owner' });
    const input = { conversationId: 's', clientMessageId: 'input', text: 'caption', files };
    expect(priorInputAdmission(input)).toBe('accepted');
    if (state === 'accepted') acceptPendingSessionDirectMessage('s', 'input');
    else rejectPendingSessionDirectMessage('s', 'input', new Error('native startup failed'));
    expect(JSON.parse(readAcceptedMessage('input')!.metadata!).state).toBe(state);
    expect(nativeInputPublication('s', 'input')?.id).toBe(publication!.id);
    expect(priorInputAdmission(input)).toBe('accepted');
    expect(priorInputAdmission({ ...input, files: [{ ...files[0]!, itemId: 'e02ce639-d1ab-4880-b578-c9cba0ff31d9' }] })).toBe('uncertain');
  });

  it.each([
    ['acp', false], ['acp', true], ['pty', false], ['pty', true],
  ] as const)('recognizes the original %s input after a lost ACK (files=%s)', async (runtime, withFiles) => {
    fixture.sqlite.prepare('UPDATE sessions SET runtime=? WHERE id=?').run(runtime, 's');
    const target = { id: 's', projectId: 'p', runtime, providerId: 'codex' } as SessionWriteTarget;
    const files = withFiles ? [{ itemId: 'd01ce639-d1ab-4880-b578-c9cba0ff31d8', name: 'a.txt', mimeType: 'text/plain', sizeBytes: 4, promptText: '[附件] a.txt (text/plain)' }] : undefined;
    await deliverSessionText(target, { text: '  original caption  ', clientMessageId: 'input', files });
    const receipt = readAcceptedMessage('input');
    expect(receipt).toBeTruthy();
    expect(JSON.parse(receipt!.metadata!).kind).toBe('session-direct');
    // The initial response was lost; a later provider refusal must not retract this custody.
    fixture.sqlite.prepare("UPDATE sessions SET provider='' WHERE id='s'").run();
    const input = { conversationId: 's', clientMessageId: 'input', text: 'original caption', files };
    expect(priorInputAdmission(input)).toBe('accepted');
    expect(priorInputAdmission({ ...input, text: 'changed caption' })).toBe('uncertain');
    if (files) expect(priorInputAdmission({ ...input, files: [{ ...files[0]!, itemId: 'e02ce639-d1ab-4880-b578-c9cba0ff31d9' }] })).toBe('uncertain');
    expect(fixture.sqlite.prepare("SELECT count(*) AS n FROM messages WHERE id='input'").get()).toEqual({ n: 1 });
  });
});
