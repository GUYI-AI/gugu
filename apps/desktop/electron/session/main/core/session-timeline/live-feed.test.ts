import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { SessionRow } from '@main/db/schema';
import type { TimelineEntry } from './timeline-entries';

// The host feeds an open timeline follows (inserts, life, settled turns) are let go of when the entry is disposed, not
// at the next event that happens to reach them after it: a session nobody reads again would keep its listeners for good.

const feeds = vi.hoisted(() => ({
  inserts: [] as Array<(sessionId: string) => void>,
  life: [] as Array<(view: { sessionId: string }) => void>,
  settled: [] as Array<(sessionId: string, turn: unknown) => void>,
  state: null as null | ((...state: unknown[]) => void),
  persisted: false,
  rows: [] as unknown[],
  reads: 0,
  lingering: [] as unknown[],
  insertsHeard: vi.fn(),
  opened: vi.fn(async () => {}),
  said: vi.fn(),
  told: null as null | ((change: { said: unknown[]; unsaid: unknown[] } | null) => void),
}));
const hold = <T>(list: T[]) => (listener: T) => { list.push(listener); return () => { list.splice(list.indexOf(listener), 1); }; };

vi.mock('../sessions/session-inserts', () => ({
  onSessionInserts: hold(feeds.inserts), onTurnSettled: hold(feeds.settled), sessionInserts: () => [],
  lingeringInserts: () => feeds.lingering, insertsHeard: feeds.insertsHeard,
}));
vi.mock('../sessions/host-session-feeds', () => ({ onSessionLifeView: hold(feeds.life) }));
vi.mock('../sessions/session-life', () => ({ sessionLife: () => ({ historyOpened: feeds.opened, said: feeds.said, read: () => { feeds.reads += 1; return { pending: { items: feeds.rows }, hold: null }; } }) }));
vi.mock('../sessions/session-pending', () => ({ isLifeSession: () => feeds.persisted }));
vi.mock('../sessions/session-row-readers', () => ({ summaryRuntime: () => 'acp' }));
vi.mock('./live-permissions', () => ({ watchSessionState: (_id: string, onState: (...state: unknown[]) => void) => {
  feeds.state = onState;
  return new Promise(() => {});
} }));
vi.mock('./asked-sync', () => ({ syncPending: vi.fn() }));
vi.mock('../asks/ask', () => ({ ask: vi.fn(), hostAsks: new Map() }));
vi.mock('../asks/sources', () => ({ askSourceSpec: () => null }));
vi.mock('../sessions/agent-question-store', () => ({ readAgentQuestionRecords: () => [], rememberAgentQuestion: vi.fn() }));
vi.mock('../sessions/agent-question-delivery', () => ({ deliverAgentQuestionAnswer: vi.fn(), restoredAgentQuestion: () => null }));
vi.mock('../asks/human-tool-wait', () => ({ restoreHumanToolResults: async () => {} }));
vi.mock('@main/lib/logger', () => ({ log: { warn: vi.fn(), info: vi.fn(), error: vi.fn(), debug: vi.fn() } }));

const { attachInteractive } = await import('./live-feed');

function entry(): TimelineEntry {
  const timeline = { syncQueuedPrompts: vi.fn(), syncInserts: vi.fn(), syncSettledTurn: vi.fn(), getSettlements: () => [],
    syncLiveReply: vi.fn(), syncTerminals: vi.fn(), syncActiveTurn: vi.fn(), syncRuntime: vi.fn(),
    hear: vi.fn(async (inputs: { id: string }[]) => inputs.map(({ id }) => ({ id, turn: 't', nativeReceiptId: null }))),
    onSaid: (listener: typeof feeds.told) => { feeds.told = listener; return () => { feeds.told = null; }; } };
  return { conversationId: 'S', timeline, refs: 1, idleTimer: null, pendingWatch: null, runtimeRequests: [], disposed: false } as unknown as TimelineEntry;
}

describe('the host feeds of an open timeline', () => {
  beforeEach(() => { feeds.inserts.length = 0; feeds.life.length = 0; feeds.settled.length = 0; feeds.state = null; feeds.persisted = false; feeds.rows = []; feeds.reads = 0; feeds.lingering = []; feeds.told = null; vi.clearAllMocks(); });

  it('are followed while it is open and let go of when it stops, with no event in between', () => {
    const one = entry();
    attachInteractive(one, { id: 'S', projectId: 'p', runtime: {} } as unknown as SessionRow);
    expect([feeds.inserts.length, feeds.life.length, feeds.settled.length]).toEqual([1, 1, 1]);
    feeds.settled[0]!('S', { id: 't' });
    expect(one.timeline.syncSettledTurn).toHaveBeenCalledWith({ id: 't' });

    one.stopLive!();
    expect([feeds.inserts.length, feeds.life.length, feeds.settled.length]).toEqual([0, 0, 0]);
  });

  it('read the waiting rows when a life view says they moved, not on each state the runtime sends', () => {
    feeds.persisted = true;
    const one = entry();
    attachInteractive(one, { id: 'S', projectId: 'p', runtime: {} } as unknown as SessionRow);
    for (let chunk = 0; chunk < 3; chunk += 1) feeds.state!([], [], null, [], null, null);
    expect(feeds.reads).toBe(1);
    expect(one.timeline.syncQueuedPrompts).toHaveBeenLastCalledWith([]);

    feeds.rows = [{ messageId: 'm', text: 'next', state: 'queued', waits: true }];
    feeds.life[0]!({ sessionId: 'S' });
    feeds.state!([], [], null, [], null, null);
    expect(feeds.reads).toBe(2);
    expect(one.timeline.syncQueuedPrompts).toHaveBeenLastCalledWith([{ id: 'm', text: 'next', origin: 'manual' }]);
  });

  // @@@one-echo-judgement
  it('asks once what the history holds when it opens and when it is read anew, and hands on what it is told', async () => {
    feeds.persisted = true;
    feeds.lingering = [{ id: 'taken-already', text: 'words' }];
    const one = entry();
    attachInteractive(one, { id: 'S', projectId: 'p', runtime: {} } as unknown as SessionRow);
    expect(feeds.opened.mock.calls).toEqual([['S']]);
    // What it may show is said before any message is drawn beside it.
    expect(feeds.opened.mock.invocationCallOrder[0]).toBeLessThan(vi.mocked(one.timeline.syncInserts).mock.invocationCallOrder[0]!);
    await vi.waitFor(() => expect(feeds.insertsHeard).toHaveBeenCalledWith('S', ['taken-already']));
    const said = [{ id: 'taken-already', turn: 't', native: true }, { id: 'other', turn: 't', native: true }];
    feeds.told!({ said, unsaid: [] });
    expect(feeds.said).toHaveBeenCalledWith('S', said, []);
    expect(feeds.insertsHeard).toHaveBeenCalledTimes(2);
    expect(feeds.opened).toHaveBeenCalledTimes(1);
    feeds.told!(null);
    expect(feeds.opened).toHaveBeenCalledTimes(2);
    one.stopLive!();
    expect(feeds.told).toBeNull();
  });
});
