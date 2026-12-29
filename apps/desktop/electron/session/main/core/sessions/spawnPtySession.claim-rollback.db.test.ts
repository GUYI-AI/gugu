import { chmod, mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { zstdCompressSync } from 'node:zlib';
import { dirname, join } from 'node:path';
import { openFixture } from '@tooling/utils/db';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { AppDb } from '@main/db/client';

// 终端腿的 spawn(spawnPtySession,session-life 的 process 那一步)在起进程**之前**写 provider_session_id,那是挡并发重复 spawn 的幂等闸 —— 它记的是
// 「我认领了这次启动」,不是「已经启动成功」。启动失败却不退账,这条会话就永远停在
// 「已记账、从没真起来」:下一次打开按 isResuming 走,跳过 fresh 启动路径该做的准备,
// 从此打不开,而提示词明明还躺在 config 里。
//
// 真机上撞到过:codex 是 `#!/usr/bin/env node` 脚本,GUI 起的 app PATH 里没有 node,
// 一次启动失败就把四条会话变成砖,后续报错离真因两级远。

const mocks = vi.hoisted(() => ({
  db: undefined as AppDb | undefined,
  emit: vi.fn(),
  startSession: vi.fn(),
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
vi.mock('@main/lib/events', () => ({
  events: { emit: mocks.emit },
}));

import { markLostRecord, releaseUnreportedClaim, releaseUnusedClaim, spawnPtySession } from './hydrateSession';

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

describe('spawnPtySession 的启动认领', () => {
  let fixture: Awaited<ReturnType<typeof openFixture>>;

  beforeEach(async () => {
    fixture = await openFixture('empty');
    mocks.db = fixture.db;
    mocks.emit.mockReset();
    mocks.startSession.mockReset();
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

  it('第一次启动失败后退账,下一次仍是「首次启动」并带着初始提示词', async () => {
    mocks.startSession.mockRejectedValueOnce(new Error('codex app-server 起不来'));

    await expect(spawnPtySession('project-1', 'fresh')).rejects.toThrow(
      'codex app-server 起不来'
    );

    // 退账了 —— 否则这条会话就是砖。
    expect(providerSessionIdOf(fixture, 'fresh')).toBeNull();

    // 而且下一次真的按首次启动走:isResuming=false,且把提示词带下去。
    mocks.startSession.mockResolvedValueOnce(undefined);
    await spawnPtySession('project-1', 'fresh');
    const [, , isResuming, initialPrompt] = mocks.startSession.mock.calls.at(-1) ?? [];
    expect(isResuming).toBe(false);
    expect(initialPrompt).toBe('hi');
  });

  it('启动成功就保住认领(幂等闸不能因为这次修复失效)', async () => {
    mocks.startSession.mockResolvedValueOnce(undefined);

    await spawnPtySession('project-1', 'fresh');

    expect(providerSessionIdOf(fixture, 'fresh')).toBe('fresh');
  });

  // #5869 —— 认领与退账都必须**说出来**。渲染进程手里也留着一份 provider_session_id,而它正是
  // 「切到通用模式要续哪条 provider 会话」的入参来源;只写库不广播,渲染端就会一直是空的,
  // 于是切换时递出 null ⇒ runtime 走 session/new ⇒ 这条会话的历史被悄悄换掉。
  //
  // 双向:成功要广播**那个 id**,失败要广播**清空**。少任何一半,渲染端都会停在一句谎话上。
  it('认领与退账都广播给渲染端(双向)', async () => {
    const providerSessionIdChanges = () =>
      mocks.emit.mock.calls
        .map(([, payload]) => payload as { sessionId: string; changes: Record<string, unknown> })
        .filter((payload) => payload.sessionId === 'fresh' && 'providerSessionId' in payload.changes)
        .map((payload) => payload.changes.providerSessionId);

    mocks.startSession.mockResolvedValueOnce(undefined);
    await spawnPtySession('project-1', 'fresh');
    expect(providerSessionIdChanges()).toEqual(['fresh']);

    // 阳控:同一把尺子在退账那一侧也要动 —— 只测成功那半,回归时它照样全绿。
    mocks.emit.mockReset();
    fixture.sqlite.prepare('UPDATE sessions SET provider_session_id = NULL WHERE id = ?').run('fresh');
    mocks.startSession.mockRejectedValueOnce(new Error('boom'));
    await expect(spawnPtySession('project-1', 'fresh')).rejects.toThrow('boom');
    expect(providerSessionIdChanges()).toEqual(['fresh', null]);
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

  describe('an engine that ended before it was up for messages', () => {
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

    it('gives the claim back when nothing was said in it and no startup prompt went with it', async () => {
      await releaseUnusedClaim('started');
      expect(providerSessionIdOf(fixture, 'started')).toBeNull();
      await spawnPtySession('project-1', 'fresh');
      await releaseUnusedClaim('fresh');
      expect(providerSessionIdOf(fixture, 'fresh')).toBe('fresh');
      await releaseUnusedClaim('dangling');
      expect(providerSessionIdOf(fixture, 'dangling')).toBe('00000000-0000-4000-8000-000000000369');
    });

    it('keeps the conversation a person already typed in the terminal', async () => {
      const record = join(root, 'claude', 'projects', '-repo', 'started.jsonl');
      await mkdir(dirname(record), { recursive: true });
      await writeFile(record, `${JSON.stringify({ type: 'user', uuid: 'u1', sessionId: 'started', message: { role: 'user', content: 'typed early' } })}\n`);
      await releaseUnusedClaim('started');
      expect(providerSessionIdOf(fixture, 'started')).toBe('started');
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

    it('keeps the id of a harness whose records are in no file of their own', async () => {
      fixture.sqlite.exec(`UPDATE sessions SET provider = 'hermes' WHERE id = 'started'`);
      await releaseUnusedClaim('started');
      expect(providerSessionIdOf(fixture, 'started')).toBe('started');
    });

    it.each(['opencode', 'kilocode', 'mimocode'])('gives the claim back when %s ended before it reported a session, and the retry carries the startup prompt', async (provider) => {
      fixture.sqlite.exec(`UPDATE sessions SET provider = '${provider}' WHERE id = 'fresh'`);
      await spawnPtySession('project-1', 'fresh');
      await releaseUnreportedClaim('fresh');
      expect(providerSessionIdOf(fixture, 'fresh')).toBeNull();
      await spawnPtySession('project-1', 'fresh');
      expect(mocks.startSession.mock.calls.at(-1)?.slice(2, 4)).toEqual([false, 'hi']);
    });

    it('keeps the session OpenCode reported before it ended', async () => {
      fixture.sqlite.exec(`UPDATE sessions SET provider = 'opencode' WHERE id = 'fresh'`);
      await spawnPtySession('project-1', 'fresh');
      fixture.sqlite.exec(`UPDATE sessions SET provider_session_id = 'ses_1' WHERE id = 'fresh'`);
      await releaseUnreportedClaim('fresh');
      expect(providerSessionIdOf(fixture, 'fresh')).toBe('ses_1');
    });

    it('keeps the id of an engine that takes the one Gugu gives it', async () => {
      await releaseUnreportedClaim('started');
      expect(providerSessionIdOf(fixture, 'started')).toBe('started');
    });

    it('does not send the startup prompt of a session an earlier version left on its claim', async () => {
      // Whether that engine ran the prompt before it ended is not on record: doing the work twice is the worse guess.
      fixture.sqlite.exec(`UPDATE sessions SET provider = 'opencode', provider_session_id = 'fresh' WHERE id = 'fresh'`);
      await spawnPtySession('project-1', 'fresh');
      expect(mocks.startSession.mock.calls.at(-1)?.slice(2, 4)).toEqual([true, undefined]);
    });

    // Root reads every folder, whatever its mode.
    it.skipIf(process.getuid?.() === 0)('keeps the id when a folder its record may be in cannot be read', async () => {
      const folder = join(root, 'claude', 'projects', '-repo');
      await mkdir(folder, { recursive: true });
      await chmod(folder, 0o000);
      await releaseUnusedClaim('started');
      expect(providerSessionIdOf(fixture, 'started')).toBe('started');
    });
  });
});
