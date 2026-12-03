import { openFixture } from '@tooling/utils/db';
import { afterEach, describe, expect, it } from 'vitest';
import { applyMigrations, bundledMigrations } from '../../initialize';

describe('0063 project root view state', () => {
  let fixture: Awaited<ReturnType<typeof openFixture>>;
  afterEach(() => fixture?.close());

  // `project:<id>` outward is a project group's chat id; a local row's own view state moves off that spelling.
  it('moves each local project row\'s view state to projectRoot:<id>, value and write time kept, nothing else touched', async () => {
    fixture = await openFixture('empty', { through: '0062_message_event_numbers' });
    const sql = fixture.sqlite;
    sql.exec(`
      INSERT INTO kv (key, value, updated_at) VALUES
        ('view-state:project:p1', '{"activeView":"tasks"}', 11),
        ('view-state:project:p2', '{"activeView":"pull-request"}', 12),
        ('view-state:session:s1', '{}', 13),
        ('view-state:sidebar', '{}', 14),
        ('other:project:p1', 'kept', 15);
    `);
    const migration = bundledMigrations().find(entry => entry.tag === '0063_project_root_view_state');
    expect(migration).toBeDefined();
    applyMigrations(sql, [migration!]);
    expect(sql.prepare('SELECT key, value, updated_at FROM kv ORDER BY key').all()).toEqual([
      { key: 'other:project:p1', value: 'kept', updated_at: 15 },
      { key: 'view-state:projectRoot:p1', value: '{"activeView":"tasks"}', updated_at: 11 },
      { key: 'view-state:projectRoot:p2', value: '{"activeView":"pull-request"}', updated_at: 12 },
      { key: 'view-state:session:s1', value: '{}', updated_at: 13 },
      { key: 'view-state:sidebar', value: '{}', updated_at: 14 },
    ]);
  });
});
