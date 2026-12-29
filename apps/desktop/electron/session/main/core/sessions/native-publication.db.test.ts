import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { openFixture } from '@tooling/utils/db';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import type { AppDb } from '@main/db/client';
import type { TranscriptTurn } from '@gugu/session-core/acp';
import { nativePromptMeta } from '@gugu/session-core/acp/native-prompt';
import { createSessionRecordSource, createSessionTimeline } from '@gugu/session-core/session-record';
const mock = vi.hoisted(() => ({ db: undefined as AppDb | undefined }));
vi.mock('@main/db/client', () => ({ get db() { if (!mock.db) throw new Error('Missing fixture'); return mock.db; } }));
vi.mock('@main/lib/events', () => ({ events: { emit: vi.fn() } }));
vi.mock('../activity/signals', () => ({ activitySignal: vi.fn() }));
import { nativeInputPublication, pendingNativePublications, queueNativeInput, queueNativePublication, type NativePublicationContext } from './native-publication-journal';
import { nativePublicationFailures, startNativeConversationPublicationHost } from './native-publication-host';
import { recordNativePublicationTurn } from './native-publication-turn';
import { observeCommittedTurn } from './committed-turn-observer';
import { nativePromptReceipt, promptTurnByNativeId, promptTurnsByReceipt } from './native-prompt-receipts';
import { enqueuePending } from './session-pending';
let fixture: Awaited<ReturnType<typeof openFixture>>;
let host: ReturnType<typeof startNativeConversationPublicationHost> | undefined;
const owner: NativePublicationContext = { ownerUserId: 'owner-a', deviceId: 'device-a', agentUserId: 'agent-a' };
const at = '2026-11-01T12:00:00.000Z';
const address = async () => ({ chatId: 'dm-a', agentUserId: 'agent-a' });
const record = (): TranscriptTurn => ({ id: 'runtime:turn:0', referenceId: 'immutable-turn-a', seq: 7,
  initiator: 'user', trigger: { kind: 'owner' }, startedAt: Date.parse(at), endedAt: Date.parse(at) + 1,
  items: [{ kind: 'message', id: 'provider-user', role: 'user', seq: 0, text: 'hello', _meta: { guguClientMessageId: 'input-a' } },
    { kind: 'message', id: 'provider-reply', role: 'assistant', seq: 1, text: 'reply' }] });
beforeEach(async () => {
  fixture = await openFixture('empty'); mock.db = fixture.db;
  fixture.sqlite.exec("INSERT INTO projects(id,name,path) VALUES('p','Fixture','/fixture'); INSERT INTO sessions(id,project_id) VALUES('s','p')");
});
afterEach(() => { vi.useRealTimers(); host?.dispose(); host = undefined; fixture.close(); mock.db = undefined; });

it('rolls the publication back with rejected local admission, and never reconstructs it from history', () => {
  expect(() => fixture.db.transaction(tx => { queueNativeInput(owner, 's', 'input-a', at, tx); throw Error('admission failed'); })).toThrow('admission failed');
  expect(pendingNativePublications()).toEqual([]);
  expect(nativeInputPublication('s', 'input-a')).toBeUndefined();
  for (const source of ['revision', 'backfill'] as const) recordNativePublicationTurn({ sessionId: 's', rowId: 'old', source, turn: record(), context: owner }, fixture.db);
  expect(pendingNativePublications()).toEqual([]);
});

it('stores input and publication atomically once through the real lifecycle admission', () => {
  const input = { sessionId: 's', messageId: 'input-a', text: 'hello', kind: 'ordinary' as const, personalPublication: owner };
  expect(enqueuePending(input).inserted).toBe(true);
  const original = pendingNativePublications()[0]!;
  expect(enqueuePending(input).inserted).toBe(false);
  expect(pendingNativePublications()).toEqual([original]);
  expect(nativeInputPublication('s', 'input-a')?.id).toBe(original.id);
  // Whether an input is personal is the caller's one judgement (nativePersonalInputContext): a background input has no context.
  enqueuePending({ sessionId: 's', messageId: 'background', text: 'hello', kind: 'session-direct' });
  expect(pendingNativePublications()).toHaveLength(1);
});

it('uses the original input owner and UUID at settlement, then keeps reply IDs across aliases and late revisions', () => {
  const input = queueNativeInput(owner, 's', 'input-a', at, fixture.db);
  const foreign = { ownerUserId: 'owner-b', deviceId: 'device-b', agentUserId: 'agent-b' };
  const first = recordNativePublicationTurn({ sessionId: 's', rowId: 's:10', source: 'live', turn: record(), context: foreign }, fixture.db);
  const pending = pendingNativePublications();
  expect(pending).toHaveLength(2);
  expect(pending.every(entry => entry.ownerUserId === owner.ownerUserId)).toBe(true);
  expect(first.items[0]).toMatchObject({ _meta: { guguPublicationId: input.id, guguPublicationAt: at } });
  const revised = { ...first, seq: 10, endedAt: Date.parse(at) + 500, items: first.items.map(item => ({ ...item, id: 'new-provider-alias:' + item.id })) };
  const second = recordNativePublicationTurn({ sessionId: 's', rowId: 's:10', source: 'revision', turn: revised, context: null }, fixture.db);
  expect(pendingNativePublications()).toEqual(pending.map(({ messageAliases, ...entry }, index) => ({
    ...entry, messageAliases: [...messageAliases!, `new-provider-alias:${first.items[index]!.id}`],
  })));
  expect(second.items[1]).toMatchObject({ _meta: { guguPublicationId: pending[1]!.id, guguPublicationAt: pending[1]!.occurredAt } });
  recordNativePublicationTurn({ sessionId: 's', rowId: 's:10', source: 'revision', context: null, turn: { ...revised,
    items: [...revised.items, { kind: 'message', id: 'late-reply', seq: 2, role: 'assistant', text: 'a genuinely late message' }] } }, fixture.db);
  expect(pendingNativePublications()).toHaveLength(3);
  expect(new Set(pendingNativePublications().map(entry => entry.id)).size).toBe(3);
});

it('publishes attachment-only personal replies and owner notifications, excluding background', () => {
  const turn: TranscriptTurn = { ...record(), initiator: 'agent', trigger: { kind: 'delivery' }, items: [
    { kind: 'message', id: 'background', seq: 0, role: 'assistant', text: 'group work' },
    { kind: 'message', id: 'owner', seq: 1, role: 'user', text: 'my input', _meta: { guguOrigin: 'manual' } },
    { kind: 'message', id: 'empty', seq: 2, role: 'assistant', text: '' },
    { kind: 'message', id: 'file', seq: 3, role: 'assistant', text: '', attachments: [{ id: 'f', name: 'file.png', mimeType: 'image/png' }] },
    { kind: 'message', id: 'delivery', seq: 4, role: 'user', text: 'another delivery', _meta: { guguOrigin: 'communication' } },
    { kind: 'message', id: 'background-again', seq: 5, role: 'assistant', text: 'group work again' },
    { kind: 'message', id: 'notification', seq: 6, role: 'assistant', text: 'owner action required', ownerNotification: { requestId: 'notification', requestHash: 'fixture' } },
  ] };
  recordNativePublicationTurn({ sessionId: 's', rowId: 's:1', source: 'live', turn, context: owner }, fixture.db);
  expect(pendingNativePublications()).toHaveLength(3);
});

it('retries an uncertain committed publication with its frozen key and destination across restart', async () => {
  const entry = queueNativePublication(owner, 's', at, fixture.db);
  const attempts: unknown[] = [];
  const failed = vi.fn();
  host = startNativeConversationPublicationHost({ context: async () => owner, address,
    publish: async sent => { attempts.push(sent); throw Error('reply lost after server commit'); }, failed });
  await host.flush(); host.dispose();
  expect(pendingNativePublications()[0]).toMatchObject({ id: entry.id, chatId: 'dm-a', occurredAt: at });
  host = startNativeConversationPublicationHost({ context: async () => owner, address: async () => { throw Error('must reuse frozen address'); },
    publish: async sent => { attempts.push(sent); return { accountRevision: '90071992547409931', already: true }; }, failed });
  await host.flush();
  expect(attempts[1]).toEqual(attempts[0]);
  expect(pendingNativePublications()).toEqual([]);
});

it('parks another account’s pending publication and resumes only under its captured owner', async () => {
  const entry = queueNativeInput(owner, 's', 'input-a', at, fixture.db);
  let current = { ...owner, ownerUserId: 'owner-b' };
  const publish = vi.fn(async () => ({ accountRevision: '3', already: false }));
  host = startNativeConversationPublicationHost({ context: async () => current, address, publish, failed: error => { throw error; } });
  await host.flush(); expect(publish).not.toHaveBeenCalled();
  current = owner; await host.flush(); expect(publish).toHaveBeenCalledTimes(1);
  expect(queueNativeInput(owner, 's', 'input-a', at, fixture.db)).toMatchObject({ id: entry.id, ack: { accountRevision: '3' } });
  expect(pendingNativePublications()).toEqual([]);
});

it('publishes live transcript commits, once per turn, but leaves replay and a revision of an unpublished turn silent', async () => {
  host = startNativeConversationPublicationHost({ context: async () => owner, address,
    publish: async () => { throw Error('offline'); }, failed: () => {} });
  await observeCommittedTurn({ sessionId: 's', source: 'replay', turn: { ...record(), seq: 0 } });
  await observeCommittedTurn({ sessionId: 's', source: 'revision', turn: record() });
  expect(pendingNativePublications()).toEqual([]);
  const live = { ...record(), id: 'runtime:turn:1', referenceId: 'new-live-turn', seq: 1 };
  await observeCommittedTurn({ sessionId: 's', source: 'live', turn: live });
  expect(pendingNativePublications()).toHaveLength(2);
  await observeCommittedTurn({ sessionId: 's', source: 'revision', turn: { ...live, endedAt: live.endedAt! + 20 } });
  expect(pendingNativePublications()).toHaveLength(2);
});

it('freezes the turn\'s bytes while admission and global ordering commit with the canonical row', async () => {
  const { prepareNativePublicationTurn } = await import('./native-publication-turn')
  const prepared = prepareNativePublicationTurn({ sessionId: 's', rowId: 's:7', source: 'live', turn: record(), context: owner }, fixture.db)
  const serialized = JSON.stringify(prepared.turn)
  expect(pendingNativePublications()).toEqual([])
  await Promise.resolve()
  queueNativePublication(owner, 's', at, fixture.db)
  fixture.db.transaction(tx => prepared.commit(tx))
  expect(JSON.stringify(prepared.turn)).toBe(serialized)
  const entries = pendingNativePublications()
  expect(new Set(entries.map(entry => entry.order)).size).toBe(entries.length)
  for (const item of prepared.turn.items) if (item.kind === 'message') expect(entries.some(entry => entry.id === item._meta?.guguPublicationId)).toBe(true)
})


const publicationDenied = () => new Error('Native personal-message publication failed: native_conversation_publication_denied', {
  cause: { code: '42501', message: 'native_conversation_publication_denied' },
});
it('parks only an explicit publication denial across clocks, new admissions and ordinary flushes', async () => {
  vi.useFakeTimers();
  const entry = queueNativeInput(owner, 's', 'input-a', at, fixture.db);
  const publish = vi.fn(async (_sent: import('./native-publication-journal').NativePublication) => { throw publicationDenied(); });
  host = startNativeConversationPublicationHost({ context: async () => owner, address, publish, failed: vi.fn() });
  await host.flush();
  await vi.advanceTimersByTimeAsync(90_000);
  await host.flush();
  queueNativeInput(owner, 's', 'input-b', at, fixture.db);
  await Promise.resolve(); await host.flush();
  await vi.advanceTimersByTimeAsync(90_000);
  expect(publish.mock.calls.map(([sent]) => sent.id)).toEqual([entry.id, expect.any(String)]);
  expect(pendingNativePublications()).toHaveLength(2);
  expect(pendingNativePublications()[0]).toMatchObject({ id: entry.id, chatId: 'dm-a' });
  expect(pendingNativePublications().every(item => !item.ack)).toBe(true);
});
it('keeps a record whose binding is gone without retrying it on a timer', async () => {
  vi.useFakeTimers();
  const entry = queueNativePublication(owner, 's', at, fixture.db);
  let agentUserId = 'agent-b';
  const context = vi.fn(async () => ({ ...owner, agentUserId }));
  const publish = vi.fn(async () => ({ accountRevision: '3', already: false }));
  const deps = { context, address, publish, failed: vi.fn() };
  host = startNativeConversationPublicationHost(deps);
  await host.flush(); await vi.advanceTimersByTimeAsync(90_000);
  expect(context).toHaveBeenCalledTimes(1);
  host.authRefreshed(); await host.flush();
  expect(context).toHaveBeenCalledTimes(1);
  host.dispose(); host = startNativeConversationPublicationHost(deps);
  await host.flush(); await vi.advanceTimersByTimeAsync(90_000);
  expect(context).toHaveBeenCalledTimes(2);
  expect(pendingNativePublications()).toMatchObject([{ id: entry.id }]);
  expect(publish).not.toHaveBeenCalled();
  agentUserId = 'agent-a';
  host.identityChanged(); await host.flush();
  expect(pendingNativePublications()).toEqual([]);
});

it('allows one new attempt per identity notification and host restart, keeping the original UUID', async () => {
  const entry = queueNativeInput(owner, 's', 'input-a', at, fixture.db);
  const publish = vi.fn(async (_sent: import('./native-publication-journal').NativePublication) => { throw publicationDenied(); });
  const deps = { context: async () => owner, address, publish, failed: vi.fn() };
  host = startNativeConversationPublicationHost(deps);
  await host.flush(); await host.flush();
  expect(publish).toHaveBeenCalledTimes(1);
  host.identityChanged(); await host.flush(); await host.flush();
  expect(publish).toHaveBeenCalledTimes(2);
  host.dispose(); host = startNativeConversationPublicationHost(deps);
  await host.flush(); await host.flush();
  expect(publish).toHaveBeenCalledTimes(3);
  expect(publish.mock.calls.every(([sent]) => sent.id === entry.id)).toBe(true);
});
it('a new token for the same account resends what failed on the old one, never a denied entry; a new account does', async () => {
  // Hourly token refreshes used to count as identity changes and replay every denied entry each hour.
  vi.useFakeTimers();
  const denied = queueNativeInput(owner, 's', 'input-denied', at, fixture.db);
  const expired = queueNativeInput(owner, 's', 'input-expired', at, fixture.db);
  let tokenFresh = false;
  const publish = vi.fn(async (sent: import('./native-publication-journal').NativePublication) => {
    if (sent.id === denied.id) throw publicationDenied();
    if (!tokenFresh) throw new Error('Native personal-message publication failed: JWT expired', { cause: { code: 'PGRST303', message: 'JWT expired' } });
    return { accountRevision: '9', already: false };
  });
  const tries = (id: string) => publish.mock.calls.filter(([sent]) => sent.id === id).length;
  host = startNativeConversationPublicationHost({ context: async () => owner, address, publish, failed: vi.fn() });
  await host.flush();
  expect(tries(denied.id)).toBe(1);
  expect(pendingNativePublications().map(item => item.id)).toEqual([denied.id, expired.id]);

  tokenFresh = true;
  host.authRefreshed(); await host.flush();
  expect(pendingNativePublications().map(item => item.id)).toEqual([denied.id]);
  expect(nativePublicationFailures('s')).toEqual([denied.id, 'input-denied']);
  await vi.advanceTimersByTimeAsync(90_000);
  host.authRefreshed(); await host.flush();
  expect(tries(denied.id)).toBe(1);

  host.identityChanged(); await host.flush();
  expect(tries(denied.id)).toBe(2);
});
it.each([
  new Error('other denial', { cause: { code: '42501', message: 'other_denial' } }),
  new Error('native_conversation_publication_denied', { cause: { code: '500', message: 'native_conversation_publication_denied' } }),
  Error('native_conversation_publication_denied'),
  Error('fetch failed'),
])('keeps ordinary recovery for non-target errors: %s', async error => {
  vi.useFakeTimers(); queueNativeInput(owner, 's', 'input-a', at, fixture.db);
  const publish = vi.fn().mockRejectedValueOnce(error).mockResolvedValue({ accountRevision: '8', already: false });
  host = startNativeConversationPublicationHost({ context: async () => owner, address, publish, failed: vi.fn() });
  await host.flush(); await vi.advanceTimersByTimeAsync(15_000);
  expect(publish).toHaveBeenCalledTimes(2);
  expect(pendingNativePublications()).toEqual([]);
});

it('keeps the failure visible through retry until a real ACK, then removes only the view state', async () => {
  const entry = queueNativeInput(owner, 's', 'input-a', at, fixture.db);
  const publish = vi.fn().mockRejectedValue(publicationDenied());
  host = startNativeConversationPublicationHost({ context: async () => owner, address, publish, failed: vi.fn() });
  await host.flush();
  expect(nativePublicationFailures('s')).toEqual([entry.id, 'input-a']);
  expect(nativePublicationFailures('another-session')).toEqual([]);
  publish.mockImplementationOnce(async () => {
    expect(nativePublicationFailures('s')).toEqual([entry.id, 'input-a']);
    return { accountRevision: '4', already: true };
  });
  host.identityChanged(); await host.flush();
  expect(nativePublicationFailures('s')).toEqual([]);
  expect(nativeInputPublication('s', 'input-a')).toMatchObject({ id: entry.id, ack: { accountRevision: '4', already: true } });
});

it('keeps Codex input and reply refusals once the record holds the turn too and clears each only on its ACK', async () => {
  const root = await mkdtemp(join(tmpdir(), 'publication-record-'));
  const thread = '01a20e21-ffaf-7ff0-ac0b-9cda461fa5b3';
  const file = join(root, '2026', '11', '01', `rollout-${thread}.jsonl`);
  const line = (type: string, payload: object) => JSON.stringify({ timestamp: at, type, payload }) + '\n';
  const meta = line('session_meta', { id: thread });
  await mkdir(dirname(file), { recursive: true });
  await writeFile(file, meta);
  const open = () => createSessionTimeline(createSessionRecordSource({ harness: 'codex', providerSessionId: thread, roots: [root] }), {
    sessionId: 's',
    hostPrompts: digest => nativePromptReceipt('s', digest),
    promptTurns: { byReceipt: digest => promptTurnsByReceipt('s', digest), byNativeId: id => promptTurnByNativeId('s', id) },
  });
  const timeline = await open();
  try {
    const input = queueNativeInput(owner, 's', 'input-a', at, fixture.db);
    const accepted = new Set<string>();
    const publish = vi.fn(async (entry: { id: string }) => {
      if (!accepted.has(entry.id)) throw publicationDenied();
      return { accountRevision: '11', already: false };
    });
    const deps = { context: async () => owner, address, publish, failed: vi.fn() };
    host = startNativeConversationPublicationHost(deps);
    const live: TranscriptTurn = { ...record(), items: [
      { kind: 'message', id: 'input-a', seq: 0, role: 'user', text: 'hello', _meta: {
        ...nativePromptMeta([{ type: 'text', text: 'hello' }]), guguClientMessageId: 'input-a', guguNativeMessageId: 'codex-input-1',
      } },
      { kind: 'message', id: 'runtime:turn:0:message:codex-reply-1', seq: 1, role: 'assistant', text: 'reply' },
    ] };
    timeline.syncActiveTurn({ ...live, endedAt: undefined, items: live.items.slice(0, 1) });
    await host.flush();
    expect((await timeline.getSnapshot()).turns.at(-1)?.items[0]).toMatchObject({ id: 'input-a', _meta: { guguClientMessageId: 'input-a' } });
    expect(nativePublicationFailures('s')).toEqual([input.id, 'input-a']);

    await observeCommittedTurn({ sessionId: 's', source: 'live', turn: live });
    await host.flush();
    await writeFile(file, meta
      + line('event_msg', { type: 'task_started', turn_id: 'codex-turn-1' })
      + line('response_item', { type: 'message', role: 'user', content: [{ type: 'input_text', text: 'hello' }] })
      + line('event_msg', { type: 'item_completed', item: { type: 'UserMessage', id: 'codex-input-1' } })
      + line('event_msg', { type: 'item_completed', item: { type: 'AgentMessage', id: 'codex-reply-1' } })
      + line('response_item', { type: 'message', id: 'codex-reply-1', role: 'assistant', content: [{ type: 'output_text', text: 'reply' }] })
      + line('event_msg', { type: 'task_complete', turn_id: 'codex-turn-1' }));
    timeline.syncActiveTurn(null);
    await timeline.catchUp();

    // The turn stays the one its host drew: the record's copy of it is not drawn in its place.
    const settled = (await timeline.getSnapshot()).turns.at(-1)!;
    expect(settled.items[0]).toMatchObject({ id: 'input-a', _meta: { guguNativeMessageId: 'codex-input-1' } });
    const [refusedInput, refusedReply] = pendingNativePublications();
    expect(refusedInput).toMatchObject({ id: input.id, refused: true });
    expect(refusedReply).toMatchObject({ refused: true });
    expect(pendingNativePublications()).toHaveLength(2);
    const inputKeys = [input.id, 'input-a', 'native-publication:user:codex-input-1'];
    const replyKeys = [refusedReply!.id, 'runtime:turn:0:message:codex-reply-1', 'native-publication:assistant:codex-reply-1'];
    expect(nativePublicationFailures('s')).toEqual([...inputKeys, ...replyKeys]);
    expect(publish.mock.calls.map(([entry]) => entry.id)).toEqual([input.id, refusedReply!.id]);

    accepted.add(refusedReply!.id);
    host.identityChanged();
    await host.flush();
    expect(nativePublicationFailures('s')).toEqual(inputKeys);
    expect(pendingNativePublications().map(entry => entry.id)).toEqual([input.id]);

    host.dispose();
    const receipt = Promise.withResolvers<{ accountRevision: string; already: boolean }>();
    publish.mockReturnValueOnce(receipt.promise);
    host = startNativeConversationPublicationHost(deps);
    expect(nativePublicationFailures('s')).toEqual(inputKeys);
    receipt.resolve({ accountRevision: '12', already: true });
    await host.flush();
    expect(nativePublicationFailures('s')).toEqual([]);
    expect(pendingNativePublications()).toEqual([]);
  } finally {
    timeline.dispose();
    await rm(root, { recursive: true, force: true });
  }
});

it('does not lose an identity notification arriving during an in-flight refusal', async () => {
  queueNativeInput(owner, 's', 'input-a', at, fixture.db);
  let reject!: (error: Error) => void;
  const first = new Promise<never>((_resolve, fail) => { reject = fail; });
  const publish = vi.fn().mockReturnValueOnce(first).mockRejectedValue(publicationDenied());
  host = startNativeConversationPublicationHost({ context: async () => owner, address, publish, failed: vi.fn() });
  await vi.waitFor(() => expect(publish).toHaveBeenCalledTimes(1));
  host.identityChanged(); reject(publicationDenied()); await host.flush(); await host.flush();
  expect(publish).toHaveBeenCalledTimes(2);
  expect(pendingNativePublications()).toHaveLength(1);
});
