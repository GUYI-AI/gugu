import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { openFixture } from '@tooling/utils/db';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { AppDb } from '@main/db/client';

const mocks = vi.hoisted(() => ({ db: undefined as AppDb | undefined, error: vi.fn() }));

vi.mock('@main/db/client', () => ({
  get db() {
    if (!mocks.db) throw new Error('Test database not initialized');
    return mocks.db;
  },
}));
vi.mock('@main/lib/logger', async (original) => {
  const real = await original<typeof import('@main/lib/logger')>();
  return { ...real, log: { ...real.log, error: mocks.error } };
});

import { noopLogger } from '@gugu/session-shared/logger';
import type { Gen, StageName, StageOut } from '@gugu/core/local/session-life/types';
import { createAgent, listAgents, updateAgent } from '@gugu/core/local/state/agents';
import type { LegAdapter } from './session-life-adapter';
import { SessionLife } from './session-life';
import { lifeStore } from './session-pending';
import { getListedSessions, getSessions } from './getSessions';
import { getSessionsForProject } from './getSessionsForProject';
import { allSessionRows, listedSessionRows, projectSessionRows } from './session-row-readers';
import { assertSessionInHome, loadSessionNames, reportSessionsOutsideHome, sessionName } from './session-name';

/**
 * @@@session-outside-home - the profile's session database outlives a change of GUGU_HOME, where the roster names the
 * bound sessions. 12-20 (gugu#6051's run): the desktop restarted the same profile with the default home, the account's
 * first session had no record there, and that one row took down the session list and the start of every new agent.
 */
describe('a session this Gugu home cannot name', () => {
  let fixture: Awaited<ReturnType<typeof openFixture>>;
  let home: string, other: string;

  beforeEach(async () => {
    fixture = await openFixture('empty');
    mocks.db = fixture.db;
    mocks.error.mockReset();
    home = await mkdtemp(join(tmpdir(), 'outside-home-'));
    other = await mkdtemp(join(tmpdir(), 'outside-home-other-'));
    // Both sessions are bound (binding cleared their own name); each identity's record is in the home it was made in.
    fixture.sqlite.exec(`
      INSERT INTO projects (id, name, path) VALUES ('project-1', 'Project', '/repo');
      INSERT INTO sessions (id, project_id, provider, runtime, config)
        VALUES ('here', 'project-1', 'codex', 'acp', '{"version":"1","type":"acp"}');
      INSERT INTO sessions (id, project_id, provider, runtime, config)
        VALUES ('elsewhere', 'project-1', 'codex', 'acp', '{"version":"1","type":"acp"}');
    `);
    const bind = async (env: NodeJS.ProcessEnv, sessionId: string, name: string) => {
      await createAgent({ name, agent_type: 'codex', path: '/w', prompt: '', gugu_user_id: `agent-${sessionId}` }, env);
      await updateAgent({ guguUserId: `agent-${sessionId}` }, { cache: { emdash_session_id: sessionId, sessionpage_owner_user_id: 'owner' } }, env);
    };
    await bind({ GUGU_HOME: home }, 'here', 'Codex 2');
    await bind({ GUGU_HOME: other }, 'elsewhere', 'Codex 1');
    await loadSessionNames({ GUGU_HOME: home });
  });

  afterEach(async () => {
    await loadSessionNames({ GUGU_HOME: await mkdtemp(join(tmpdir(), 'outside-home-empty-')) });
    await rm(home, { recursive: true, force: true });
    await rm(other, { recursive: true, force: true });
    fixture.close();
  });

  it('is left out of every list, and the other sessions load', async () => {
    expect((await getSessionsForProject('project-1')).map((session) => [session.id, session.title])).toEqual([['here', 'Codex 2']]);
    expect(listedSessionRows(await allSessionRows()).map(({ row, name }) => [row.id, name])).toEqual([['here', 'Codex 2']]);
  });

  it('is still found by every lifecycle reader, so it is stopped and reloaded by id', async () => {
    // The lifecycle reads carry no name: a running session this home cannot name is still managed.
    expect((await getSessions()).map((session) => session.id).sort()).toEqual(['elsewhere', 'here']);
    expect((await getSessions()).find((session) => session.id === 'elsewhere')).not.toHaveProperty('title');
    // The rows stop and reload by id resolve their target in (session-orchestration, transport stop).
    expect((await allSessionRows()).map((row) => row.id).sort()).toEqual(['elsewhere', 'here']);
    expect((await projectSessionRows('project-1')).map((row) => row.id).sort()).toEqual(['elsewhere', 'here']);
    // The sidebar's own list leaves it out.
    expect((await getListedSessions({ includeArchived: true })).map((session) => session.id)).toEqual(['here']);
  });

  it('is not renamed or rewritten, and boot names it once with the home it was looked for in', async () => {
    expect(await reportSessionsOutsideHome({ GUGU_HOME: home })).toEqual(['elsewhere']);
    expect(mocks.error).toHaveBeenCalledTimes(1);
    expect(mocks.error.mock.calls[0]![1]).toEqual({ guguHome: home, sessionIds: ['elsewhere'] });
    const row = fixture.sqlite.prepare("SELECT config FROM sessions WHERE id = 'elsewhere'").get() as { config: string };
    expect(JSON.parse(row.config)).toEqual({ version: '1', type: 'acp' });
    // A reader of that one session still fails loudly.
    expect(() => sessionName({ id: 'elsewhere', config: {} })).toThrow('Session elsewhere has no name');
  });

  // 12-20 lifecycle run (gugu#6055 a22ea4ba): a delivery to it was queued, woke it into identity and failed there,
  // "reached provisioning without a name", retried for ever. Provisioning it would mint a second identity for Codex 1.
  it('is never started or queued: refused with session_outside_home before identity, and no identity is made', async () => {
    const ran: StageName[] = [];
    const life = new SessionLife({ logger: noopLogger, sessions: () => ['here', 'elsewhere'], store: () => lifeStore,
      adapter: () => ({ leg: 'acp', timing: 'next-tool-call',
        async run<K extends StageName>(at: K, _have: unknown, ctx: { gen: Gen }): Promise<StageOut[K]> {
          ran.push(at);
          return (at === 'identity' ? { kind: 'bound', agentUserId: 'agent-here' }
            : at === 'channel' ? { gen: ctx.gen, timing: 'next-tool-call', nativeSession: null }
              : { at, gen: ctx.gen }) as StageOut[K];
        },
        dispatch: async () => ({ result: 'accepted', nativeReceiptId: 'native' }),
        teardown: async () => {}, onExit: () => () => {}, onAgent: () => () => {}, onStartStep: () => () => {} } satisfies LegAdapter),
      forks: () => [], allForks: () => [], parentOf: () => null, ownedBy: async () => true,
      markRead: async () => {}, letGo: async () => {}, reportFailure: async () => {}, publish: () => {}, removed: () => {}, failed: vi.fn(), refuseOutsideHome: assertSessionInHome, now: Date.now });
    await life.signIn('owner');
    const rosters = async () => [await listAgents({ GUGU_HOME: home }), await listAgents({ GUGU_HOME: other })];
    const before = await rosters();

    expect(() => assertSessionInHome('elsewhere')).toThrow(expect.objectContaining({ code: 'session_outside_home', sessionId: 'elsewhere' }));
    expect(() => life.start('elsewhere')).toThrow(expect.objectContaining({ code: 'session_outside_home' }));
    expect(() => life.startIfNeverHeld('elsewhere')).toThrow(expect.objectContaining({ code: 'session_outside_home' }));
    expect(() => life.enqueue({ sessionId: 'elsewhere', messageId: 'm1', text: 'hi', kind: 'ordinary' }))
      .toThrow(expect.objectContaining({ code: 'session_outside_home' }));
    await life.quiescent('elsewhere');
    expect(ran).toEqual([]);
    expect(fixture.sqlite.prepare("SELECT count(*) AS n FROM session_pending WHERE session_id = 'elsewhere'").get()).toEqual({ n: 0 });
    expect(await rosters()).toEqual(before);
    expect(JSON.parse((fixture.sqlite.prepare("SELECT config FROM sessions WHERE id = 'elsewhere'").get() as { config: string }).config))
      .toEqual({ version: '1', type: 'acp' });

    // The session this home names starts as before.
    life.start('here'); await life.quiescent('here');
    expect(ran).toContain('identity');
    await life.signOut();
  });

  it('comes back, named, when its home does', async () => {
    await loadSessionNames({ GUGU_HOME: other });
    expect((await getSessionsForProject('project-1')).map((session) => [session.id, session.title])).toEqual([['elsewhere', 'Codex 1']]);
  });
});
