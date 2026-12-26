import { readDeliveryEnvelope } from '@gugu/core/local/agent/deliveryEnvelope';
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
vi.mock('@main/lib/logger', () => ({ log: { warn: vi.fn(), info: vi.fn() } }));
vi.mock('../acp/runtime-process/host', () => ({ getAcpRuntimeClient: async () => undefined }));

import { tellSessionsInFolder } from './branch-notice';

describe('a switched branch is told to the sessions in that folder', () => {
  let fixture: Awaited<ReturnType<typeof openFixture>>;
  beforeEach(async () => {
    fixture = await openFixture('empty');
    mocks.db = fixture.db;
    fixture.sqlite.exec(`
      INSERT INTO projects (id, name, path) VALUES ('p', 'Project', '/repo');
      INSERT INTO workspaces (id, type, kind, location, path) VALUES
        ('root', 'local', 'project-root', 'local', '/repo'),
        ('sub', 'local', 'path', 'local', '/repo/packages/a'),
        ('nested', 'local', 'worktree', 'local', '/repo/.worktrees/other'),
        ('beside', 'local', 'worktree', 'local', '/repo-other'),
        ('remote', 'project-ssh', null, 'remote', '/repo');
      INSERT INTO sessions (id, project_id, provider, runtime, agent_status, workspace_id, archived_at) VALUES
        ('here', 'p', 'claude', 'acp', 'idle', 'root', null),
        ('below', 'p', 'claude', 'pty', 'idle', 'sub', null),
        ('in-nested', 'p', 'claude', 'acp', 'idle', 'nested', null),
        ('next-door', 'p', 'claude', 'acp', 'idle', 'beside', null),
        ('far', 'p', 'claude', 'acp', 'idle', 'remote', null),
        ('archived', 'p', 'claude', 'acp', 'idle', 'root', '2026-01-01');
    `);
  });
  afterEach(() => fixture.close());

  const waiting = () =>
    fixture.sqlite.prepare('SELECT session_id AS session, content FROM messages ORDER BY session_id').all() as { session: string; content: string }[];

  it('reaches the folder and what is under it, not a nested checkout, a neighbour, another machine or the archive', () => {
    tellSessionsInFolder('/repo', ['/repo', '/repo/.worktrees/other', '/repo-other'], 'The branch is now feature');

    expect(waiting().map((row) => row.session)).toEqual(['below', 'here']);
    const told = readDeliveryEnvelope(waiting()[0]!.content)!;
    expect(told.body).toBe('The branch is now feature');
    expect(told.segments.map((segment) => segment.facts)).toMatchObject([{ route: 'system', ref: 'branch' }]);
  });

  it('keeps only the last word for a session that has not run since', () => {
    tellSessionsInFolder('/repo/.worktrees/other', ['/repo', '/repo/.worktrees/other'], 'The branch is now one');
    tellSessionsInFolder('/repo/.worktrees/other', ['/repo', '/repo/.worktrees/other'], 'The branch is now two');

    expect(waiting().map((row) => [row.session, readDeliveryEnvelope(row.content)?.body])).toEqual([['in-nested', 'The branch is now two']]);
  });
});
