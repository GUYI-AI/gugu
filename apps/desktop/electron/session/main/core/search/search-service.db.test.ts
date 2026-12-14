import { openFixture } from '@tooling/utils/db';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { CanonicalPath } from '@gugu/session-shared/canonical-path';

const fixtureRef = vi.hoisted(() => ({
  current: undefined as Awaited<ReturnType<typeof openFixture>> | undefined,
}));

vi.mock('@main/db/client', () => ({
  get db() {
    return fixtureRef.current!.db;
  },
  get sqlite() {
    return fixtureRef.current!.sqlite;
  },
}));

const { sessions, projects } = await import('@main/db/schema');
const { searchService } = await import('./search-service');

// 已下架的 SSH 远程项目(#6264)行原样留在库里:命令面板的搜索与「最近」都不能再把它们递出来。
describe('SearchService · retired SSH projects', () => {
  beforeEach(async () => {
    fixtureRef.current = await openFixture('empty');
    const { db } = fixtureRef.current;
    await db.insert(projects).values([
      { id: 'proj-local', name: 'alpha local', path: '/repo/local' as CanonicalPath, workspaceProvider: 'local' },
      { id: 'proj-ssh', name: 'alpha remote', path: '/srv/remote' as CanonicalPath, workspaceProvider: 'ssh' },
    ]);
    await db.insert(sessions).values([
      { id: 'session-local', projectId: 'proj-local', config: { version: '1', type: 'acp', agentDisplayName: 'alpha session local' } },
      { id: 'session-ssh', projectId: 'proj-ssh', config: { version: '1', type: 'acp', agentDisplayName: 'alpha session remote' } },
    ]);
    searchService.initialize();
  });

  afterEach(() => {
    fixtureRef.current?.close();
    fixtureRef.current = undefined;
  });

  it('keeps retired projects and their sessions out of search results', () => {
    const ids = searchService.search({ accountUserId: null }, { query: 'alpha' }).map((item) => item.id);
    expect(ids).toEqual(expect.arrayContaining(['proj-local', 'session-local']));
    expect(ids).not.toContain('proj-ssh');
    expect(ids).not.toContain('session-ssh');
  });

  it('keeps sessions of retired projects out of recents', () => {
    const ids = searchService.search({ accountUserId: null }, { query: '' }).map((item) => item.id);
    expect(ids).toContain('session-local');
    expect(ids).not.toContain('session-ssh');
  });

  it('returns the interaction timestamp used to order local and remote recents', () => {
    fixtureRef.current!.sqlite.prepare('UPDATE sessions SET last_interacted_at = ? WHERE id = ?')
      .run('2026-11-02T06:00:00.000Z', 'session-local');
    expect(searchService.search({ accountUserId: null }, { query: '' }).find(item => item.id === 'session-local'))
      .toMatchObject({ lastInteractedAt: '2026-11-02T06:00:00.000Z' });
  });

  it('does not backfill archived projects and restores the project search entry with its task', async () => {
    const { db, sqlite } = fixtureRef.current!;
    sqlite.exec("UPDATE projects SET archived_at='2026-10-30' WHERE id='proj-local'; UPDATE sessions SET archived_at='2026-10-30' WHERE id='session-local'; DELETE FROM search_index;");
    searchService.initialize();
    expect(searchService.search({ accountUserId: null }, { query: 'alpha' }).map(item => item.id)).not.toContain('proj-local');
    const { eq } = await import('drizzle-orm');
    const { sessionEvents } = await import('../sessions/session-events');
    const { mapSessionRowToSession } = await import('../sessions/utils');
    sqlite.exec("UPDATE projects SET archived_at=NULL WHERE id='proj-local'; UPDATE sessions SET archived_at=NULL WHERE id='session-local';");
    const row = db.select().from(sessions).where(eq(sessions.id, 'session-local')).get()!;
    sessionEvents._emit('session:created', mapSessionRowToSession(row));
    expect(searchService.search({ accountUserId: null }, { query: 'alpha' }).map(item => item.id)).toContain('proj-local');
  });
});

// A name is found by its folded key, the one @ matching uses: an IME types the full-width 「？」 of 「你好?」.
describe('SearchService · folded names', () => {
  beforeEach(async () => {
    fixtureRef.current = await openFixture('empty');
    await fixtureRef.current.db.insert(projects).values([
      { id: 'proj-hello', name: '你好?', path: '/repo/你好?' as CanonicalPath, workspaceProvider: 'local' },
      { id: 'proj-gpt', name: 'gpt-5.4 Notes', path: '/repo/fix/search-row' as CanonicalPath, workspaceProvider: 'local' },
    ]);
    searchService.initialize();
  });

  afterEach(() => {
    fixtureRef.current?.close();
    fixtureRef.current = undefined;
  });

  it.each(['你好？', '你好?', '你好'])('finds 你好? by %s', (query) => {
    expect(searchService.search({ accountUserId: null }, { query }).map((item) => item.id)).toEqual(['proj-hello']);
  });

  it.each(['GPT-5.4', 'gpt54 notes', 'search-row'])('finds a name or path with punctuation by %s', (query) => {
    expect(searchService.search({ accountUserId: null }, { query }).map((item) => item.id)).toEqual(['proj-gpt']);
  });

  it('shows the name as written', () => {
    expect(searchService.search({ accountUserId: null }, { query: '你好？' })[0]).toMatchObject({ title: '你好?' });
  });
});
