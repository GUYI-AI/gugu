// 「重来」 a session-life session: its recorded first utterance is replayed as a NEW pending row (the first run's row was
// accepted, so its id would be a no-op), on a fresh run of the cleared provider session.
import { openFixture } from '@tooling/utils/db';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { AppDb } from '@main/db/client';
import type { EnqueuePending } from './session-pending';

const mocks = vi.hoisted(() => ({
  db: undefined as AppDb | undefined,
  sqlite: undefined as unknown,
  calls: [] as string[],
  enqueued: [] as EnqueuePending[],
  history: 'no-record' as unknown[] | 'no-record',
  kept: [] as { sessionId: string; turns: unknown[]; providerSessionId: unknown }[],
}));
vi.mock('@main/db/client', () => ({
  get db() {
    if (!mocks.db) throw new Error('Test database not initialized');
    return mocks.db;
  },
  get sqlite() { return mocks.sqlite; },
}));
// The session index is what these read; the tests write it themselves.
vi.mock('../session-timeline/service', async () => {
  const { indexedTurnCount } = await import('../session-index/session-index');
  return { sessionHasRecordedTurn: async (id: string) => indexedTurnCount(id) > 0 };
});
vi.mock('../session-timeline/record-timeline', () => ({ dropFoldedArchive: vi.fn(async (id: string) => { mocks.calls.push(`drop-archive:${id}`); }) }));
vi.mock('../session-timeline/timeline-entries', () => ({
  acquireForReader: async () => ({ ok: true, value: { standIn: mocks.history === 'no-record', timeline: {
    catchUp: async () => {}, pages: async function* () { if (Array.isArray(mocks.history)) yield mocks.history; },
  } } }),
  release: vi.fn(),
  // Settles a moment later, as the fold's last write does.
  closeEntry: vi.fn(async (id: string) => { await new Promise((resolve) => setTimeout(resolve, 0)); mocks.calls.push(`timeline-closed:${id}`); }),
}));
vi.mock('./session-journal', () => ({ keepHistoryAcrossRestart: vi.fn(async (sessionId: string, _providerId: string, pages: AsyncIterable<unknown[]>) => {
  const row = (mocks.sqlite as import('better-sqlite3').Database).prepare('SELECT provider_session_id AS p FROM sessions WHERE id = ?').get(sessionId) as { p: unknown };
  for await (const turns of pages) mocks.kept.push({ sessionId, turns, providerSessionId: row.p });
}) }));
vi.mock('@main/lib/events', () => ({ events: { emit: vi.fn() } }));
vi.mock('@main/lib/logger', () => ({ log: { info: vi.fn(), warn: vi.fn(), error: vi.fn() } }));
const restartStatus = vi.hoisted(() => vi.fn(async () => {}));
vi.mock('@main/core/agent-status/agent-status-writer', () => ({ agentStatusWriter: { restart: restartStatus } }));
vi.mock('@main/core/acp/runtime-process/host', () => ({ forgetLostAcpSession: vi.fn(async (sessionId: string) => { mocks.calls.push(`forget:${sessionId}`); }) }));
vi.mock('./hydrateSession', () => ({ hydrateSession: vi.fn(async () => { mocks.calls.push('hydrate'); }) }));
vi.mock('./session-life', async () => {
  const { enqueuePending } = await vi.importActual<typeof import('./session-pending')>('./session-pending');
  return { sessionLife: () => ({
  interrupt: async (sessionId: string, event: { reason: string }) => { mocks.calls.push(`${event.reason}:${sessionId}`); },
  // The real durable queue: the rows this writes are what a start would deliver.
  enqueue: (input: EnqueuePending) => { mocks.calls.push('enqueue'); mocks.enqueued.push(input); return enqueuePending(input); },
  start: (sessionId: string, origin: string) => { mocks.calls.push(`start-${origin}:${sessionId}`); },
  }) };
});

import { restartSession } from './restart-session';

describe('restartSession on a session-life session', () => {
  let fixture: Awaited<ReturnType<typeof openFixture>>;
  beforeEach(async () => {
    mocks.calls = []; mocks.enqueued = []; mocks.history = 'no-record'; mocks.kept = [];
    fixture = await openFixture('empty');
    mocks.db = fixture.db;
    mocks.sqlite = fixture.sqlite;
    const config = JSON.stringify({ version: '1', type: 'acp', agentDisplayName: 'T', firstUtterance: '把测试跑一遍', initialQueue: [{ text: '把测试跑一遍', origin: 'manual' }] });
    fixture.sqlite.exec(`
      INSERT INTO workspaces (id, type, kind, location, path, key) VALUES ('root', 'local', 'project-root', 'local', '/repo', 'root');
      INSERT INTO projects (id, name, path, repository_workspace_id) VALUES ('p', 'P', '/repo', 'root');
    `);
    fixture.sqlite.prepare("INSERT INTO sessions (id, project_id, workspace_id, title, runtime, provider_session_id, config) VALUES ('s', 'p', 'root', 'T', 'acp', 'native-gone', ?)").run(config);
  });
  afterEach(() => { fixture.close(); mocks.db = undefined; });

  it('replays the first utterance once as a new row, after resting the run; no initialQueue is borrowed', async () => {
    await restartSession('p', 's');
    expect(mocks.calls).toEqual(['reconfigure:s', 'forget:s', 'enqueue']);
    expect(mocks.enqueued).toHaveLength(1);
    expect(mocks.enqueued[0]).toMatchObject({ sessionId: 's', text: '把测试跑一遍' });
    expect(mocks.enqueued[0]!.messageId).toMatch(/^s:restart:/);
    const row = fixture.sqlite.prepare('SELECT provider_session_id AS p FROM sessions WHERE id = ?').get('s') as { p: string | null };
    expect(row.p).toBeNull();
  });

  it('a session created before session-life (no earlier pending row): restart then provision leaves exactly one row', async () => {
    await restartSession('p', 's');
    // What provision does for a never-run ACP session (session-service admitFirstMessages), against the real store.
    const [{ mapSessionRowToLifecycle }, { sessions }, { eq }, { enqueueCreationTurns }] = await Promise.all([
      import('./utils'), import('@main/db/schema'), import('drizzle-orm'), import('./session-life-creation'),
    ]);
    const session = mapSessionRowToLifecycle(fixture.db.select().from(sessions).where(eq(sessions.id, 's')).get()!);
    if (session.initialQueue?.length) enqueueCreationTurns(session);
    const rows = fixture.sqlite.prepare("SELECT m.content AS text FROM session_pending p JOIN messages m ON m.id = p.message_id WHERE p.session_id = 's'").all();
    expect(rows).toEqual([{ text: '把测试跑一遍' }]);
  });

  it('a 重来 before the engine took the last replay is that same restart: one row, and a later press rests nothing', async () => {
    await Promise.all([restartSession('p', 's'), restartSession('p', 's')]);
    await restartSession('p', 's');
    const rows = fixture.sqlite.prepare("SELECT message_id AS id FROM session_pending WHERE session_id = 's'").all();
    expect(rows).toEqual([{ id: 's:restart:0' }]);
    expect(mocks.calls.filter(call => call.startsWith('reconfigure'))).toHaveLength(2);
  });

  it.each(['accepted', 'failed', 'unknown'])('once the replay settled as %s, the next 重来 is a new replay, queued once', async (state) => {
    await restartSession('p', 's');
    fixture.sqlite.prepare("UPDATE session_pending SET state = ? WHERE session_id = 's'").run(state);
    await restartSession('p', 's');
    await restartSession('p', 's');
    const rows = fixture.sqlite.prepare("SELECT message_id AS id, state FROM session_pending WHERE session_id = 's' ORDER BY seq").all();
    expect(rows).toEqual([{ id: 's:restart:0', state }, { id: 's:restart:1', state: 'queued' }]);
  });

  it('a session whose first turn ran is not replayed: nothing is queued, its first-turn payload is gone', async () => {
    fixture.sqlite.prepare("UPDATE sessions SET config = json_set(config, '$.initialPrompt', '把测试跑一遍', '$.initialMessageId', 'm1') WHERE id = 's'").run();
    fixture.sqlite.prepare('INSERT INTO session_index_turns (session_id, turn_id, initiator) VALUES (?, ?, ?)').run('s', 't0', 'user');
    await restartSession('p', 's');
    // The open timeline's fold is done writing before its archive goes: nothing writes into it after the drop.
    expect(mocks.calls).toEqual(['timeline-closed:s', 'drop-archive:s', 'reconfigure:s', 'forget:s', 'start-retry:s']);
    expect(fixture.sqlite.prepare("SELECT count(*) AS n FROM session_pending WHERE session_id = 's'").get()).toEqual({ n: 0 });
    const row = fixture.sqlite.prepare("SELECT provider_session_id AS p, config FROM sessions WHERE id = 's'").get() as { p: string | null; config: string };
    expect(row.p).toBeNull();
    expect(JSON.parse(row.config)).not.toHaveProperty('initialPrompt');
    expect(JSON.parse(row.config)).not.toHaveProperty('initialMessageId');
    expect(JSON.parse(row.config)).not.toHaveProperty('initialQueue');
    expect(restartStatus).toHaveBeenLastCalledWith({ sessionId: 's', projectId: 'p' }, false);
  });

  // The person's message met the missing engine and is still queued: the caller may be gone before this answers (its link
  // dropped), so nothing but the host is sure to start the session that message waits for.
  it('starts the new engine session for the message already waiting, and queues that message no second time', async () => {
    fixture.sqlite.prepare('INSERT INTO session_index_turns (session_id, turn_id, initiator) VALUES (?, ?, ?)').run('s', 't0', 'user');
    const { enqueuePending } = await vi.importActual<typeof import('./session-pending')>('./session-pending');
    enqueuePending({ sessionId: 's', messageId: 'waiting', text: '接着做', kind: 'ordinary' });
    await restartSession('p', 's');
    expect(mocks.calls.slice(-3)).toEqual(['reconfigure:s', 'forget:s', 'start-retry:s']);
    expect(fixture.sqlite.prepare("SELECT message_id AS id, state FROM session_pending WHERE session_id = 's'").all())
      .toEqual([{ id: 'waiting', state: 'queued' }]);
  });

  // The new engine session's record holds none of what was on screen: it goes to the journal, which the timeline reads
  // beside the new record, with the line that says the agent starts again from nothing.
  it('keeps the history on screen in the journal, before clearing the row that locates the old record', async () => {
    const turns = [{ id: 'codex:t1', seq: 0, initiator: 'user', startedAt: 1, items: [] }];
    mocks.history = turns;
    fixture.sqlite.prepare('INSERT INTO session_index_turns (session_id, turn_id, initiator) VALUES (?, ?, ?)').run('s', 't0', 'user');
    await restartSession('p', 's');
    expect(mocks.kept).toEqual([{ sessionId: 's', turns, providerSessionId: 'native-gone' }]);
    expect(mocks.calls).toEqual(['timeline-closed:s', 'drop-archive:s', 'reconfigure:s', 'forget:s', 'start-retry:s']);
  });

  it('writes nothing when there was no history to keep', async () => {
    await restartSession('p', 's');
    mocks.history = [];
    await restartSession('p', 's');
    expect(mocks.kept).toEqual([]);
    expect(mocks.calls).not.toContain('drop-archive:s');
  });
});
