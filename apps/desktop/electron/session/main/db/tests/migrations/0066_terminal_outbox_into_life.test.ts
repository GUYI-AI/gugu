import { openFixture } from '@tooling/utils/db';
import { afterEach, describe, expect, it } from 'vitest';
import { applyMigrations, bundledMigrations } from '../../initialize';

describe('0066 terminal outbox into life', () => {
  let fixture: Awaited<ReturnType<typeof openFixture>>;
  afterEach(() => fixture?.close());

  // A message queued for a terminal session in the version before goes out after the upgrade: it is Life's row now.
  it('moves a migrated terminal session outbox into session_pending, of every provider and of a runtime-less row, leaving ACP sessions alone', async () => {
    fixture = await openFixture('empty', { through: '0065_drop_orphaned_agent_schedules' });
    const sql = fixture.sqlite;
    const outbox = (prefix: string) => JSON.stringify({ version: '1', type: 'pty', messageOutbox: [
      { id: `${prefix}-queued`, text: 'first' },
      { id: `${prefix}-dispatching`, text: 'second', state: 'dispatching' },
      { id: `${prefix}-direct`, text: 'third', kind: 'session-direct' },
    ], spawnStartupState: 'starting', initialPrompt: 'kept' });
    sql.exec(`
      INSERT INTO workspaces (id, type, kind, location, path, key) VALUES ('root', 'local', 'project-root', 'local', '/repo', 'root');
      INSERT INTO projects (id, name, path, repository_workspace_id) VALUES ('p', 'P', '/repo', 'root');
      INSERT INTO sessions (id, project_id, workspace_id, config, runtime, provider) VALUES
        ('claude', 'p', 'root', '${outbox('c')}', 'pty', 'claude'),
        ('amp', 'p', 'root', '${outbox('x')}', 'pty', 'amp'),
        ('other', 'p', 'root', '${outbox('o')}', 'acp', 'claude'),
        ('legacy', 'p', 'root', '${outbox('l')}', NULL, 'claude');
      INSERT INTO messages (id, session_id, content, sender, metadata) VALUES
        ('c-accepted', 'claude', 'done', 'user', '{"kind":"session-direct","state":"accepted","nativeReceiptId":"r1"}');
    `);
    const migration = bundledMigrations().find(entry => entry.tag === '0066_terminal_outbox_into_life');
    expect(migration).toBeDefined();
    applyMigrations(sql, [migration!]);
    expect(sql.prepare('SELECT session_id, message_id, kind, state, native_receipt_id FROM session_pending WHERE session_id = ? ORDER BY seq').all('claude')).toEqual([
      { session_id: 'claude', message_id: 'c-queued', kind: 'ordinary', state: 'queued', native_receipt_id: null },
      { session_id: 'claude', message_id: 'c-dispatching', kind: 'ordinary', state: 'dispatching', native_receipt_id: null },
      { session_id: 'claude', message_id: 'c-direct', kind: 'session-direct', state: 'queued', native_receipt_id: null },
      { session_id: 'claude', message_id: 'c-accepted', kind: 'session-direct', state: 'accepted', native_receipt_id: 'r1' },
    ]);
    expect(sql.prepare('SELECT message_id, state FROM session_pending WHERE session_id = ? ORDER BY seq').all('amp')).toEqual([
      { message_id: 'x-queued', state: 'queued' },
      { message_id: 'x-dispatching', state: 'dispatching' },
      { message_id: 'x-direct', state: 'queued' },
    ]);
    // A row from before the runtime column was always written is a terminal session, and Life's.
    expect(sql.prepare("SELECT runtime FROM sessions WHERE id = 'legacy'").get()).toEqual({ runtime: 'pty' });
    expect(sql.prepare('SELECT message_id FROM session_pending WHERE session_id = ? ORDER BY seq').all('legacy'))
      .toEqual([{ message_id: 'l-queued' }, { message_id: 'l-dispatching' }, { message_id: 'l-direct' }]);
    expect(sql.prepare('SELECT content FROM messages WHERE id = ?').get('c-direct')).toEqual({ content: 'third' });
    expect(JSON.parse((sql.prepare("SELECT config FROM sessions WHERE id = 'claude'").get() as { config: string }).config))
      .toEqual({ version: '1', type: 'pty', initialPrompt: 'kept' });
    expect(JSON.parse((sql.prepare("SELECT config FROM sessions WHERE id = 'other'").get() as { config: string }).config))
      .toEqual(JSON.parse(outbox('o')));
  });
});
