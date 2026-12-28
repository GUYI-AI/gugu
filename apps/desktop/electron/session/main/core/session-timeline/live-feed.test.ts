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
}));
const hold = <T>(list: T[]) => (listener: T) => { list.push(listener); return () => { list.splice(list.indexOf(listener), 1); }; };

vi.mock('../sessions/session-inserts', () => ({
  onSessionInserts: hold(feeds.inserts), onTurnSettled: hold(feeds.settled), sessionInserts: () => [],
}));
vi.mock('../sessions/host-session-feeds', () => ({ onSessionLifeView: hold(feeds.life) }));
vi.mock('../sessions/session-life', () => ({ sessionLife: () => ({ read: () => { feeds.reads += 1; return { pending: { items: feeds.rows }, hold: null }; } }) }));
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
    syncLiveReply: vi.fn(), syncTerminals: vi.fn(), syncActiveTurn: vi.fn(), syncRuntime: vi.fn() };
  return { conversationId: 'S', timeline, refs: 1, idleTimer: null, pendingWatch: null, runtimeRequests: [], disposed: false } as unknown as TimelineEntry;
}

describe('the host feeds of an open timeline', () => {
  beforeEach(() => { feeds.inserts.length = 0; feeds.life.length = 0; feeds.settled.length = 0; feeds.state = null; feeds.persisted = false; feeds.rows = []; feeds.reads = 0; });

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
});
