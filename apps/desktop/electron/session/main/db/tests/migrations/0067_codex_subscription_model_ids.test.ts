import { openFixture } from '@tooling/utils/db';
import { afterEach, describe, expect, it } from 'vitest';
import { applyMigrations, bundledMigrations } from '../../initialize';

const model = 'gpt-6.2-sol';

describe('0067 removes the retired Codex account slot from saved model choices', () => {
  let fixture: Awaited<ReturnType<typeof openFixture>>;
  afterEach(() => fixture?.close());

  it('cleans sessions, side chats, child sessions, remembered defaults and schedules without changing billing', async () => {
    fixture = await openFixture('empty', { through: '0066_terminal_outbox_into_life' });
    const sql = fixture.sqlite;
    sql.exec("INSERT INTO projects(id, name, path) VALUES ('p', 'Project', '/repo')");
    const add = sql.prepare("INSERT INTO sessions(id, project_id, provider, config, runtime, spawned_by_session_id) VALUES (?, 'p', ?, ?, 'acp', ?)");
    const config = (value: string, extra: object = {}) => JSON.stringify({ version: '1', type: 'acp', model: value, effort: 'high', ...extra });
    add.run('work1-missing-row', 'codex', config(`subscription:missing-account:${model}`, { contextChoice: { model: `subscription:missing-account:${model}`, threshold: 0.75 } }), null);
    add.run('work2-old-account', 'codex', config(`subscription:old-account:${model}`), null);
    add.run('side-chat', 'codex', config(`subscription:native:${model}`, { forkedFrom: { sessionId: 'work2-old-account', title: 'Side' } }), null);
    add.run('child-agent', 'codex', config(`subscription:separate-account:${model}`), 'work2-old-account');
    add.run('platform', 'codex', JSON.stringify({ version: '1', type: 'acp', firstUtterance: 'unchanged' }), null);
    add.run('custom', 'codex', config('custom:8f7f76ca-fbbb-4197-8dec-fcc2ae9db268:custom-model'), null);
    add.run('other', 'opencode', config('openrouter/provider-model:preview'), null);

    sql.prepare("INSERT INTO kv(key, value) VALUES (?, ?)").run('sessionpage-platform-model:work2-old-account', '{"platformModel":null}');
    sql.prepare("INSERT INTO kv(key, value) VALUES (?, ?)").run('sessionpage-platform-model:platform', JSON.stringify({ platformModel: { modelId: model } }));
    sql.prepare("INSERT INTO app_settings(key, value) VALUES ('newSessionMemory', ?)").run(JSON.stringify({
      lastPicked: 'codex', lastStarted: { provider: 'codex', model: `subscription:missing-account:${model}`, effort: 'high' },
    }));
    const thresholdKey = (id: string) => JSON.stringify(['codex', id]);
    const thresholds = {
      [thresholdKey(`subscription:missing-account:${model}`)]: { tokens: 120_000 },
      [thresholdKey('subscription:old-account:two-copies')]: { tokens: 80_000, maximum: 300_000 },
      [thresholdKey('subscription:native:two-copies')]: { maximum: 300_000, tokens: 80_000 },
      [thresholdKey('subscription:old-account:canonical-wins')]: { tokens: 90_000 },
      [thresholdKey('canonical-wins')]: { tokens: 100_000 },
      [thresholdKey('subscription:old-account:ambiguous')]: { tokens: 80_000 },
      [thresholdKey('subscription:native:ambiguous')]: { tokens: 90_000 },
      [thresholdKey(`platform:${model}`)]: { tokens: 99_000 },
      [JSON.stringify(['claude', 'opus'])]: { tokens: 145_000 },
    };
    sql.prepare("INSERT INTO app_settings(key, value) VALUES ('contextThresholds', ?)").run(JSON.stringify(thresholds));
    const agentConfig = JSON.stringify({ provider: 'codex', model: `subscription:native:${model}`, effort: 'low', prompt: 'Test task', platformModel: null });
    sql.prepare("INSERT INTO automations(id, name, agent_config, created_at, updated_at) VALUES ('scheduled', 'Scheduled', ?, 1, 1)").run(agentConfig);
    sql.prepare("INSERT INTO automation_runs(id, automation_id, status, trigger_kind, agent_config_snapshot) VALUES ('run', 'scheduled', 'scheduled', 'cron', ?)").run(agentConfig);

    const migration = bundledMigrations().find(entry => entry.tag === '0067_codex_subscription_model_ids');
    expect(migration).toBeDefined();
    applyMigrations(sql, [migration!]);

    const rows = sql.prepare("SELECT id, json_extract(config, '$.model') AS model FROM sessions ORDER BY id").all();
    expect(rows).toEqual([
      { id: 'child-agent', model },
      { id: 'custom', model: 'custom:8f7f76ca-fbbb-4197-8dec-fcc2ae9db268:custom-model' },
      { id: 'other', model: 'openrouter/provider-model:preview' },
      { id: 'platform', model: null },
      { id: 'side-chat', model },
      { id: 'work1-missing-row', model },
      { id: 'work2-old-account', model },
    ]);
    const saved = sql.prepare("SELECT json_extract(config, '$.contextChoice') AS choice, json_extract(config, '$.effort') AS effort FROM sessions WHERE id = 'work1-missing-row'").get();
    expect(saved).toEqual({ choice: JSON.stringify({ model, threshold: 0.75 }), effort: 'high' });
    expect(sql.prepare("SELECT key, value FROM kv WHERE key LIKE 'sessionpage-platform-model:%' ORDER BY key").all()).toEqual([
      { key: 'sessionpage-platform-model:platform', value: JSON.stringify({ platformModel: { modelId: model } }) },
      { key: 'sessionpage-platform-model:work2-old-account', value: '{"platformModel":null}' },
    ]);
    const memory = sql.prepare("SELECT json_extract(value, '$.lastStarted.model') AS model, json_extract(value, '$.lastStarted.effort') AS effort FROM app_settings WHERE key = 'newSessionMemory'").get();
    expect(memory).toEqual({ model, effort: 'high' });
    expect(sql.prepare("SELECT json_extract(agent_config, '$.model') AS model, json_extract(agent_config, '$.effort') AS effort FROM automations").get())
      .toEqual({ model, effort: 'low' });
    expect(sql.prepare("SELECT agent_config_snapshot FROM automation_runs").get())
      .toEqual({ agent_config_snapshot: agentConfig });

    const preferences = sql.prepare("SELECT value FROM app_settings WHERE key = 'contextThresholds'").get() as { value: string };
    expect(JSON.parse(preferences.value)).toEqual({
      [thresholdKey(model)]: { tokens: 120_000 },
      [thresholdKey('two-copies')]: { tokens: 80_000, maximum: 300_000 },
      [thresholdKey('canonical-wins')]: { tokens: 100_000 },
      [thresholdKey('ambiguous')]: { tokens: 90_000 },
      [thresholdKey(`platform:${model}`)]: { tokens: 99_000 },
      [JSON.stringify(['claude', 'opus'])]: { tokens: 145_000 },
    });

    const left = sql.prepare(`SELECT count(*) AS count FROM (
      SELECT config AS data FROM sessions UNION ALL SELECT value FROM app_settings
      UNION ALL SELECT agent_config FROM automations
    ) WHERE data LIKE '%subscription:%'`).get();
    expect(left).toEqual({ count: 0 });
    expect(sql.prepare("SELECT COUNT(*) AS count FROM sqlite_temp_master WHERE name = 'codex_subscription_model_ids'").get()).toEqual({ count: 0 });
  });
});
