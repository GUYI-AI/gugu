import { initializeDatabase } from '@main/db/initialize';
import { openPhysicalDatabase } from '@main/db/physical-connection';
import { openFixture, type FixtureDb } from '@tooling/utils/db';
import { runtimeModelId } from '@gugu/session-core/models/custom-model';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';

const h = vi.hoisted(() => ({ fixture: null as FixtureDb | null, started: true, live: true, kind: 'dormant', start: vi.fn(), endReply: vi.fn(async () => false),
  reconfigure: vi.fn(async (id: string, steps: { endReply: () => Promise<boolean>; record: () => Promise<void>; continueWith?: unknown }) => {
    const cut = await steps.endReply(); await steps.record(); h.start(id, 'reconfigure'); return cut;
  }) }));
vi.mock('@main/db/client', () => ({ get db() { return h.fixture!.db; } }));
vi.mock('@main/lib/events', () => ({ events: { emit: vi.fn() } }));
vi.mock('@main/lib/logger', () => ({ log: { info: vi.fn(), warn: vi.fn(), error: vi.fn() } }));
vi.mock('@main/core/sessions/getSessions', () => ({ getSessions: async () => [{
  id: 's', providerId: 'codex', runtime: stored().type, projectId: 'p', workspaceId: 'w',
  providerSessionId: h.started ? 'thread' : null, model: stored().model, effort: stored().effort,
}] }));
vi.mock('@main/core/projects/utils', () => ({ resolveWorkspace: async () => ({ path: '/repo' }) }));
vi.mock('./session-service', () => ({ sessionService: { ensureSessionMounted: async () => ({ workspaceId: 'w' }) } }));
vi.mock('./utils', () => ({ recordedSessionModelOption: (row: { model?: string }) => row.model }));
vi.mock('./set-session-id', () => ({ clearProviderSessionId: vi.fn(), setProviderSessionId: vi.fn() }));
vi.mock('./live-model-switch', () => ({ announceSessionModel: vi.fn(), recordLiveModelSwitch: vi.fn() }));
vi.mock('./switched-model-memory', () => ({ armSwitchedModelMemory: vi.fn() }));
vi.mock('../usage/model-source-recorder', () => ({ lastModelSource: () => 'gugu' }));
vi.mock('../session-timeline/live-options', () => {
  class SessionOptionsError extends Error { constructor(readonly code: string) { super(code); } }
  return { SessionOptionsError, readSessionOptions: async () => { if (!h.live) throw new SessionOptionsError('session_not_live'); return {}; } };
});
vi.mock('../acp/controller', () => ({ getAcpRuntimeClient: vi.fn() }));
vi.mock('../acp/session-summary-reader', () => ({ endRunningReply: h.endReply }));
vi.mock('./session-life', () => ({ sessionLife: () => ({ interrupt: vi.fn(), reconfigure: h.reconfigure, read: () => ({ kind: h.kind }), start: h.start, startAndAwait: h.start }) }));

const { reloadEmdashSession } = await import('./session-reload');
const { recordSessionPlatformModel, sessionPlatformModel } = await import('./platform-model-selection');

function stored(sqlite = h.fixture!.sqlite) {
  const row = sqlite.prepare("SELECT config FROM sessions WHERE id = 's'").get() as { config: string };
  return JSON.parse(row.config);
}

beforeEach(async () => {
  h.fixture = await openFixture('empty'); // 0067 has run before the phone arrives.
  h.fixture.sqlite.exec(`
    INSERT INTO projects (id, name, path) VALUES ('p', 'Project', '/repo');
    INSERT INTO sessions (id, project_id, provider, runtime, config)
      VALUES ('s', 'p', 'codex', 'acp', '{"version":"1","type":"acp","permissionMode":"edit"}');
  `);
  await recordSessionPlatformModel('s', { modelId: 'platform-model' });
  h.kind = 'dormant';
  h.start.mockClear();
});

afterEach(() => { h.fixture?.close(); h.fixture = null; });

it.each([true, false])('does not restore a retired Codex ID after 0067 (started: %s)', async started => {
  h.started = started;
  await reloadEmdashSession({
    sessionId: 's', reason: 'model-switch', model: 'subscription:old-account:luna', modelSource: 'own',
    contextChoice: { model: 'subscription:old-account:luna', window: 4096 },
  });
  expect(h.start).toHaveBeenCalledTimes(started ? 1 : 0);
  await expect(sessionPlatformModel('s')).resolves.toBeNull();
  const path = h.fixture!.sqlite.name;
  h.fixture!.sqlite.close();
  const reopened = openPhysicalDatabase(path);
  try {
    await initializeDatabase(reopened);
    expect(runtimeModelId(stored(reopened).model)).toBe('luna');
    expect(stored(reopened).model).toBe('luna');
    expect(stored(reopened).contextChoice).toEqual({ model: 'luna', window: 4096 });
  } finally { reopened.close(); }
});

it.each(['acp', 'pty', 'unstarted'])('drops the previous level when resetting to the harness default (%s)', async leg => {
  h.started = leg !== 'unstarted';
  const runtime = leg === 'pty' ? 'pty' : 'acp';
  h.fixture!.sqlite.prepare(`
    UPDATE sessions SET runtime = ?, config = json_set(config, '$.type', ?, '$.effort', 'high') WHERE id = 's'
  `).run(runtime, runtime);
  await reloadEmdashSession({ sessionId: 's', reason: 'model-switch', resetModel: true });
  expect(stored()).not.toHaveProperty('effort');
  await expect(sessionPlatformModel('s')).resolves.toBeUndefined();
});

it('resetting a session that is not running to the harness default takes, instead of saying it failed', async () => {
  h.started = true;
  h.live = false;
  await reloadEmdashSession({ sessionId: 's', reason: 'model-switch', resetModel: true });
  h.live = true;
  expect(h.start).toHaveBeenCalledOnce();
  await expect(sessionPlatformModel('s')).resolves.toBeUndefined();
});

it('a session whose first start failed starts here once its new choice is recorded, without another call from the asker', async () => {
  h.started = false;
  h.kind = 'failed';
  h.start.mockImplementationOnce(() => { expect(stored().model).toBe('luna'); });
  await expect(reloadEmdashSession({ sessionId: 's', reason: 'model-switch', model: 'luna', modelSource: 'own' }))
    .resolves.toEqual({ nativeSession: 'not-started' });
  expect(h.start.mock.calls).toEqual([['s', 'retry']]);
});

it.each([true, false])('hands the reply it ends to the session\'s owner, with whether it was cut short and what carries it on (cut: %s)', async (stopped) => {
  h.started = true;
  h.endReply.mockResolvedValueOnce(stopped);
  h.reconfigure.mockClear();
  await reloadEmdashSession({ sessionId: 's', reason: 'model-switch', model: 'luna', modelSource: 'own', continueWith: { text: 'go on', messageId: 'm1' } });
  expect(h.start).toHaveBeenCalledOnce();
  expect(h.reconfigure).toHaveBeenCalledExactlyOnceWith('s', expect.objectContaining({ continueWith: { text: 'go on', messageId: 'm1' } }));
  await expect(h.reconfigure.mock.results[0]!.value).resolves.toBe(stopped);
});
