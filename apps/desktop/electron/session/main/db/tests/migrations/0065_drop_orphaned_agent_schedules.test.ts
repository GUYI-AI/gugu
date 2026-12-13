import { openFixture } from '@tooling/utils/db';
import { afterEach, describe, expect, it } from 'vitest';
import { applyMigrations, bundledMigrations } from '../../initialize';

const MIGRATION = bundledMigrations().find(migration => migration.tag === '0065_drop_orphaned_agent_schedules');

describe('0065 drop orphaned agent schedules', () => {
  let fixture: Awaited<ReturnType<typeof openFixture>>;
  afterEach(() => fixture?.close());

  // Permanent delete now takes an Agent's schedules with its session; rows from before are removed once, here.
  it('soft-deletes an Agent schedule whose session is gone and drops its runs, leaving every other schedule alone', async () => {
    fixture = await openFixture('empty', { through: '0064_drop_im_history_cleared_at' });
    const sql = fixture.sqlite;
    sql.exec(`
      INSERT INTO projects (id, name, path, created_at, updated_at) VALUES ('p1', 'Home', '/home', 0, 0);
      INSERT INTO sessions (id, project_id, config, archived_at) VALUES
        ('live', 'p1', '{}', NULL), ('archived', 'p1', '{}', '2026-12-01T00:00:00Z');
      INSERT INTO automations (id, name, project_id, enabled, created_at, updated_at, deleted_at, agent_session_id) VALUES
        ('orphan', 'orphan', NULL, 1, 1, 1, NULL, 'gone'),
        ('live-agent', 'live', NULL, 1, 1, 1, NULL, 'live'),
        ('archived-agent', 'archived', NULL, 1, 1, 1, NULL, 'archived'),
        ('person', 'person', 'p1', 1, 1, 1, NULL, NULL),
        ('deleted-orphan', 'deleted', NULL, 1, 1, 1, 7, 'gone');
      INSERT INTO automation_runs (id, automation_id, status, trigger_kind) VALUES
        ('orphan-scheduled', 'orphan', 'scheduled', 'cron'),
        ('orphan-stuck', 'orphan', 'creating_session', 'cron'),
        ('live-run', 'live-agent', 'scheduled', 'cron'),
        ('archived-run', 'archived-agent', 'scheduled', 'cron'),
        ('person-run', 'person', 'queued', 'cron');
    `);
    const untouched = () => sql.prepare("SELECT * FROM automations WHERE id <> 'orphan' ORDER BY id").all();
    const before = untouched();
    expect(MIGRATION).toBeDefined();
    applyMigrations(sql, [MIGRATION!]);

    expect(sql.prepare("SELECT deleted_at FROM automations WHERE id = 'orphan'").get()).toEqual({ deleted_at: expect.any(Number) });
    expect(sql.prepare('SELECT id FROM automation_runs ORDER BY id').all())
      .toEqual([{ id: 'archived-run' }, { id: 'live-run' }, { id: 'person-run' }]);
    expect(untouched()).toEqual(before);
    expect(sql.prepare('SELECT id, archived_at FROM sessions ORDER BY id').all())
      .toEqual([{ id: 'archived', archived_at: '2026-12-01T00:00:00Z' }, { id: 'live', archived_at: null }]);
  });
});
