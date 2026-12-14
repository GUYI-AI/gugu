import { openFixture } from '@tooling/utils/db';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import type { AppDb } from '@main/db/client';
import { markInboxRowsRead, pullAgentInbox, resetAgentInboxReaderStateForTests, type AgentInboxReaderDeps, type AgentInboxUnreadRow } from '@gugu/core/local/agent/agentInboxReader';
import { until } from '../../../../../../../tests/support/awaitCondition';
const mocks = vi.hoisted(() => ({ db: undefined as AppDb | undefined }));
vi.mock('@main/db/client', () => ({ get db() { if (!mocks.db) throw new Error('Missing fixture'); return mocks.db; } }));
import { claimedSessionSources, lifeStore } from './session-pending';
import { SessionLife } from './session-life';

let fixture: Awaited<ReturnType<typeof openFixture>>;
beforeEach(async () => {
  resetAgentInboxReaderStateForTests();
  fixture = await openFixture('empty'); mocks.db = fixture.db;
  fixture.sqlite.exec("INSERT INTO workspaces (id,type,kind,location,path,key) VALUES ('root','local','project-root','local','/repo','root'); INSERT INTO projects (id,name,path,repository_workspace_id) VALUES ('p','P','/repo','root'); INSERT INTO sessions (id,project_id,workspace_id,title) VALUES ('s','p','root','T')");
});
afterEach(() => { resetAgentInboxReaderStateForTests(); fixture.close(); mocks.db = undefined; });
const AGENT = '00000000-0000-4000-8000-000000000001';
const CHAT = '00000000-0000-4000-8000-000000000002';
const HUMAN = '00000000-0000-4000-8000-000000000003';
const message: AgentInboxUnreadRow = {
  id: '00000000-0000-4000-8000-000000000011', seq: 1, chatId: CHAT, chatKind: 'group', chatPublicId: 1, chatName: 'Group', chatCreatorUserId: HUMAN,
  clientMessageId: null, listenMode: 'active', notificationLevel: 'all', lastReadSeq: 0, senderUserId: HUMAN, senderType: 'human', senderDisplayName: 'Sender', senderGuguNumber: null,
  content: '@agent merged', contentType: 'text', toUserIds: [AGENT], isWhisper: false, replyToMessageId: null, replyToSenderUserId: null, replyToContent: null,
  threadRootId: null, isThreadRoot: false, createdAt: '2026-11-05T08:26:10Z',
};

it('an accepted message whose read receipt failed says nothing in the chat, is not handed over again, and is marked read when the host wakes', async () => {
  const read = new Set<string>();
  let receiptFails = true;
  const postDisclosure = vi.fn(async () => {});
  let handed = 0;
  const deps: AgentInboxReaderDeps = {
    accessToken: 'fixture',     fetchUnread: async () => read.has(message.id) ? [] : [message],
    claimedSources: (_agent, ids) => claimedSessionSources('s', ids),
    queuesInbox: () => true,
    inject: async input => {
      handed += 1;
      lifeStore.enqueue({ sessionId: 's', text: input.text, kind: 'inbox-batch', sources: input.sources!.map(source => ({ ...source, agentUserId: AGENT })) });
      return 'enqueued';
    },
    markRead: async input => {
      if (receiptFails) throw new Error('TypeError: fetch failed');
      read.add(input.messageId);
    },
    postDisclosure,
  };
  // The host's session-life source port, as main.ts wires it: an accepted row is settled through the reader.
  const life: SessionLife = new SessionLife({ logger: { info: () => {} }, sessions: () => ['s'], store: () => lifeStore, adapter: () => { throw new Error('Must not start a provider'); },
    forks: () => [], allForks: () => [], parentOf: () => null, ownedBy: async () => true,
    markRead: row => markInboxRowsRead(AGENT, row.sources, deps), letGo: async () => {}, reportFailure: async () => {},
    publish: vi.fn(), removed: vi.fn(), failed: vi.fn(), now: Date.now });
  await life.signIn(HUMAN);

  await pullAgentInbox(AGENT, deps);
  const [queued] = lifeStore.unaccepted('s');
  expect(queued!.state).toBe('queued');
  // The busy agent takes it; writing its read receipt fails.
  lifeStore.commit('s', [{ e: 'write-receipt', seq: queued!.seq, receipt: { state: 'accepted', nativeReceiptId: 'native-1' } }]);
  await life.reconcileRead('s', queued!.seq);
  expect(lifeStore.acceptedUnsettled('s')).toHaveLength(1);
  expect(read.size).toBe(0);
  expect(postDisclosure).not.toHaveBeenCalled();

  // The next pull sees the still-unread message claimed: it is not handed over again. The receipt is session-life's.
  await pullAgentInbox(AGENT, deps);
  expect(handed).toBe(1);
  // The host wakes (a resume, a reconnect, any pull trigger): what is owed is said now, not at the next round.
  receiptFails = false;
  life.wakeOwedReads();
  await until('the wake writes the read receipt', () => [...read], ids => ids.length === 1);
  expect([...read]).toEqual([message.id]);
  await until('the row is settled', () => lifeStore.acceptedUnsettled('s'), seqs => seqs.length === 0);
  expect(lifeStore.unaccepted('s')).toHaveLength(0);
  expect(postDisclosure).not.toHaveBeenCalled();
});

it('an owed read receipt is said again by the sweep with no pull and no new message; a refusal is final', async () => {
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
  try {
    const said: string[] = [];
    let answer: 'transient' | 'limited' | 'refused' | 'ok' = 'transient';
    const life: SessionLife = new SessionLife({ logger: { info: () => {} }, sessions: () => ['s'], store: () => lifeStore, adapter: () => { throw new Error('Must not start a provider'); },
      forks: () => [], allForks: () => [], parentOf: () => null, ownedBy: async () => true,
      markRead: async row => {
        said.push(row.message.id);
        if (answer === 'transient') throw Object.assign(new Error('EgressError: egress connect'), { status: 0 });
        if (answer === 'limited') throw Object.assign(new Error('rate limited'), { status: 429 });
        if (answer === 'refused') throw Object.assign(new Error('not authorized to mark read'), { status: 403 });
      },
      letGo: async () => {}, reportFailure: async () => {}, publish: vi.fn(), removed: vi.fn(), failed: vi.fn(), now: Date.now });
    await life.signIn(HUMAN);
    const accept = (id: string) => {
      const { seq } = lifeStore.enqueue({ sessionId: 's', text: id, kind: 'inbox-batch', sources: [{ row: { ...message, id }, agentUserId: AGENT }] as never });
      lifeStore.commit('s', [{ e: 'write-receipt', seq, receipt: { state: 'accepted', nativeReceiptId: `native-${id}` } }]);
      life.reconcileRead('s', seq);
      return seq;
    };
    const flush = () => vi.advanceTimersByTimeAsync(0);
    const first = accept('m-first'); await flush();
    expect(lifeStore.acceptedUnsettled('s')).toEqual([first]);
    // Still failing a minute later: said again by the sweep, and still owed.
    await vi.advanceTimersByTimeAsync(60_000); await flush();
    expect(said.filter(id => id === lifeStore.row('s', first).message.id)).toHaveLength(2);
    expect(lifeStore.acceptedUnsettled('s')).toEqual([first]);
    // A rate limit is not a refusal: still owed, said again by the next sweep.
    answer = 'limited';
    await vi.advanceTimersByTimeAsync(60_000); await flush();
    expect(lifeStore.acceptedUnsettled('s')).toEqual([first]);
    // The network is back: the next sweep settles it.
    answer = 'ok';
    await vi.advanceTimersByTimeAsync(60_000); await flush();
    expect(lifeStore.acceptedUnsettled('s')).toEqual([]);
    // A refusal is not said again: settled at once, and no sweep follows.
    answer = 'refused';
    const count = said.length;
    accept('m-refused'); await flush();
    expect(lifeStore.acceptedUnsettled('s')).toEqual([]);
    await vi.advanceTimersByTimeAsync(10 * 60_000); await flush();
    expect(said.length).toBe(count + 1);
  } finally { vi.useRealTimers(); }
});

it('a unit typed into a terminal is kept as accepted: claimed for later pulls, and its receipt owed until it lands', async () => {
  let fails = true;
  const read: string[] = [];
  const failed = vi.fn();
  const life: SessionLife = new SessionLife({ logger: { info: () => {} }, sessions: () => ['s'], store: () => lifeStore, adapter: () => { throw new Error('Must not start a provider'); },
    forks: () => [], allForks: () => [], parentOf: () => null, ownedBy: async () => true,
    markRead: async row => { if (fails) throw Object.assign(new Error('fetch failed'), { status: 0 }); read.push(...row.sources.map(source => source.row.id)); },
    letGo: async () => {}, reportFailure: async () => {}, publish: vi.fn(), removed: vi.fn(), failed, now: Date.now });
  await life.signIn(HUMAN);
  life.recordTypedInbox({ sessionId: 's', text: 'typed', sources: [{ row: message, agentUserId: AGENT }] as never });
  await until('the receipt fails', () => failed.mock.calls.length, calls => calls === 1);
  expect(lifeStore.acceptedUnsettled('s')).toHaveLength(1);
  expect(claimedSessionSources('s', [message.id]).has(message.id)).toBe(true);
  fails = false;
  life.wakeOwedReads();
  await until('the wake settles it', () => lifeStore.acceptedUnsettled('s'), seqs => seqs.length === 0);
  expect(read).toEqual([message.id]);
});

it('a receipt in flight across sign-out and sign-in of the same account stays owed to the new generation; a stuck one holds nobody up', async () => {
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
  try {
    const answers = new Map<string, Array<{ resolve: () => void; reject: (error: unknown) => void }>>();
    let inFlight = 0, most = 0, owner: boolean | null = true;
    const life: SessionLife = new SessionLife({ logger: { info: () => {} }, sessions: () => ['s'], store: () => lifeStore, adapter: () => { throw new Error('Must not start a provider'); },
      forks: () => [], allForks: () => [], parentOf: () => null, ownedBy: async () => owner === true,
      markRead: row => new Promise<void>((resolve, reject) => {
        inFlight += 1; most = Math.max(most, inFlight);
        const id = row.sources[0]!.row.id, done = () => { inFlight -= 1; };
        answers.set(id, [...answers.get(id) ?? [], { resolve: () => { done(); resolve(); }, reject: error => { done(); reject(error); } }]);
      }),
      letGo: async () => {}, reportFailure: async () => {}, publish: vi.fn(), removed: vi.fn(), failed: vi.fn(), now: Date.now });
    const flush = () => vi.advanceTimersByTimeAsync(0);
    const calls = (id: string) => answers.get(id)?.length ?? 0;
    const last = (id: string) => answers.get(id)!.at(-1)!;
    const accept = (id: string) => {
      const { seq } = lifeStore.enqueue({ sessionId: 's', text: id, kind: 'inbox-batch', sources: [{ row: { ...message, id }, agentUserId: AGENT }] as never });
      lifeStore.commit('s', [{ e: 'write-receipt', seq, receipt: { state: 'accepted', nativeReceiptId: null } }]);
      return seq;
    };
    await life.signIn(HUMAN);
    const stuck = accept('m-stuck'); void life.reconcileRead('s', stuck); await flush();
    // Sign out and back in as the same account while it is in flight; it answers 503 afterwards.
    await life.signOut(); await life.signIn(HUMAN); await flush();
    last('m-stuck').reject(Object.assign(new Error('unavailable'), { status: 503 })); await flush();
    expect(lifeStore.acceptedUnsettled('s')).toEqual([stuck]);
    const rest = ['m-1', 'm-2', 'm-3'].map(accept);
    // The wake of the new generation says it again, though no timer of its own was armed before.
    life.wakeOwedReads(); await flush();
    expect(calls('m-stuck')).toBe(2);
    // It hangs: after a bounded wait the rest are said one at a time and settle; a settled row is not asked again.
    expect(calls('m-1')).toBe(0);
    await vi.advanceTimersByTimeAsync(10_000);
    for (const id of ['m-1', 'm-2', 'm-3']) { expect(calls(id)).toBe(1); last(id).resolve(); await flush(); }
    expect(most).toBe(2);
    expect(lifeStore.acceptedUnsettled('s')).toEqual([stuck]);
    for (const seq of rest) await life.reconcileRead('s', seq);
    expect(['m-1', 'm-2', 'm-3'].map(calls)).toEqual([1, 1, 1]);
    // The stuck one is left owed, so the sweep comes back for it; an owner not known yet keeps the sweep armed too.
    last('m-stuck').reject(Object.assign(new Error('unavailable'), { status: 503 })); await flush();
    owner = null;
    await vi.advanceTimersByTimeAsync(60_000); await flush();
    expect(calls('m-stuck')).toBe(2);
    owner = true;
    await vi.advanceTimersByTimeAsync(60_000); await flush();
    expect(calls('m-stuck')).toBe(3);
    last('m-stuck').resolve(); await flush();
    expect(lifeStore.acceptedUnsettled('s')).toEqual([]);
  } finally { vi.useRealTimers(); }
});

it('a wake or a sweep turned away by a running drain is not lost: what is still owed when it ends is swept again', async () => {
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
  try {
    const answers = new Map<string, Array<{ resolve: () => void; reject: (error: unknown) => void }>>();
    const life: SessionLife = new SessionLife({ logger: { info: () => {} }, sessions: () => ['s'], store: () => lifeStore, adapter: () => { throw new Error('Must not start a provider'); },
      forks: () => [], allForks: () => [], parentOf: () => null, ownedBy: async () => true,
      markRead: row => new Promise<void>((resolve, reject) => { const id = row.sources[0]!.row.id; answers.set(id, [...answers.get(id) ?? [], { resolve, reject }]); }),
      letGo: async () => {}, reportFailure: async () => {}, publish: vi.fn(), removed: vi.fn(), failed: vi.fn(), now: Date.now });
    const flush = () => vi.advanceTimersByTimeAsync(0);
    const calls = (id: string) => answers.get(id)?.length ?? 0;
    const last = (id: string) => answers.get(id)!.at(-1)!;
    const accept = (id: string) => {
      const { seq } = lifeStore.enqueue({ sessionId: 's', text: id, kind: 'inbox-batch', sources: [{ row: { ...message, id }, agentUserId: AGENT }] as never });
      lifeStore.commit('s', [{ e: 'write-receipt', seq, receipt: { state: 'accepted', nativeReceiptId: null } }]);
      return seq;
    };
    await life.signIn(HUMAN);
    const first = accept('m-a'); accept('m-b');
    life.wakeOwedReads(); await flush();
    // The first fails (its sweep is armed), the drain goes on to the second, which hangs; a kick comes meanwhile.
    last('m-a').reject(Object.assign(new Error('unavailable'), { status: 503 })); await flush();
    expect(calls('m-b')).toBe(1);
    life.wakeOwedReads(); await flush();
    last('m-b').resolve(); await flush();
    expect(lifeStore.acceptedUnsettled('s')).toEqual([first]);
    await vi.advanceTimersByTimeAsync(60_000); await flush();
    expect(calls('m-a')).toBe(2);
    last('m-a').resolve(); await flush();
    expect(lifeStore.acceptedUnsettled('s')).toEqual([]);
  } finally { vi.useRealTimers(); }
});
