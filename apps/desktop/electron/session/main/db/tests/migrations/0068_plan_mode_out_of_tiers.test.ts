import { openFixture } from '@tooling/utils/db';
import { afterEach, describe, expect, it } from 'vitest';
import { resolveSessionPermissionMode } from '@gugu/session-core/acp';
import { applyMigrations, bundledMigrations } from '../../initialize';

/**
 * 0068: plan is no longer a tier. A session recorded at `plan` becomes Ask (`read-only`); a Claude chat-panel session
 * keeps planning through `planMode`, so it still starts in plan, and leaving plan lands on Ask, never on more.
 */
const MIGRATION = bundledMigrations().find((migration) => migration.tag === '0068_plan_mode_out_of_tiers');

describe('0068 plan mode out of the tiers', () => {
  let fixture: Awaited<ReturnType<typeof openFixture>>;

  afterEach(() => {
    fixture?.close();
  });

  it('moves plan to Ask, keeps a Claude chat session planning, leaves every other row alone, and is idempotent', async () => {
    fixture = await openFixture('empty', { through: '0067_codex_subscription_model_ids' });
    const sql = fixture.sqlite;
    sql.exec(`
      INSERT INTO projects (id, name, path) VALUES ('p1', 'P', '/repo');
      INSERT INTO sessions (id, project_id, title, provider, config) VALUES
        ('claude-acp-plan', 'p1', 'T', 'claude', '{"version":"1","type":"acp","permissionMode":"plan","model":"opus"}'),
        ('claude-pty-plan', 'p1', 'T', 'claude', '{"version":"1","type":"pty","permissionMode":"plan"}'),
        ('qwen-acp-plan', 'p1', 'T', 'qwen', '{"version":"1","type":"acp","permissionMode":"plan"}'),
        ('claude-full', 'p1', 'T', 'claude', '{"version":"1","type":"acp","permissionMode":"full-access"}'),
        ('mimo', 'p1', 'T', 'mimocode', '{"version":"1","type":"acp","permissionMode":"plan"}'),
        ('kilo', 'p1', 'T', 'kilocode', '{"version":"1","type":"acp","permissionMode":"read-only"}'),
        ('broken', 'p1', 'T', 'claude', '{not json');
    `);
    const stored = (id: string) => (sql.prepare(`SELECT config FROM sessions WHERE id = ?`).get(id) as { config: string }).config;

    expect(MIGRATION).toBeDefined();
    applyMigrations(sql, [MIGRATION!]);

    expect(JSON.parse(stored('claude-acp-plan'))).toEqual({ version: '1', type: 'acp', permissionMode: 'read-only', planMode: true, model: 'opus' });
    expect(resolveSessionPermissionMode(JSON.parse(stored('claude-acp-plan')))).toBe('plan');
    expect(JSON.parse(stored('claude-pty-plan'))).toEqual({ version: '1', type: 'pty', permissionMode: 'read-only' });
    expect(JSON.parse(stored('qwen-acp-plan'))).toEqual({ version: '1', type: 'acp', permissionMode: 'read-only' });
    expect(JSON.parse(stored('claude-full'))).toEqual({ version: '1', type: 'acp', permissionMode: 'full-access' });
    expect(JSON.parse(stored('mimo')).permissionMode).toBe('plan');
    expect(JSON.parse(stored('kilo')).permissionMode).toBe('read-only');
    expect(stored('broken')).toBe('{not json');

    const snapshot = sql.prepare(`SELECT id, config FROM sessions ORDER BY id`).all();
    sql.exec(MIGRATION!.sql.split('--> statement-breakpoint').join(';'));
    expect(sql.prepare(`SELECT id, config FROM sessions ORDER BY id`).all()).toEqual(snapshot);
  });
});
