import { openFixture } from '@tooling/utils/db';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { AppDb } from '@main/db/client';

const mocks = vi.hoisted(() => ({ db: undefined as AppDb | undefined, emit: vi.fn() }));

vi.mock('@main/db/client', () => ({
  get db() {
    if (!mocks.db) throw new Error('Test database not initialized');
    return mocks.db;
  },
}));
vi.mock('@main/lib/events', () => ({ events: { emit: mocks.emit } }));
vi.mock('@main/lib/logger', () => ({ log: { info: vi.fn(), warn: vi.fn(), error: vi.fn() } }));

const { recordLiveModelSwitch } = await import('./live-model-switch');
const { sessionChangedChannel } = await import('@shared/core/sessions/sessionEvents');
const { sessionPlatformModel } = await import('./platform-model-selection');

/**
 * #6182 热切落地之后记录跟上 —— 与重开那条路落记录的规则相同:
 * 平台模型只进平台记录(`config.model` 删键),自己的模型进 `config.model`、平台记录记 null。
 * 同住 `config` 的其它事实(permissionMode 等)一个都不许丢。
 */
describe('recordLiveModelSwitch', () => {
  let fixture: Awaited<ReturnType<typeof openFixture>>;
  const config = () => JSON.parse(
    (fixture.sqlite.prepare('SELECT config FROM sessions WHERE id = ?').get('conv-1') as { config: string }).config,
  );

  beforeEach(async () => {
    fixture = await openFixture('empty');
    mocks.db = fixture.db;
    fixture.sqlite.exec(`
      INSERT INTO projects (id, name, path) VALUES ('project-1', 'Project', '/repo');
      INSERT INTO sessions (id, project_id, provider, runtime, config)
        VALUES ('conv-1', 'project-1', 'copilot', 'acp',
                '{"version":"1","type":"acp","model":"own-model","permissionMode":"full-access"}');
    `);
  });

  afterEach(() => {
    mocks.emit.mockReset();
    fixture.close();
    mocks.db = undefined;
  });

  it('records a platform model as the platform decision and drops the native model key', async () => {
    await recordLiveModelSwitch({ sessionId: 'conv-1', modelId: 'glm-5.3-flash', source: 'platform' });

    await expect(sessionPlatformModel('conv-1')).resolves.toEqual({ modelId: 'glm-5.3-flash' });
    expect(config()).toEqual({ version: '1', type: 'acp', permissionMode: 'full-access' });
  });

  it('records an own model on the conversation config and marks the platform decision as none', async () => {
    await recordLiveModelSwitch({ sessionId: 'conv-1', modelId: 'provider-model', source: 'own' });

    await expect(sessionPlatformModel('conv-1')).resolves.toBeNull();
    expect(config()).toEqual({ version: '1', type: 'acp', model: 'provider-model', permissionMode: 'full-access' });
  });

  it('tells open views the recorded model, so a switch to a custom model is labelled by it', async () => {
    const relay = 'custom:6a3d1f20-0000-4000-8000-000000000001:deepseek-v4';
    await recordLiveModelSwitch({ sessionId: 'conv-1', modelId: relay, source: 'own' });
    await recordLiveModelSwitch({ sessionId: 'conv-1', modelId: 'glm-5.3-flash', source: 'platform' });

    expect(mocks.emit.mock.calls).toEqual([
      [sessionChangedChannel, { sessionId: 'conv-1', projectId: 'project-1', changes: { model: relay } }],
      [sessionChangedChannel, { sessionId: 'conv-1', projectId: 'project-1', changes: { model: null } }],
    ]);
  });

  it('keeps a level on the same model and drops it on a hot switch before restart', async () => {
    fixture.sqlite.exec(`
      UPDATE sessions SET provider = 'codex',
        config = json_set(config, '$.model', 'gpt-6.3-astra', '$.effort', 'persistent')
      WHERE id = 'conv-1'
    `);
    await recordLiveModelSwitch({ sessionId: 'conv-1', modelId: 'gpt-6.3-astra', source: 'own' });
    expect(config().effort).toBe('persistent');

    await recordLiveModelSwitch({ sessionId: 'conv-1', modelId: 'gpt-6.2-sol', source: 'own' });
    expect(config()).toEqual({ version: '1', type: 'acp', model: 'gpt-6.2-sol', permissionMode: 'full-access' });
    expect(mocks.emit).toHaveBeenLastCalledWith(sessionChangedChannel, {
      sessionId: 'conv-1', projectId: 'project-1', changes: { model: 'gpt-6.2-sol', effort: null },
    });
  });

  it('compares platform ids even when both native model keys are absent', async () => {
    await recordLiveModelSwitch({ sessionId: 'conv-1', modelId: 'first', source: 'platform' });
    fixture.sqlite.exec("UPDATE sessions SET config = json_set(config, '$.effort', 'high') WHERE id = 'conv-1'");
    await recordLiveModelSwitch({ sessionId: 'conv-1', modelId: 'first', source: 'platform' });
    expect(config().effort).toBe('high');
    await recordLiveModelSwitch({ sessionId: 'conv-1', modelId: 'second', source: 'platform' });
    expect(config()).not.toHaveProperty('effort');
  });

  it('fails loudly for a conversation that has no record', async () => {
    await expect(
      recordLiveModelSwitch({ sessionId: 'missing', modelId: 'glm-5.3-flash', source: 'platform' }),
    ).rejects.toThrow(/no config/);
    await expect(sessionPlatformModel('missing')).resolves.toBeUndefined();
  });
});
