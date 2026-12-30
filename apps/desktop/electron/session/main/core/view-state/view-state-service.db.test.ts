import { openFixture } from '@tooling/utils/db';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { AppDb } from '@main/db/client';

const mocks = vi.hoisted(() => ({ db: undefined as AppDb | undefined }));

vi.mock('@main/db/client', () => ({
  get db() {
    if (!mocks.db) throw new Error('Test database not initialized');
    return mocks.db;
  },
}));

import { flushViewState, viewStateService, viewStateSnapshot } from './view-state-service';
import { readViewStateForRestore } from './restore-state';

const lastViewed = (projectId: string, sessionId: string) => ({
  currentViewId: 'session',
  viewParams: { session: { projectId, sessionId } },
});

// Restoring the last view: only a session known to be deleted here falls back. A session that is simply not in
// this machine's table — because it runs on another machine — is restored as it was.
describe('navigation restore: "not in this table" is not "deleted"', () => {
  let fixture: Awaited<ReturnType<typeof openFixture>>;

  beforeEach(async () => {
    fixture = await openFixture('empty');
    mocks.db = fixture.db;
    fixture.sqlite.exec(`
      INSERT INTO projects (id, name, path) VALUES ('local-project', 'Project', '/repo');
      INSERT INTO sessions (id, project_id, provider, runtime, archived_at)
        VALUES ('archived', 'local-project', 'claude', 'pty', '2026-10-22T00:00:00Z');
    `);
  });

  afterEach(() => {
    flushViewState();
    fixture.close();
    mocks.db = undefined;
  });

  it('a session of another machine is restored', async () => {
    expect(await viewStateService.restoreNavigation(lastViewed('server-project', 'server-session'))).toEqual(lastViewed('server-project', 'server-session'));
  });

  it('a session deleted from a project of this machine falls back to that project', async () => {
    expect(await viewStateService.restoreNavigation(lastViewed('local-project', 'deleted-session'))).toEqual({
      currentViewId: 'project',
      viewParams: { project: { projectId: 'local-project' } },
    });
  });

  it('an archived session still falls back', async () => {
    expect(await viewStateService.restoreNavigation(lastViewed('local-project', 'archived'))).toMatchObject({ currentViewId: 'project' });
  });

  it('the restore read returns only the referenced session locations (the view state came with the first frame)', () => {
    expect(readViewStateForRestore(['archived', 'not-here'])).toEqual({ locations: [{ conversationId: 'archived', projectId: 'local-project' }] });
  });
});

// Written behind: reads see a save at once, the database gets it within a second in one go, and a quit or a signal
// (flushViewState) writes whatever is still held, so nothing typed just before is lost.
// A session or project gone here takes its workspace node in every account's document, and nothing else.
describe('a deleted session or project leaves the workspace', () => {
  let fixture: Awaited<ReturnType<typeof openFixture>>;
  beforeEach(async () => {
    fixture = await openFixture('empty');
    mocks.db = fixture.db;
  });
  afterEach(() => {
    flushViewState();
    fixture.close();
    mocks.db = undefined;
  });

  it('forgets the node under each account, stored or still pending, and keeps the rest', async () => {
    await viewStateService.save('workspace:a/sessions/s1', { tabs: {} });
    await viewStateService.save('workspace:b/sessions/s1', { view: {} });
    await viewStateService.save('workspace:a/sessions/s10', { tabs: {} });
    await viewStateService.save('workspace:a/chats/s1', { tabs: {} });
    flushViewState();
    await viewStateService.save('workspace:c/sessions/s1', { view: {} });
    await viewStateService.forgetWorkspaceNode('sessions', 's1');
    expect(Object.keys(viewStateSnapshot()).sort()).toEqual(['workspace:a/chats/s1', 'workspace:a/sessions/s10']);
  });
});

describe('view state is written behind and flushed on the way out', () => {
  let fixture: Awaited<ReturnType<typeof openFixture>>;
  const rows = () => fixture.sqlite.prepare("SELECT key, value FROM kv WHERE key LIKE 'view-state:%' ORDER BY updated_at").all();

  beforeEach(async () => {
    vi.useFakeTimers();
    fixture = await openFixture('empty');
    mocks.db = fixture.db;
  });

  afterEach(() => {
    flushViewState();
    vi.useRealTimers();
    fixture.close();
    mocks.db = undefined;
  });

  it('removes a cleared or submitted task draft on disk without waiting for the typing batch', async () => {
    const key = 'view:owner/task:local/session/draft';
    await viewStateService.save(key, { text: 'older' });
    flushViewState();
    await viewStateService.save(key, { text: 'latest' });
    expect(rows()).toEqual([{ key: 'view-state:' + key, value: '{"text":"older"}' }]);
    await viewStateService.del(key);
    expect(rows()).toEqual([]);
    vi.advanceTimersByTime(1000);
    expect(rows()).toEqual([]);
  });

  it('a burst of saves is one row write; reads and the snapshot see each save at once', async () => {
    for (const query of ['S', 'Si', 'Sim']) await viewStateService.save('view:a/g/members', { query });
    expect(rows(), 'nothing on disk yet').toEqual([]);
    expect(await viewStateService.get('view:a/g/members')).toEqual({ query: 'Sim' });
    expect(viewStateSnapshot()).toEqual({ 'view:a/g/members': { query: 'Sim' } });
    vi.advanceTimersByTime(1000);
    expect(rows()).toEqual([{ key: 'view-state:view:a/g/members', value: '{"query":"Sim"}' }]);
  });

  it('a save just before the process leaves is on disk once it flushes', async () => {
    await viewStateService.save('view:a/g/draft', { text: 'typed 26 ms before SIGTERM', mentions: [] });
    flushViewState();
    expect(rows()).toEqual([{ key: 'view-state:view:a/g/draft', value: '{"text":"typed 26 ms before SIGTERM","mentions":[]}' }]);
  });

  it('the snapshot lists entries oldest write first, a pending delete is gone from it', async () => {
    await viewStateService.save('a', 1);
    await viewStateService.save('b', 2);
    flushViewState();
    await viewStateService.save('a', 3);
    await viewStateService.del('b');
    await viewStateService.save('c', 4);
    expect(Object.entries(viewStateSnapshot())).toEqual([['a', 3], ['c', 4]]);
    flushViewState();
    expect(Object.entries(viewStateSnapshot()), 'the same order from the database').toEqual([['a', 3], ['c', 4]]);
  });
});
