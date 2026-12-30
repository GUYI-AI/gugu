import { chmod, mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { zstdCompressSync } from 'node:zlib';
import { dirname, join } from 'node:path';
import { openFixture } from '@tooling/utils/db';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { AppDb } from '@main/db/client';

// 终端腿的 spawn(spawnPtySession):续上失败时不动原来的会话号,引擎那边没这条会话时如实标记。首次启动各时点见
// session-life-pty.first-start.db.test.ts。

const mocks = vi.hoisted(() => ({
  db: undefined as AppDb | undefined,
  emit: vi.fn(),
  startSession: vi.fn(),
  hadTurn: false,
}));

vi.mock('@main/db/client', () => ({
  get db() {
    if (!mocks.db) throw new Error('Test database not initialized');
    return mocks.db;
  },
}));
vi.mock('../projects/utils', () => ({
  resolveSession: () => ({ sessions: { startSession: mocks.startSession } }),
}));
vi.mock('../projects/resolve-session', () => ({
  resolveSession: () => ({ sessions: { startSession: mocks.startSession } }),
}));
// With no turn kept and no record to read one from, the real one ends in the record not being found.
vi.mock('../session-timeline/recorded-turn', () => ({ sessionHasRecordedTurn: async () => {
  if (mocks.hadTurn) return true;
  throw Object.assign(new Error('record not found'), { name: 'SessionRecordNotFoundError' });
} }));
vi.mock('@main/lib/events', () => ({
  events: { emit: mocks.emit },
}));

import { markLostRecord, spawnPtySession } from './hydrateSession';

const providerSessionIdOf = (fixture: Awaited<ReturnType<typeof openFixture>>, id: string) =>
  (
    fixture.sqlite.prepare('SELECT provider_session_id FROM sessions WHERE id = ?').get(id) as
      | { provider_session_id: string | null }
      | undefined
  )?.provider_session_id ?? null;

const providerSessionStateOf = (fixture: Awaited<ReturnType<typeof openFixture>>, id: string) => {
  const row = fixture.sqlite.prepare('SELECT config FROM sessions WHERE id = ?').get(id) as
    | { config: string }
    | undefined;
  return row
    ? (JSON.parse(row.config) as { providerSessionState?: string }).providerSessionState
    : undefined;
};

describe('spawnPtySession 续上与缺失', () => {
  let fixture: Awaited<ReturnType<typeof openFixture>>;

  beforeEach(async () => {
    fixture = await openFixture('empty');
    mocks.db = fixture.db;
    mocks.emit.mockReset();
    mocks.startSession.mockReset();
    mocks.hadTurn = false;
    fixture.sqlite.exec(`
      INSERT INTO projects (id, name, path) VALUES ('project-1', 'Project', '/repo');
      INSERT INTO sessions (id, project_id, provider, runtime, config)
        VALUES ('fresh', 'project-1', 'codex', 'pty',
                '{"version":"1","type":"pty","agentDisplayName":"hi","initialPrompt":"hi"}');
      INSERT INTO sessions (id, project_id, provider, runtime, config, provider_session_id)
        VALUES ('started', 'project-1', 'codex', 'pty',
                '{"version":"1","type":"pty","agentDisplayName":"hi2","initialPrompt":"hi2"}', 'started');
      INSERT INTO sessions (id, project_id, provider, runtime, config, provider_session_id)
        VALUES ('dangling', 'project-1', 'codex', 'pty',
                '{"version":"1","type":"pty","agentDisplayName":"lost","initialPrompt":"lost"}',
                '00000000-0000-4000-8000-000000000369');
    `);
  });

  afterEach(() => {
    fixture.close();
    mocks.db = undefined;
  });

  it('恢复既有会话时失败,不动它原来的 provider_session_id', async () => {
    mocks.startSession.mockRejectedValueOnce(new Error('boom'));

    await expect(spawnPtySession('project-1', 'started')).rejects.toThrow('boom');

    // 退的只该是**这次**认领的那笔;别人的账不能碰,否则会把一条真起来过的会话
    // 降级成「首次启动」,resume 语义就丢了。
    expect(providerSessionIdOf(fixture, 'started')).toBe('started');
    expect(providerSessionStateOf(fixture, 'started')).toBeUndefined();
  });

  it('provider 会话精确缺失时持久标记,保留原 id;再次启动会重新确认记录,仍缺失就仍标记缺失', async () => {
    const missing = Object.assign(
      new Error('no rollout found for thread id 00000000-0000-4000-8000-000000000369'),
      { code: -32600 }
    );
    mocks.startSession.mockRejectedValueOnce(missing).mockRejectedValueOnce(missing);

    await expect(spawnPtySession('project-1', 'dangling')).resolves.toBe(false);
    expect(providerSessionIdOf(fixture, 'dangling')).toBe('00000000-0000-4000-8000-000000000369');
    expect(providerSessionStateOf(fixture, 'dangling')).toBe('missing');
    expect(mocks.emit).toHaveBeenCalledWith(
      expect.anything(),
      expect.objectContaining({
        sessionId: 'dangling',
        changes: { providerSessionState: 'missing' },
      })
    );
    expect(mocks.startSession).toHaveBeenCalledTimes(1);

    // Whether to try again is session-life's call (an explicit retry, or new input checking whether the record is
    // back); a start that is made resumes the same id and, still missing, stays marked.
    await expect(spawnPtySession('project-1', 'dangling')).resolves.toBe(false);
    expect(mocks.startSession).toHaveBeenCalledTimes(2);
    expect(providerSessionIdOf(fixture, 'dangling')).toBe('00000000-0000-4000-8000-000000000369');
    expect(providerSessionStateOf(fixture, 'dangling')).toBe('missing');

    // The record is back (copied back, or carried over): the start resumes the same id and the mark goes.
    await expect(spawnPtySession('project-1', 'dangling')).resolves.toBe(true);
    expect(providerSessionIdOf(fixture, 'dangling')).toBe('00000000-0000-4000-8000-000000000369');
    expect(providerSessionStateOf(fixture, 'dangling')).toBeUndefined();
  });

  describe('the record of a resume', () => {
    let root: string;
    beforeEach(async () => {
      root = await mkdtemp(join(tmpdir(), 'claim-'));
      vi.stubEnv('GUGU_HOME', root);
      vi.stubEnv('HOME', root);
      vi.stubEnv('CLAUDE_CONFIG_DIR', join(root, 'claude'));
      fixture.sqlite.exec(`UPDATE sessions SET provider = 'claude', config = json_remove(config, '$.initialPrompt') WHERE id = 'started'`);
    });
    afterEach(async () => {
      vi.unstubAllEnvs();
      await rm(root, { recursive: true, force: true });
    });

    it.each(['moved', 'compressed'])('marks a resume missing when its live record was %s', async archive => {
      const id = '00000000-0000-4000-8000-000000000369';
      vi.stubEnv('CODEX_HOME', join(root, 'codex'));
      const rollout = (folder: string) => join(root, 'codex', folder, `rollout-2026-01-01T00-00-00-${id}.jsonl`);
      const write = async (path: string) => {
        await mkdir(dirname(path), { recursive: true });
        const line = `${JSON.stringify({ type: 'session_meta', payload: { id } })}\n`;
        await writeFile(path, path.endsWith('.zst') ? zstdCompressSync(line) : line);
      };
      await write(rollout('sessions/2026/01/01'));
      await markLostRecord('dangling', id);
      expect(providerSessionStateOf(fixture, 'dangling')).toBeUndefined();

      await rm(rollout('sessions/2026/01/01'));
      await write(archive === 'moved' ? rollout('archived_sessions') : `${rollout('sessions/2026/01/01')}.zst`);
      await markLostRecord('dangling', id);
      expect(providerSessionStateOf(fixture, 'dangling')).toBe('missing');
      expect(providerSessionIdOf(fixture, 'dangling')).toBe(id);
    });

    it('marks a deleted record only for the engine session that actually exited', async () => {
      mocks.hadTurn = true;
      await markLostRecord('started', 'previous');
      expect(providerSessionStateOf(fixture, 'started')).toBeUndefined();
      await markLostRecord('started', 'started');
      expect(providerSessionStateOf(fixture, 'started')).toBe('missing');
      await spawnPtySession('project-1', 'started');
      expect(providerSessionStateOf(fixture, 'started')).toBeUndefined();
      await markLostRecord('started', 'started');
      expect(providerSessionStateOf(fixture, 'started')).toBe('missing');
    });

    it('does not call a harness with no record file of its own missing', async () => {
      fixture.sqlite.exec(`UPDATE sessions SET provider = 'hermes' WHERE id = 'started'`);
      await markLostRecord('started', 'started');
      expect(providerSessionStateOf(fixture, 'started')).toBeUndefined();
    });

    // Root reads every folder, whatever its mode.
    it.skipIf(process.getuid?.() === 0)('resumes, and does not call it missing, when a folder its record may be in cannot be read', async () => {
      const folder = join(root, 'claude', 'projects', '-repo');
      await mkdir(folder, { recursive: true });
      await chmod(folder, 0o000);
      await spawnPtySession('project-1', 'started');
      expect(mocks.startSession.mock.calls.at(-1)?.slice(2, 4)).toEqual([true, undefined]);
      await markLostRecord('started', 'started');
      expect(providerSessionStateOf(fixture, 'started')).toBeUndefined();
    });
  });
});
