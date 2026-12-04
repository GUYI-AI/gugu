import { access, mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { openFixture } from '@tooling/utils/db';
import type { AppDb } from '@main/db/client';

const state = vi.hoisted(() => ({ db: undefined as AppDb | undefined, userData: '', dropped: [] as string[] }));
vi.mock('electron', () => ({ app: { getPath: () => state.userData } }));
vi.mock('@main/db/client', () => ({
  get db() {
    if (!state.db) throw new Error('Test database not initialized');
    return state.db;
  },
}));
vi.mock('@main/lib/logger', () => ({ log: { info: vi.fn(), warn: vi.fn() } }));
vi.mock('./record-timeline', () => ({
  dropArchivedSessionDisplay: async (id: string) => {
    state.dropped.push(id);
    await rm(join(state.userData, 'session-display', id), { recursive: true, force: true });
    return true;
  },
}));

import { sweepArchivedSessionDisplays } from './archived-display-sweep';

let fixture: Awaited<ReturnType<typeof openFixture>>;

beforeEach(async () => {
  fixture = await openFixture('empty');
  state.db = fixture.db;
  state.userData = await mkdtemp(join(tmpdir(), 'gugu-archived-sweep-'));
  state.dropped = [];
  fixture.sqlite.prepare(`INSERT INTO projects (id, name, path) VALUES ('p1', 'P', '/repo')`).run();
});

afterEach(async () => {
  fixture.close();
  state.db = undefined;
  await rm(state.userData, { recursive: true, force: true });
});

const display = (id: string) => join(state.userData, 'session-display', id);

it('drops displays of archived sessions only, whatever the disk holds', async () => {
  const insert = fixture.sqlite.prepare(`INSERT INTO sessions (id, project_id, runtime, archived_at) VALUES (?, 'p1', 'acp', ?)`);
  insert.run('archived', '2026-12-04T00:00:00.000Z');
  insert.run('live', null);
  insert.run('archived-legacy', '2026-12-04T00:00:00.000Z');
  insert.run('archived-bare', '2026-12-04T00:00:00.000Z');
  for (const id of ['archived', 'live', 'gone']) {
    await mkdir(display(id), { recursive: true });
    await writeFile(join(display(id), 'directory.sqlite'), 'display');
  }
  await mkdir(join(state.userData, 'session-timeline-archive'), { recursive: true });
  await writeFile(join(state.userData, 'session-timeline-archive', 'archived-legacy.json'), '{}');

  await sweepArchivedSessionDisplays();

  expect(state.dropped.sort()).toEqual(['archived', 'archived-legacy']);
  await expect(access(display('archived'))).rejects.toMatchObject({ code: 'ENOENT' });
  await expect(access(display('live'))).resolves.toBeUndefined();
  await expect(access(display('gone'))).resolves.toBeUndefined();
});

it('does nothing without any display on disk', async () => {
  fixture.sqlite.prepare(`INSERT INTO sessions (id, project_id, runtime, archived_at) VALUES ('archived', 'p1', 'acp', '2026-12-04T00:00:00.000Z')`).run();
  await sweepArchivedSessionDisplays();
  expect(state.dropped).toEqual([]);
});
