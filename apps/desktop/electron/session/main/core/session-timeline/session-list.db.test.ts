import type { AppDb } from '@main/db/client';
import { automationRuns, automations, projects, sessions, workspaces } from '@main/db/schema';
import { sessionChangedChannel } from '@shared/core/sessions/sessionEvents';
import { openFixture } from '@tooling/utils/db';
import Database from 'better-sqlite3';
import { eq } from 'drizzle-orm';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { sessionList } from './session-list';

/** The list's kept rows against a real database: whoever writes, the row written is read again and only that one. */
const mocks = vi.hoisted(() => ({
  db: undefined as AppDb | undefined,
  sqlite: undefined as import('better-sqlite3').Database | undefined,
  taps: new Set<(channel: string, data: unknown) => void>(),
}));
vi.mock('@main/db/client', () => ({
  get db() {
    if (!mocks.db) throw new Error('Test database not initialized');
    return mocks.db;
  },
  get sqlite() { return mocks.sqlite; },
}));
vi.mock('@main/lib/events', () => ({
  events: { emit: vi.fn(), on: vi.fn() },
  tapMainEvents: (tap: (channel: string, data: unknown) => void) => {
    mocks.taps.add(tap);
    return () => mocks.taps.delete(tap);
  },
}));
vi.mock('@main/lib/logger', () => ({ log: { warn: vi.fn(), info: vi.fn(), error: vi.fn(), debug: vi.fn() } }));

describe('the session list keeps a row per session', () => {
  let fixture: Awaited<ReturnType<typeof openFixture>>;

  const rows = () => new Map(sessionList(null).sessions.map(row => [row.conversationId, row]));
  /** The ids whose row is not the object the last read handed out. */
  const reread = (before: ReturnType<typeof rows>) => [...rows()].filter(([id, row]) => before.get(id) !== row).map(([id]) => id).sort();

  beforeEach(async () => {
    fixture = await openFixture('empty');
    mocks.db = fixture.db;
    mocks.sqlite = fixture.sqlite;
    fixture.sqlite.exec(`
      INSERT INTO projects(id,name,path) VALUES('p','First','/first'), ('q','Second','/second');
      INSERT INTO sessions(id,project_id,title,provider,last_interacted_at) VALUES
        ('a','p','A','claude','2026-01-03'), ('b','p','B','claude','2026-01-02'), ('c','q','C','claude','2026-01-01');
    `);
  });
  afterEach(() => {
    mocks.db = undefined;
    fixture.close();
  });

  it('lists the sessions of every project, newest first, and hands out the same rows while nothing is written', () => {
    expect(sessionList(null).sessions.map(row => row.conversationId)).toEqual(['a', 'b', 'c']);
    expect(sessionList(null, 2).sessions.map(row => row.conversationId)).toEqual(['a', 'b']);
    expect(reread(rows())).toEqual([]);
  });

  it('reads again only the row a write is about, whichever table it is in', () => {
    let before = rows();
    fixture.db.update(sessions).set({ isPinned: 1 }).where(eq(sessions.id, 'b')).run();
    expect(reread(before)).toEqual(['b']);
    expect(rows().get('b')?.isPinned).toBe(true);

    before = rows();
    fixture.sqlite.prepare(`INSERT INTO kv(key,value,updated_at) VALUES(?,?,0)`).run('session-start-failure:c', JSON.stringify({ code: 'platform_model_unreachable' }));
    expect(reread(before)).toEqual(['c']);
    expect(rows().get('c')?.startFailure).toBe('platform_model_unreachable');

    before = rows();
    fixture.sqlite.prepare(`INSERT INTO kv(key,value,updated_at) VALUES(?,?,0)`).run('unrelated:a', '1');
    expect(reread(before)).toEqual([]);

    fixture.db.insert(workspaces).values({ id: 'w', type: 'local', kind: 'path', location: 'local', path: '/first/w' as never }).run();
    fixture.db.update(sessions).set({ workspaceId: 'w' }).where(eq(sessions.id, 'a')).run();
    expect(rows().get('a')?.cwd).toBe('/first/w');
    before = rows();
    fixture.db.update(workspaces).set({ branchName: 'topic' }).where(eq(workspaces.id, 'w')).run();
    expect(reread(before)).toEqual([]);
    fixture.db.update(workspaces).set({ path: '/first/moved' as never }).where(eq(workspaces.id, 'w')).run();
    expect(rows().get('a')?.cwd).toBe('/first/moved');

    before = rows();
    fixture.db.insert(automations).values({ id: 's', name: 'Check', createdAt: 0, updatedAt: 0, agentSessionId: 'b', triggerConfig: { expr: '0 9 * * *' }, agentConfig: { prompt: 'look', provider: 'claude', autoApprove: false }, sessionConfig: null }).run();
    before = rows();
    // Shown once it has a run to come: the run table's writes are noted for its automation's session.
    fixture.db.insert(automationRuns).values({ id: 'r', automationId: 's', status: 'scheduled', triggerKind: 'cron', scheduledAt: Date.now() + 3_600_000 }).run();
    expect(reread(before)).toEqual(['b']);
    expect(rows().get('b')?.schedule).toMatchObject({ count: 1, title: 'Check' });
    fixture.db.delete(automations).where(eq(automations.id, 's')).run();
    expect(rows().get('b')?.schedule).toBeNull();
  });

  it('adds and drops rows with their sessions and their project', () => {
    rows();
    fixture.db.update(sessions).set({ archivedAt: '2026-01-04' }).where(eq(sessions.id, 'a')).run();
    expect([...rows().keys()]).toEqual(['b', 'c']);
    fixture.db.update(projects).set({ archivedAt: '2026-01-04' }).where(eq(projects.id, 'q')).run();
    expect([...rows().keys()]).toEqual(['b']);
    fixture.db.update(projects).set({ archivedAt: null }).where(eq(projects.id, 'q')).run();
    expect([...rows().keys()]).toEqual(['b', 'c']);
    fixture.db.delete(sessions).where(eq(sessions.id, 'c')).run();
    expect([...rows().keys()]).toEqual(['b']);
  });

  it('notes nothing for a write rolled back, and reads a row again for a preview held in memory', () => {
    const before = rows();
    expect(() => fixture.db.transaction(tx => {
      tx.update(sessions).set({ isPinned: 1 }).where(eq(sessions.id, 'a')).run();
      throw new Error('not kept');
    })).toThrow('not kept');
    expect(reread(before)).toEqual([]);
    for (const tap of mocks.taps) tap(sessionChangedChannel.name, { sessionId: 'c' });
    expect(reread(before)).toEqual(['c']);
  });

  it('reads every row after another connection has committed', () => {
    const before = rows();
    const other = new Database(fixture.sqlite.name);
    try {
      other.prepare(`UPDATE sessions SET is_pinned = 1 WHERE id = 'b'`).run();
    } finally {
      other.close();
    }
    expect(reread(before)).toEqual(['a', 'b', 'c']);
    expect(rows().get('b')?.isPinned).toBe(true);
  });
});
