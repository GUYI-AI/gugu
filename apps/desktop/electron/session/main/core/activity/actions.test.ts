import { beforeEach, describe, expect, it, vi } from 'vitest';
const mocks = vi.hoisted(() => ({ journal: { list: vi.fn(), get: vi.fn() }, recordHistoryPage: vi.fn(), readTurnPages: vi.fn() }));
vi.mock('./collector', () => ({ activityJournal: () => mocks.journal }));
// Which account sees which session is account-sessions.ts's (session-owner.db.test.ts); here every session is shown.
vi.mock('../sessions/account-sessions', () => ({
  signedInViewer: () => ({ accountUserId: null }),
  requireAccountSession: () => undefined,
  shownSessionIds: () => ({ has: () => true }),
}));
vi.mock('@main/core/session-timeline/service', () => ({ recordHistoryPage: mocks.recordHistoryPage, readTurnPages: mocks.readTurnPages }));
import { runActivityAction } from './actions';
beforeEach(() => vi.clearAllMocks());
/** The session's turns as `readTurnPages` hands them over, a page at a time. */
const readsPages = (...pages: unknown[][]) => mocks.readTurnPages.mockImplementation(async (_id: string, visit: (turns: unknown[]) => boolean | void) => {
  for (const page of pages) if (visit(page) === false) break;
});

describe('activity metadata and on-demand context have separate read paths', () => {
  it('metadata query never opens the original record', async () => {
    mocks.journal.list.mockReturnValue({ events: [], session_titles: {}, coverage: { scope: 'this_machine' } });
    await runActivityAction({ action: 'activity_list', since: '2026-10-20T00:00:00Z', until: '2026-10-21T00:00:00Z' });
    expect(mocks.journal.list).toHaveBeenCalledOnce();
    expect(mocks.recordHistoryPage).not.toHaveBeenCalled();
  });
  it('answers events without this machine’s local project id', async () => {
    mocks.journal.list.mockReturnValue({ events: [{ event_id: 'e1', project_id: 'p1' }, { event_id: 'e2' }], session_titles: {} });
    const query = { since: '2026-10-20T00:00:00Z', until: '2026-10-21T00:00:00Z' };
    expect(await runActivityAction({ action: 'activity_list', ...query })).toEqual({ events: [{ event_id: 'e1' }, { event_id: 'e2' }], session_titles: {} });
    expect(mocks.journal.list).toHaveBeenCalledWith(query);
  });
  it('on demand returns original input and latest reply, without tools or thinking', async () => {
    mocks.journal.get.mockReturnValue({ event_id: 'e1', session_id: 's1' });
    mocks.recordHistoryPage.mockResolvedValue({ ok: true, value: { hasOlder: true, turns: [{ id: 't1', seq: 1, items: [
      { id: 'i1', kind: 'message', role: 'user', text: 'Please check the task' },
      { id: 'i2', kind: 'thinking', text: 'internal thought' },
      { id: 'i3', kind: 'execute-tool-call', output: 'private process output' },
      { id: 'i4', kind: 'message', role: 'assistant', text: 'I sent a reminder' },
    ] }] } });
    const result = await runActivityAction({ action: 'activity_context', event_id: 'e1' });
    expect(mocks.recordHistoryPage).toHaveBeenCalledWith({ conversationId: 's1', limit: 4 });
    expect(result).toMatchObject({ context_available: true, source: 'provider_record', event_anchored: false, has_older: true, next_before_seq: 1,
      context: [{ inputs: [{ text: 'Please check the task' }], latest_reply: { text: 'I sent a reminder' } }] });
    expect(JSON.stringify(result)).not.toMatch(/internal thought|private process output/);
  });
  it('reports a missing original record without claiming an empty context', async () => {
    mocks.journal.get.mockReturnValue({ event_id: 'e2', session_id: 'deleted' });
    mocks.recordHistoryPage.mockResolvedValue({ ok: false, error: { code: 'session_not_found' } });
    expect(await runActivityAction({ action: 'activity_context', event_id: 'e2' })).toMatchObject({ context_available: false, reason: { code: 'session_not_found' } });
  });
  it('reads a turn event as the turn of the record that has the key the agent numbered in it', async () => {
    mocks.journal.get.mockReturnValue({ event_id: 'e3', kind: 'session.turn_recorded', session_id: 's1', object_id: 's1:turn:7', related_object_id: 'tool:call-2' });
    readsPages([{ id: 'r1', seq: 0, items: [{ kind: 'message', id: 'r1:message:m1', role: 'user', text: 'first' }] }],
      [{ id: 'r2', seq: 1, items: [{ kind: 'execute-tool-call', id: 'r2:tool', toolCallId: 'call-2' }] }]);
    expect(await runActivityAction({ action: 'activity_context', event_id: 'e3' }))
      .toMatchObject({ scope: 'event_turn', event_anchored: true, has_older: true, next_before_seq: 1, context: [{ id: 'r2' }] });
    expect(mocks.recordHistoryPage).not.toHaveBeenCalled();
  });
  it('reads a turn event whose turn the record no longer has (a revert) as the latest turns, unanchored', async () => {
    mocks.journal.get.mockReturnValue({ event_id: 'e4', kind: 'session.turn_recorded', session_id: 's1', related_object_id: 'tool:gone' });
    readsPages([{ id: 'r1', seq: 0, items: [] }]);
    mocks.recordHistoryPage.mockResolvedValue({ ok: true, value: { hasOlder: false, turns: [{ id: 'r1', seq: 0, items: [] }] } });
    expect(await runActivityAction({ action: 'activity_context', event_id: 'e4' }))
      .toMatchObject({ event_anchored: false, scope: 'latest_four_turns', context: [{ id: 'r1' }] });
  });
});
