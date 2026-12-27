import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { SessionRow } from '@main/db/schema';
import type { TimelineEntry } from './timeline-entries';

// The host feeds an open timeline follows (inserts, life, settled turns) are let go of when the entry is disposed, not
// at the next event that happens to reach them after it: a session nobody reads again would keep its listeners for good.

const feeds = vi.hoisted(() => ({
  inserts: [] as Array<(sessionId: string) => void>,
  life: [] as Array<(view: { sessionId: string }) => void>,
  settled: [] as Array<(sessionId: string, turn: unknown) => void>,
}));
const hold = <T>(list: T[]) => (listener: T) => { list.push(listener); return () => { list.splice(list.indexOf(listener), 1); }; };

vi.mock('../sessions/session-inserts', () => ({
  onSessionInserts: hold(feeds.inserts), onTurnSettled: hold(feeds.settled), sessionInserts: () => [],
}));
vi.mock('../sessions/host-session-feeds', () => ({ onSessionLifeView: hold(feeds.life) }));
vi.mock('../sessions/session-life', () => ({ sessionLife: () => ({ read: () => ({ pending: { items: [] }, hold: null }) }) }));
vi.mock('../sessions/session-pending', () => ({ isLifeSession: () => false }));
vi.mock('../sessions/session-row-readers', () => ({ summaryRuntime: () => 'acp' }));
vi.mock('./live-permissions', () => ({ watchSessionState: () => new Promise(() => {}) }));
vi.mock('./asked-sync', () => ({ syncPending: vi.fn() }));
vi.mock('../asks/ask', () => ({ ask: vi.fn(), hostAsks: new Map() }));
vi.mock('../asks/sources', () => ({ askSourceSpec: () => null }));
vi.mock('../sessions/agent-question-store', () => ({ readAgentQuestionRecords: () => [], rememberAgentQuestion: vi.fn() }));
vi.mock('../sessions/agent-question-delivery', () => ({ deliverAgentQuestionAnswer: vi.fn(), restoredAgentQuestion: () => null }));
vi.mock('../asks/human-tool-wait', () => ({ restoreHumanToolResults: async () => {} }));
vi.mock('@main/lib/logger', () => ({ log: { warn: vi.fn(), info: vi.fn(), error: vi.fn(), debug: vi.fn() } }));

const { attachInteractive } = await import('./live-feed');

function entry(): TimelineEntry {
  const timeline = { syncQueuedPrompts: vi.fn(), syncInserts: vi.fn(), syncSettledTurn: vi.fn(), getSettlements: () => [] };
  return { conversationId: 'S', timeline, refs: 1, idleTimer: null, pendingWatch: null, runtimeRequests: [], disposed: false } as unknown as TimelineEntry;
}

describe('the host feeds of an open timeline', () => {
  beforeEach(() => { feeds.inserts.length = 0; feeds.life.length = 0; feeds.settled.length = 0; });

  it('are followed while it is open and let go of when it stops, with no event in between', () => {
    const one = entry();
    attachInteractive(one, { id: 'S', projectId: 'p', runtime: {} } as unknown as SessionRow);
    expect([feeds.inserts.length, feeds.life.length, feeds.settled.length]).toEqual([1, 1, 1]);
    feeds.settled[0]!('S', { id: 't' });
    expect(one.timeline.syncSettledTurn).toHaveBeenCalledWith({ id: 't' });

    one.stopLive!();
    expect([feeds.inserts.length, feeds.life.length, feeds.settled.length]).toEqual([0, 0, 0]);
  });
});
