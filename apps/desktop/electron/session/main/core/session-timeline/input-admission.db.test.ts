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
import { priorInputAdmission, sessionSendInput } from './input-admission';
import previousSend from '../../../../../../../tests/fixtures/session-input-with-files.json';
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
    openRuntimeFork({ forkId, parentId: 's', forkFromProviderSessionId: 'provider-parent' });
    try {
      forkStore.enqueue({ sessionId: forkId, messageId: 'fork-input', text: '  original  ', kind: 'ordinary',
        delivery: { queue: true, origin: 'manual', steerIfBusy: true } });
      const replay = { conversationId: forkId, clientMessageId: 'fork-input', text: 'original', steerIfBusy: true as const };
      expect(readAcceptedMessage(replay.clientMessageId)).toBeUndefined();
      expect(priorInputAdmission(replay)).toBe('accepted');
      expect(priorInputAdmission({ ...replay, steerIfBusy: undefined })).toBe('uncertain');
      expect(priorInputAdmission({ ...replay, text: 'changed' })).toBe('uncertain');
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
    // The legacy outbox's pending session-direct custody: a terminal harness not yet run by session-life.
    fixture.sqlite.prepare("UPDATE sessions SET provider = 'opencode' WHERE id = 's'").run();
    publications = startNativeConversationPublicationHost({
      context: async () => ({ ownerUserId: 'owner', deviceId: 'device' }),
      address: async () => ({ chatId: 'dm', agentUserId: 'agent' }),
      publish: async () => { throw Error('offline'); }, failed: () => {},
    });
    setSessionMessageRouter(async () => ({ status: 'not-ready', preserve: true, reason: 'provider unavailable' }));
    const target = { id: 's', projectId: 'p', runtime: 'pty', providerId: 'opencode' } as SessionWriteTarget;
    await expect(deliverSessionText(target, { text: 'caption', clientMessageId: 'input' })).rejects.toThrow('kept');
    const publication = nativeInputPublication('s', 'input');
    expect(publication).toMatchObject({ sessionId: 's', ownerUserId: 'owner' });
    const input = { conversationId: 's', clientMessageId: 'input', text: 'caption' };
    expect(priorInputAdmission(input)).toBe('accepted');
    if (state === 'accepted') acceptPendingSessionDirectMessage('s', 'input');
    else rejectPendingSessionDirectMessage('s', 'input', new Error('native startup failed'));
    expect(JSON.parse(readAcceptedMessage('input')!.metadata!).state).toBe(state);
    expect(nativeInputPublication('s', 'input')?.id).toBe(publication!.id);
    expect(priorInputAdmission(input)).toBe('accepted');
    expect(priorInputAdmission({ ...input, text: 'changed caption' })).toBe('uncertain');
  });

  it.each(['delivery', 'sourceInput'] as const)('matches a persisted attachment receipt from the previous client (%s)', where => {
    const { text, files, clientRequestId } = previousSend.input;
    const original = { conversationId: 's', clientMessageId: clientRequestId, text, files };
    const metadata = { kind: 'session-direct', [where]: where === 'sourceInput' ? { text, files } : { files, queue: true, origin: 'manual' } };
    fixture.sqlite.prepare('INSERT INTO messages (id,session_id,content,sender,metadata) VALUES (?, ?, ?, ?, ?)').run(
      clientRequestId, 's', text, 'user', JSON.stringify(metadata));
    expect(priorInputAdmission(sessionSendInput(original))).toBe('accepted');
    expect(priorInputAdmission(sessionSendInput({ ...original, text: 'Changed caption' }))).toBe('uncertain');
    // The original host compared the file itself even when a stale copy of its prompt text accompanied a different ID.
    expect(priorInputAdmission(sessionSendInput({ ...original, files: [{ ...files[0], itemId: 'different-file' }] }))).toBe('uncertain');
    expect(fixture.sqlite.prepare('SELECT count(*) AS n FROM messages WHERE id=?').get(clientRequestId)).toEqual({ n: 1 });
  });

  it.each(['acp', 'pty'] as const)('recognizes the original %s input after a lost ACK', async (runtime) => {
    fixture.sqlite.prepare('UPDATE sessions SET runtime=? WHERE id=?').run(runtime, 's');
    const target = { id: 's', projectId: 'p', runtime, providerId: 'codex' } as SessionWriteTarget;
    await deliverSessionText(target, { text: '  original caption  ', clientMessageId: 'input' });
    const receipt = readAcceptedMessage('input');
    expect(receipt).toBeTruthy();
    expect(JSON.parse(receipt!.metadata!).kind).toBe('session-direct');
    // The initial response was lost; a later provider refusal must not retract this custody.
    fixture.sqlite.prepare("UPDATE sessions SET provider='' WHERE id='s'").run();
    const input = { conversationId: 's', clientMessageId: 'input', text: 'original caption' };
    expect(priorInputAdmission(input)).toBe('accepted');
    expect(priorInputAdmission({ ...input, text: 'changed caption' })).toBe('uncertain');
    expect(fixture.sqlite.prepare("SELECT count(*) AS n FROM messages WHERE id='input'").get()).toEqual({ n: 1 });
  });
});
