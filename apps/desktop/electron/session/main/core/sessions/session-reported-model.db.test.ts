import { openFixture } from '@tooling/utils/db';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { AppDb } from '@main/db/client';

const state = vi.hoisted(() => ({ db: undefined as AppDb | undefined }));
vi.mock('@main/db/client', () => ({ get db() { return state.db; } }));
vi.mock('@main/lib/logger', () => ({ log: { error: vi.fn() } }));
const { recordReportedSessionModel, sessionReportedModels, forgetReportedSessionModel } = await import('./session-reported-model');
const { sessionModelFromDecision } = await import('./session-model-fact');

describe('provider-reported session models (#2038)', () => {
  let fixture: Awaited<ReturnType<typeof openFixture>>;
  beforeEach(async () => {
    fixture = await openFixture('empty');
    state.db = fixture.db;
    fixture.sqlite.exec(`
      INSERT INTO projects (id, name, path) VALUES ('p', 'Project', '/repo');
      INSERT INTO sessions (id, project_id, provider, runtime, config)
        VALUES ('reported', 'p', 'codex', 'acp', '{"version":"1","type":"acp"}');
    `);
  });
  afterEach(async () => {
    await forgetReportedSessionModel('reported');
    fixture.close();
    state.db = undefined;
  });

  it.each([null, 'explicit-start-model'])('records the actual model with startup choice %s and retains it after runtime exit', async choice => {
    await recordReportedSessionModel('reported', 'gpt-6.2-sol', 'harness');
    // Read the database directly: an in-memory observation alone cannot satisfy this assertion.
    const row = fixture.sqlite.prepare('SELECT value FROM kv WHERE key = ?').get('session-reported-model:reported') as { value: string };
    expect(JSON.parse(row.value)).toEqual({ modelId: 'gpt-6.2-sol', source: 'harness' });
    const models = await sessionReportedModels(['reported']);
    expect(sessionModelFromDecision(null, choice, models.get('reported'))).toEqual({
      source: 'harness', id: 'gpt-6.2-sol', spawn_model_id: 'gpt-6.2-sol',
    });
  });

  it('serializes rapid model changes and selected-page reads wait for the latest write', async () => {
    const first = recordReportedSessionModel('reported', 'gpt-6.2-sol');
    const second = recordReportedSessionModel('reported', 'gpt-6.2-astra');
    const models = await sessionReportedModels(['reported']);
    await Promise.all([first, second]);
    expect(models.get('reported')).toEqual({ modelId: 'gpt-6.2-astra' });
  });

  it('does not create durable facts for runtime-only views or fabricate unknown defaults', async () => {
    await recordReportedSessionModel('runtime-view', 'gpt-6.2-sol');
    expect(await sessionReportedModels(['runtime-view', 'reported'])).toEqual(new Map());
    expect(sessionModelFromDecision(null, null)).toEqual({ source: 'harness', id: null });
    await expect(recordReportedSessionModel('reported', ' ')).rejects.toThrow('empty model');
  });

  it('preserves platform addressing and custom connection identity', () => {
    expect(sessionModelFromDecision({ modelId: 'old-model' }, null, { modelId: 'gugu-platform/new-model', source: 'gugu' })).toEqual({
      source: 'gugu', id: 'new-model', spawn_model_id: 'platform:new-model',
    });
    const custom = 'custom:6a3d1f20-0000-4000-8000-000000000001:deepseek-v4';
    expect(sessionModelFromDecision(null, custom, { modelId: 'forwarder-model', source: 'harness' })).toEqual({
      source: 'harness', id: 'deepseek-v4', spawn_model_id: custom,
    });
  });

  it('keeps the observed billing route while a different startup choice is being applied', () => {
    expect(sessionModelFromDecision({ modelId: 'new-platform' }, null, { modelId: 'gpt-6.2-sol', source: 'harness' })).toEqual({
      source: 'harness', id: 'gpt-6.2-sol', spawn_model_id: 'gpt-6.2-sol',
    });
    expect(sessionModelFromDecision(null, null, { modelId: 'gpt-6.2-sol', source: 'gugu' })).toEqual({
      source: 'gugu', id: 'gpt-6.2-sol', spawn_model_id: 'platform:gpt-6.2-sol',
    });
  });
});
