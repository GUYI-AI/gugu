import { openFixture } from '@tooling/utils/db';
import { afterEach, describe, expect, it } from 'vitest';
import { applyMigrations, bundledMigrations } from '../../initialize';

/** 0074: `own` becomes Ask where the agent has an Ask tier, and stays where it has none. */
const MIGRATION = bundledMigrations().find((migration) => migration.tag === '0074_own_tier_out_of_menus');

describe('0074 own tier out of the menus', () => {
  let fixture: Awaited<ReturnType<typeof openFixture>>;

  afterEach(() => {
    fixture?.close();
  });

  it('moves own to Ask only where Ask exists, moves the remembered choice, and is idempotent', async () => {
    fixture = await openFixture('empty', { through: '0073_editor_buffer_base' });
    const sql = fixture.sqlite;
    const rows: [provider: string, type: 'acp' | 'pty', after: string][] = [
      ['claude', 'acp', 'read-only'], ['claude', 'pty', 'read-only'], ['codex', 'pty', 'read-only'],
      ['opencode', 'acp', 'read-only'], ['pi', 'acp', 'read-only'], ['pi', 'pty', 'own'],
      ['antigravity', 'acp', 'read-only'], ['antigravity', 'pty', 'own'], ['hermes', 'acp', 'own'],
      ['mimocode', 'pty', 'own'], ['droid', 'pty', 'own'], ['amp', 'pty', 'own'], ['cline', 'acp', 'own'],
      ['grok', 'pty', 'own'],
    ];
    sql.exec(`INSERT INTO projects (id, name, path) VALUES ('p1', 'P', '/repo');`);
    const insert = sql.prepare(`INSERT INTO sessions (id, project_id, title, provider, config) VALUES (?, 'p1', 'T', ?, ?)`);
    for (const [provider, type] of rows) {
      insert.run(`${provider}-${type}`, provider, JSON.stringify({ version: '1', type, permissionMode: 'own', model: 'm' }));
    }
    insert.run('claude-edit', 'claude', '{"version":"1","type":"acp","permissionMode":"edit"}');
    insert.run('broken', 'claude', '{not json');
    sql.prepare(`INSERT OR REPLACE INTO app_settings (key, value) VALUES ('newSessionMemory', ?)`)
      .run(JSON.stringify({ lastStarted: { provider: 'claude', permissionMode: 'own' } }));
    const stored = (id: string) => (sql.prepare(`SELECT config FROM sessions WHERE id = ?`).get(id) as { config: string }).config;

    expect(MIGRATION).toBeDefined();
    applyMigrations(sql, [MIGRATION!]);

    for (const [provider, type, after] of rows) {
      expect(JSON.parse(stored(`${provider}-${type}`)), `${provider} ${type}`).toEqual({ version: '1', type, permissionMode: after, model: 'm' });
    }
    expect(JSON.parse(stored('claude-edit')).permissionMode).toBe('edit');
    expect(stored('broken')).toBe('{not json');
    const remembered = () => (sql.prepare(`SELECT value FROM app_settings WHERE key = 'newSessionMemory'`).get() as { value: string }).value;
    expect(JSON.parse(remembered())).toEqual({ lastStarted: { provider: 'claude', permissionMode: 'read-only' } });

    const snapshot = () => [sql.prepare(`SELECT id, config FROM sessions ORDER BY id`).all(), remembered()];
    const once = snapshot();
    sql.exec(MIGRATION!.sql.split('--> statement-breakpoint').join(';'));
    expect(snapshot()).toEqual(once);
  });
});
