import { noopLogger } from '@gugu/session-shared/logger';
import type { Gen, StageName, StageOut } from '@gugu/core/local/session-life/types';
import type { LegAdapter } from './session-life-adapter';
import { SessionLife } from './session-life';
import { lifeStore } from './session-pending';
import { AcpRuntime, createAcpProcedures } from '@gugu/session-runtime/acp-agents';
import { makeAcpHarness, makeStartInput } from '../../../../../../../packages/session-runtime/src/acp-agents/acp-test-support';
import { buildAppEnvelope, renderDeliveryEnvelope } from '@gugu/core/local/agent/deliveryEnvelope';
import { nativePromptText } from '@gugu/session-core/acp/native-prompt';
import { prepareTierTurns } from '../../../../../../../packages/session-chat-ui/src/state/flatten-tier-parts';
import { absorbFrame, newDigest } from '@gugu/core/local/agent/transcriptInventory';
import { HostPrompts } from '../../../../../../../packages/session-core/src/session-record/host-prompts';
import { tellAgentItWasRenamed } from '../../../../sessionpage/agent-rename-notice';
import { injectEmdashPromptDetached } from '../acp/inject-prompt';
import { keepNativePromptReceipts, nativePromptReceipt } from './native-prompt-receipts';
import { openFixture } from '@tooling/utils/db';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { AppDb } from '@main/db/client';

/**
 * 附带(owner 10-09「直接用"进入运行中"这个事件不就得了」):一行待附带、目标进入运行中那一刻按普通发送投出。
 * 可见域:session-deferred-messages 这一层 —— 真 SQLite 的 messages 行,假的状态写入者(只发 'agent:status')与假的路由。
 * 判的是:存、同键替换、只在「非 working → working」的边沿冲一次、投不进去退回、开机收残与开机冲。
 */
const mocks = vi.hoisted(() => ({ db: undefined as AppDb | undefined, runtimeClient: undefined as unknown }));
vi.mock('@main/db/client', () => ({
  get db() {
    if (!mocks.db) throw new Error('Test database not initialized');
    return mocks.db;
  },
}));
vi.mock('@main/lib/logger', () => ({ log: { warn: vi.fn(), info: vi.fn() } }));

vi.mock('../acp/runtime-process/host', () => ({ getAcpRuntimeClient: async () => mocks.runtimeClient }));

import {
  claimInterruptedDeferredMessages,
  deferToSession,
  flushDeferredMessages,
  installDeferredMessageDelivery,
  deferredMessagesSettled,
  storeDeferredMessage,
  withDeferredMessagesBeforeAdmission,
} from './session-deferred-messages';
import { setSessionMessageRouter } from './session-message-router';
import { setSessionAdmissionPreparation } from './session-admission-preparation';

type Status = { sessionId: string; reading: { status: string } | null };

function fakeWriter() {
  const listeners = new Set<(change: Status) => void>();
  return {
    on: (_event: 'agent:status', cb: (change: Status) => void) => {
      listeners.add(cb);
      return () => listeners.delete(cb);
    },
    emit: (sessionId: string, status: string) => listeners.forEach((cb) => cb({ sessionId, reading: { status } })),
  };
}


describe('deferred messages: kept on the session, sent when it starts working', () => {
  let fixture: Awaited<ReturnType<typeof openFixture>>;
  const routed: Array<{ sessionId: string; id: string; text: string }> = [];
  let answer: 'accepted' | 'not-ready' | 'throw' = 'accepted';
  // session-life's enqueue as the host hands it in: what an ACP session's rows are given to.
  const lifeQueued: Array<{ sessionId: string; messageId: string; text: string }> = [];
  let lifeAnswer: 'queued' | 'unknown' | 'throw' = 'queued';
  const life = { enqueue: (input: { sessionId: string; messageId: string; text: string }) => {
    if (lifeAnswer === 'throw') throw new Error('Session lifecycle owner is not installed');
    lifeQueued.push(input);
    return lifeAnswer;
  } };

  beforeEach(async () => {
    fixture = await openFixture('empty');
    mocks.db = fixture.db;
    fixture.sqlite.exec(`
      INSERT INTO projects (id, name, path) VALUES ('project-1', 'Project', '/repo');
      INSERT INTO sessions (id, project_id, provider, runtime, agent_status)
        VALUES ('s1', 'project-1', 'claude', 'pty', 'idle'), ('a1', 'project-1', 'claude', 'acp', 'idle');
    `);
    routed.length = 0;
    answer = 'accepted';
    lifeQueued.length = 0;
    lifeAnswer = 'queued';
    setSessionMessageRouter(async (sessionId, message) => {
      routed.push({ sessionId, id: message.id, text: message.text });
      if (answer === 'throw') throw Object.assign(new Error('adapter refused before admission'), { deliveryRejectedBeforeAdmission: true });
      if (answer === 'not-ready') return { status: 'not-ready', reason: 'target session not live' };
      return { status: 'accepted', messageId: message.id, nativeReceiptId: `turn-${message.id}` };
    });
  });

  afterEach(() => {
    setSessionMessageRouter(null);
    setSessionAdmissionPreparation(null);
    fixture.close();
    mocks.db = undefined;
  });

  const states = () => fixture.sqlite
    .prepare("SELECT id, json_extract(metadata, '$.state') AS state FROM messages ORDER BY rowid")
    .all() as Array<{ id: string; state: string }>;

  it('attaches both committed App messages before the next model request and acknowledges only its admission', async () => {
    const writer = fakeWriter(); const stop = installDeferredMessageDelivery(writer, life);
    storeDeferredMessage({ sessionId: 's1', id: 'A', text: '<app>A→B</app>' });
    storeDeferredMessage({ sessionId: 's1', id: 'B', text: '<app>B→A</app>' });
    const admitted = await withDeferredMessagesBeforeAdmission('s1', '<user>What changed?</user>', async text => {
      expect(text).toBe('<app>A→B</app>\n\n<app>B→A</app>\n\n<user>What changed?</user>');
      expect(states()).toEqual([{ id: 'A', state: 'dispatching' }, { id: 'B', state: 'dispatching' }]);
      writer.emit('s1', 'working');
      await deferredMessagesSettled('s1');
      expect(routed).toEqual([]);
      return { requestId: 'native-user-turn', declined: false };
    });
    expect(admitted.requestId).toBe('native-user-turn');
    expect(states()).toEqual([{ id: 'A', state: 'accepted' }, { id: 'B', state: 'accepted' }]);
    expect(fixture.sqlite.prepare("SELECT DISTINCT json_extract(metadata, '$.nativeReceiptId') AS receipt FROM messages").all())
      .toEqual([{ receipt: 'native-user-turn' }]);
    stop();
  });

  it('sends the real rename and App context once, without storing either in the next human prompt', async () => {
    const harness = makeAcpHarness();
    const runtime = new AcpRuntime(harness.deps);
    await runtime.startSession(makeStartInput({ sessionId: 'a1' }));
    mocks.runtimeClient = createAcpProcedures(runtime);
    const deliveries: string[] = [];
    tellAgentItWasRenamed(({ text }) => { deliveries.push(text); },
      { sessionId: 'a1', agentUserId: 'synthetic-agent', displayName: '另一个名字' }, new Date('2026-12-11T16:42:00Z'));
    const app = buildAppEnvelope({ source: 'example-app', eventId: '11111111-2222-4333-8444-555555555555', ref: null,
      from: null, fromId: null, at: '2026-12-12 00:42 UTC+8', context: '', arrival: '', content: 'An App follow-up' });
    storeDeferredMessage({ sessionId: 'a1', id: 'rename', text: deliveries[0]! });
    storeDeferredMessage({ sessionId: 'a1', id: 'app', text: app });
    const human = '我刚才说到哪里了？';
    const context = 'Already attached host context';
    try {
      const admitted = await injectEmdashPromptDetached('a1', human, { origin: 'manual', hiddenContext: context, noQueue: true });
      expect(admitted.outcome).toBe('started');
      expect(await admitted.completion).toMatchObject({ success: true });
      const sent = harness.agent.prompt.mock.calls[0]![0].prompt;
      expect(sent).toEqual([{ type: 'text', text: human }, { type: 'text', text: [deliveries[0], app, context].join('\n\n') }]);
      const history = runtime.getHistory('a1');
      if (!history.success) throw new Error('Missing transcript');
      const turn = history.data.turns[0]!;
      const item = turn.items.find(item => item.kind === 'message' && item.role === 'user');
      expect(item).toMatchObject({ text: human });
      if (!item || item.kind !== 'message') throw new Error('Missing user input');
      keepNativePromptReceipts('a1', turn);
      const recorded = { ...item, text: nativePromptText(sent).text, content: undefined, _meta: undefined };
      const replay = new HostPrompts(digest => nativePromptReceipt('a1', digest))
        .restore([{ ...turn, items: [recorded] }]);
      expect(replay[0]?.items[0]).toMatchObject({ text: human });
      for (const agentConversation of [true, false]) {
        const shown = prepareTierTurns(replay, { agentConversation, settled: true }).turns;
        expect(shown[0]?.items).toEqual([expect.objectContaining({ role: 'user', id: item.id, text: human })]);
      }
      const digest = newDigest();
      const replayed = replay[0]?.items[0];
      if (replayed?.kind !== 'message') throw new Error('Missing replayed human input');
      absorbFrame(digest, { turn: { role: 'user', content: replayed.text, createdAt: null } });
      expect(digest.title).toBe(human);
      expect(states()).toEqual([{ id: 'rename', state: 'accepted' }, { id: 'app', state: 'accepted' }]);
      const next = await injectEmdashPromptDetached('a1', 'Next human input', { origin: 'manual', noQueue: true });
      await next.completion;
      expect(harness.agent.prompt.mock.calls[1]![0].prompt).toEqual([{ type: 'text', text: 'Next human input' }]);
    } finally { await runtime.dispose(); }
  });

  it.each(['typed', 'envelope'] as const)('keeps the existing bytes for %s with pending context', async kind => {
    const envelope = (id: string) => renderDeliveryEnvelope({ route: 'session-direct', from: 'Task',
      fromId: 'session:other', messageId: id, at: '2026-12-11 16:42 UTC', content: id });
    const deferred = envelope('msg:deferred');
    const text = kind === 'typed' ? 'typed words' : envelope('msg:delivery');
    storeDeferredMessage({ sessionId: 'a1', id: 'deferred', text: deferred });
    const promptDetached = vi.fn(async () => ({ requestId: 'accepted', queued: false }));
    mocks.runtimeClient = { promptDetached, waitPromptDetached: async () => ({}) };
    const result = await injectEmdashPromptDetached('a1', text, kind === 'typed' ? { origin: 'typed' } : undefined);
    await result.completion;
    expect(promptDetached).toHaveBeenCalledExactlyOnceWith({ sessionId: 'a1', prompt: {
      text: [deferred, text].join('\n\n'), origin: kind === 'typed' ? 'typed' : 'communication',
    } });
  });

  it.each(['edit', 'withdraw', 'stop and resend', 'restart'])('preserves deferred delivery while the host queues and people %s', async action => {
    const promptDetached = vi.fn(async () => ({ requestId: 'accepted-1', queued: false }));
    mocks.runtimeClient = { promptDetached, waitPromptDetached: async () => ({}) };
    const notice = 'Deferred fact';
    const busy = 'busy tool';
    const pending = 'original words';
    const makeHost = () => {
      let status: (busy: boolean) => void = () => {};
      const owner = new SessionLife({ logger: noopLogger, sessions: () => ['a1'], store: () => lifeStore,
        adapter: () => ({
          leg: 'acp', timing: 'idle-only',
          run: async <K extends StageName>(at: K, _have: unknown, ctx: { gen: Gen }) =>
            (at === 'identity' ? { kind: 'bound', agentUserId: 'synthetic-agent' } : { at, gen: ctx.gen, timing: 'idle-only' }) as StageOut[K],
          dispatch: async (_have, row) => {
            if (row.message.text === busy) return { result: 'accepted', nativeReceiptId: 'busy-turn' };
            const admission = await injectEmdashPromptDetached('a1', row.message.text, {
              origin: 'manual', clientMessageId: row.message.id, noQueue: true,
            });
            if (!admission.turnId) throw new Error('Test expected native acceptance');
            return { result: 'accepted', nativeReceiptId: admission.turnId };
          },
          teardown: async () => {}, onExit: () => () => {}, onAgent: (_have, cb) => { status = cb; return () => {}; },
        } satisfies LegAdapter),
        forks: () => [], allForks: () => [], parentOf: () => null, ownedBy: async () => true, markRead: async () => {},
        letGo: async () => {}, reportFailure: async () => {}, publish: () => {}, removed: () => {}, failed: vi.fn(), now: Date.now });
      const send = async (text: string) => {
        owner.enqueue({ sessionId: 'a1', messageId: text, text, kind: 'session-direct', delivery: { queue: true, origin: 'manual' } });
        await owner.quiescent('a1');
      };
      const idle = async () => { status(false); await owner.quiescent('a1'); };
      return { owner, send, idle };
    };
    let live = makeHost();
    await live.owner.signIn('synthetic-owner');
    try {
      await live.send(busy);
      storeDeferredMessage({ sessionId: 'a1', id: 'notice', text: notice });
      await live.send(pending);
      expect(promptDetached).not.toHaveBeenCalled();
      expect(live.owner.read('a1').pending.items).toMatchObject([{ text: pending, state: 'queued' }]);
      expect(states().find(row => row.id === 'notice')?.state).toBe('deferred');
      let expected = pending;
      if (action === 'edit') {
        expected = 'revised words';
        expect(live.owner.reviseQueued('a1', { kind: 'text', messageId: pending, text: expected })).toBe(true);
        await live.idle();
      } else if (action === 'withdraw') {
        await live.owner.discardRow('a1', pending);
        await live.idle();
        expect(promptDetached).not.toHaveBeenCalled();
        expected = 'new message after withdrawal';
        await live.send(expected);
      } else if (action === 'stop and resend') {
        live.owner.stopTurn('a1');
        await live.idle();
        expect(promptDetached).not.toHaveBeenCalled();
        expect(live.owner.reviseQueued('a1', { kind: 'insert', messageId: pending })).toBe(true);
        await live.owner.quiescent('a1');
      } else {
        await live.owner.signOut();
        live = makeHost();
        await live.owner.signIn('synthetic-owner');
        await live.owner.quiescent('a1');
      }
      expect(promptDetached).toHaveBeenCalledExactlyOnceWith({ sessionId: 'a1', noQueue: true,
        prompt: { text: expected, origin: 'manual', clientMessageId: action === 'withdraw' ? expected : pending, hiddenContext: notice } });
      expect(states().find(row => row.id === 'notice')?.state).toBe('accepted');
    } finally { await live.owner.signOut(); }
  });

  it('keeps a declined or explicitly unadmitted request for the next attempt', async () => {
    storeDeferredMessage({ sessionId: 's1', id: 'A', text: 'APP-A' });
    await withDeferredMessagesBeforeAdmission('s1', 'USER', async () => ({ declined: true, requestId: 'declined' }));
    expect(states()).toEqual([{ id: 'A', state: 'deferred' }]);
    await expect(withDeferredMessagesBeforeAdmission('s1', 'USER', async () => {
      throw Object.assign(new Error('No bytes admitted'), { deliveryRejectedBeforeAdmission: true });
    })).rejects.toThrow('No bytes admitted');
    expect(states()).toEqual([{ id: 'A', state: 'deferred' }]);
    await withDeferredMessagesBeforeAdmission('s1', 'RETRY', async text => {
      expect(text).toBe('APP-A\n\nRETRY'); return { declined: false, requestId: 'retry' };
    });
    expect(states()).toEqual([{ id: 'A', state: 'accepted' }]);
  });

  it('does not replay App context after an admission with unknown outcome', async () => {
    storeDeferredMessage({ sessionId: 's1', id: 'A', text: 'APP-A' });
    await expect(withDeferredMessagesBeforeAdmission('s1', 'USER', async () => { throw new Error('Lost RPC reply'); })).rejects.toThrow('Lost RPC reply');
    expect(states()).toEqual([{ id: 'A', state: 'outcome-unknown' }]);
    await withDeferredMessagesBeforeAdmission('s1', 'NEXT', async text => {
      expect(text).toBe('NEXT'); return { declined: false, requestId: 'next' };
    });
  });

  it('does not acknowledge context without a native admission receipt', async () => {
    storeDeferredMessage({ sessionId: 's1', id: 'A', text: 'APP-A' });
    await expect(withDeferredMessagesBeforeAdmission('s1', 'USER', async () => ({ declined: false, requestId: '' })))
      .rejects.toThrow('no receipt');
    expect(states()).toEqual([{ id: 'A', state: 'outcome-unknown' }]);
  });

  it('does not attach durable App facts to a replaceable queued prompt', async () => {
    storeDeferredMessage({ sessionId: 's1', id: 'A', text: 'APP-A' });
    await withDeferredMessagesBeforeAdmission('s1', 'REPLACEABLE', async text => {
      expect(text).toBe('REPLACEABLE'); return { declined: false, requestId: 'replaceable' };
    }, true);
    expect(states()).toEqual([{ id: 'A', state: 'deferred' }]);
  });

  it('does not automatically replay an uncertain working-edge dispatch either', async () => {
    storeDeferredMessage({ sessionId: 's1', id: 'A', text: 'APP-A' });
    const send = vi.fn(async () => { throw new Error('Lost reply after dispatch'); });
    setSessionMessageRouter(send);
    await flushDeferredMessages('s1');
    expect(states()).toEqual([{ id: 'A', state: 'outcome-unknown' }]);
    await flushDeferredMessages('s1');
    expect(send).toHaveBeenCalledOnce();
  });

  it('serializes competing requests and consumes newly committed messages only once', async () => {
    storeDeferredMessage({ sessionId: 's1', id: 'A', text: 'APP-A' });
    const gate = Promise.withResolvers<{ requestId: string; declined: boolean }>();
    const firstSend = vi.fn(() => gate.promise);
    const first = withDeferredMessagesBeforeAdmission('s1', 'FIRST', firstSend);
    await vi.waitFor(() => expect(firstSend).toHaveBeenCalledWith('APP-A\n\nFIRST'));
    storeDeferredMessage({ sessionId: 's1', id: 'B', text: 'APP-B' });
    const secondSend = vi.fn(async () => ({ requestId: 'second', declined: false }));
    const second = withDeferredMessagesBeforeAdmission('s1', 'SECOND', secondSend);
    await Promise.resolve(); expect(secondSend).not.toHaveBeenCalled();
    gate.resolve({ requestId: 'first', declined: false });
    await first; await second;
    expect(secondSend).toHaveBeenCalledOnce();
    expect(secondSend).toHaveBeenCalledWith('APP-B\n\nSECOND');
    expect(states()).toEqual([{ id: 'A', state: 'accepted' }, { id: 'B', state: 'accepted' }]);
  });

  it('keeps a deferred message without sending it, and replaces a waiting one of the same key', () => {
    storeDeferredMessage({ sessionId: 's1', id: 'a1', text: 'KEY1', key: 'session:caller:paper' });
    storeDeferredMessage({ sessionId: 's1', id: 'other', text: 'OTHER' });
    storeDeferredMessage({ sessionId: 's1', id: 'a2', text: 'KEY2', key: 'session:caller:paper' });
    expect(routed).toEqual([]);
    expect(states()).toEqual([{ id: 'other', state: 'deferred' }, { id: 'a2', state: 'deferred' }]);
  });

  it('defers to a session that is not working without sending, and delivers at once to one that is', async () => {
    deferToSession({ sessionId: 's1', id: 'idle-1', text: 'WHILE-IDLE', key: 'host:agent-rename' });
    await deferredMessagesSettled('s1');
    expect(routed).toEqual([]);
    expect(states()).toEqual([{ id: 'idle-1', state: 'deferred' }]);
    fixture.sqlite.exec(`UPDATE sessions SET agent_status = 'working' WHERE id = 's1'`);
    deferToSession({ sessionId: 's1', id: 'busy-1', text: 'WHILE-WORKING', key: 'host:agent-rename' });
    await deferredMessagesSettled('s1');
    // The newer one of the same key replaced the waiting one, and went in because the session was already working.
    expect(routed.map((entry) => entry.id)).toEqual(['busy-1']);
    expect(states()).toEqual([{ id: 'busy-1', state: 'accepted' }]);
  });

  // 变异对照:把边沿判据改成「每次读到 working 都冲」,C 会在第二次 working(没有边沿)时就被投出 ⇒ 第三条断言红。
  it('sends them the ordinary way on the edge into working, once, oldest first', async () => {
    const writer = fakeWriter();
    const stop = installDeferredMessageDelivery(writer, life);
    storeDeferredMessage({ sessionId: 's1', id: 'A', text: 'ATT-A' });
    storeDeferredMessage({ sessionId: 's1', id: 'B', text: 'ATT-B' });
    writer.emit('s1', 'idle');
    await deferredMessagesSettled('s1');
    expect(routed).toEqual([]);
    writer.emit('s1', 'working');
    await deferredMessagesSettled('s1');
    expect(routed.map((entry) => entry.id)).toEqual(['A', 'B']);
    storeDeferredMessage({ sessionId: 's1', id: 'C', text: 'ATT-C' });
    writer.emit('s1', 'working');
    await deferredMessagesSettled('s1');
    expect(routed.map((entry) => entry.id)).toEqual(['A', 'B']);
    writer.emit('s1', 'idle');
    writer.emit('s1', 'working');
    await deferredMessagesSettled('s1');
    expect(routed.map((entry) => entry.id)).toEqual(['A', 'B', 'C']);
    expect(states().map((row) => row.state)).toEqual(['accepted', 'accepted', 'accepted']);
    stop();
  });

  it('a delivery that does not go in goes back to waiting, and is sent at the next edge', async () => {
    const writer = fakeWriter();
    const stop = installDeferredMessageDelivery(writer, life);
    storeDeferredMessage({ sessionId: 's1', id: 'A', text: 'ATT-A' });
    answer = 'not-ready';
    writer.emit('s1', 'working');
    await deferredMessagesSettled('s1');
    expect(states()).toEqual([{ id: 'A', state: 'deferred' }]);
    answer = 'throw';
    writer.emit('s1', 'idle');
    writer.emit('s1', 'working');
    await deferredMessagesSettled('s1');
    expect(states()).toEqual([{ id: 'A', state: 'deferred' }]);
    answer = 'accepted';
    writer.emit('s1', 'needs_user');
    writer.emit('s1', 'working');
    await deferredMessagesSettled('s1');
    expect(states()).toEqual([{ id: 'A', state: 'accepted' }]);
    expect(routed.map((entry) => entry.id)).toEqual(['A', 'A', 'A']);
    stop();
  });

  // A5 实撞(mac1 10-09):人这一句把冷会话拉起来,进入运行中那一刻它还在重放,投递被拒;这一轮真正开起来时写入者再发布一次。
  // 变异对照:去掉 retry 那一支,第二条断言红(还停在 deferred)。
  it('one not taken on the edge is sent at the next status publication while still working, not by a timer', async () => {
    const writer = fakeWriter();
    const stop = installDeferredMessageDelivery(writer, life);
    storeDeferredMessage({ sessionId: 's1', id: 'A', text: 'ATT-A' });
    answer = 'throw';
    writer.emit('s1', 'working');
    await deferredMessagesSettled('s1');
    expect(states()).toEqual([{ id: 'A', state: 'deferred' }]);
    answer = 'accepted';
    writer.emit('s1', 'working');
    await deferredMessagesSettled('s1');
    expect(states()).toEqual([{ id: 'A', state: 'accepted' }]);
    expect(routed.map((entry) => entry.id)).toEqual(['A', 'A']);
    stop();
  });

  it('at boot: one cut short by the last process is claimed as outcome-unknown; a session already working is flushed at once', async () => {
    storeDeferredMessage({ sessionId: 's1', id: 'cut', text: 'CUT' });
    fixture.sqlite.prepare("UPDATE messages SET metadata = json_set(metadata, '$.state', 'dispatching') WHERE id = 'cut'").run();
    expect(claimInterruptedDeferredMessages()).toBe(1);
    storeDeferredMessage({ sessionId: 's1', id: 'waiting', text: 'WAIT' });
    fixture.sqlite.prepare("UPDATE sessions SET agent_status = 'working' WHERE id = 's1'").run();
    const stop = installDeferredMessageDelivery(fakeWriter(), life);
    await deferredMessagesSettled('s1');
    expect(routed.map((entry) => entry.id)).toEqual(['waiting']);
    expect(states()).toEqual([{ id: 'cut', state: 'outcome-unknown' }, { id: 'waiting', state: 'accepted' }]);
    stop();
  });

  it('two flushes of one session at once claim each row once', async () => {
    storeDeferredMessage({ sessionId: 's1', id: 'A', text: 'ATT-A' });
    await Promise.all([flushDeferredMessages('s1'), flushDeferredMessages('s1')]);
    expect(routed.map((entry) => entry.id)).toEqual(['A']);
  });

  it('goes with its session when the session is deleted', () => {
    storeDeferredMessage({ sessionId: 's1', id: 'A', text: 'ATT-A' });
    fixture.sqlite.prepare("DELETE FROM sessions WHERE id = 's1'").run();
    expect(states()).toEqual([]);
  });

  // #3916 an ACP session takes messages only through session-life; the router refuses to inject into one, and a flush
  // through it lost the row as outcome-unknown (A/B 12-02, a group-rules notice to a working Claude session).
  it('an ACP session: the edge hands each waiting row to session-life under a fresh id, never to the router', async () => {
    const writer = fakeWriter(); const stop = installDeferredMessageDelivery(writer, life);
    storeDeferredMessage({ sessionId: 'a1', id: 'R', text: 'RULES' });
    writer.emit('a1', 'working');
    await deferredMessagesSettled('a1');
    expect(routed).toEqual([]);
    expect(lifeQueued.map(({ sessionId, text }) => ({ sessionId, text }))).toEqual([{ sessionId: 'a1', text: 'RULES' }]);
    expect(lifeQueued[0]!.messageId).not.toBe('R');
    expect(states()).toEqual([{ id: 'R', state: 'accepted' }]);
    stop();
  });

  it('an ACP session already working gets a deferred row through session-life at once', async () => {
    installDeferredMessageDelivery(fakeWriter(), life)();
    fixture.sqlite.exec(`UPDATE sessions SET agent_status = 'working' WHERE id = 'a1'`);
    deferToSession({ sessionId: 'a1', id: 'busy', text: 'WHILE-WORKING', key: 'host:group-rules:c1' });
    await deferredMessagesSettled('a1');
    expect(lifeQueued.map((entry) => entry.text)).toEqual(['WHILE-WORKING']);
    expect(states()).toEqual([{ id: 'busy', state: 'accepted' }]);
  });

  it('a session-life refusal keeps the row for the next edge; an unknown outcome is never handed over again', async () => {
    const writer = fakeWriter(); const stop = installDeferredMessageDelivery(writer, life);
    storeDeferredMessage({ sessionId: 'a1', id: 'R', text: 'RULES' });
    lifeAnswer = 'throw';
    writer.emit('a1', 'working');
    await deferredMessagesSettled('a1');
    expect(states()).toEqual([{ id: 'R', state: 'deferred' }]);
    lifeAnswer = 'unknown';
    writer.emit('a1', 'idle'); writer.emit('a1', 'working');
    await deferredMessagesSettled('a1');
    expect(states()).toEqual([{ id: 'R', state: 'outcome-unknown' }]);
    writer.emit('a1', 'idle'); writer.emit('a1', 'working');
    await deferredMessagesSettled('a1');
    expect(lifeQueued).toHaveLength(1);
    stop();
  });
});
