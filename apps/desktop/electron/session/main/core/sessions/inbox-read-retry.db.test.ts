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
  life.reconcileRead('s', queued!.seq);
  await until('the failed read receipt leaves the row accepted and unsettled', () => lifeStore.acceptedUnsettled('s'), seqs => seqs.length === 1);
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
  const life: SessionLife = new SessionLife({ logger: { info: () => {} }, sessions: () => ['s'], store: () => lifeStore, adapter: () => { throw new Error('Must not start a provider'); },
    forks: () => [], allForks: () => [], parentOf: () => null, ownedBy: async () => true,
    markRead: async row => { if (fails) throw Object.assign(new Error('fetch failed'), { status: 0 }); read.push(...row.sources.map(source => source.row.id)); },
    letGo: async () => {}, reportFailure: async () => {}, publish: vi.fn(), removed: vi.fn(), failed: vi.fn(), now: Date.now });
  await life.signIn(HUMAN);
  life.recordTypedInbox({ sessionId: 's', text: 'typed', sources: [{ row: message, agentUserId: AGENT }] as never });
  await until('the failed receipt is owed', () => lifeStore.acceptedUnsettled('s'), seqs => seqs.length === 1);
  expect(claimedSessionSources('s', [message.id]).has(message.id)).toBe(true);
  fails = false;
  life.wakeOwedReads();
  await until('the wake settles it', () => lifeStore.acceptedUnsettled('s'), seqs => seqs.length === 0);
  expect(read).toEqual([message.id]);
});
