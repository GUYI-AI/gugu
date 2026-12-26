import { openFixture } from '@tooling/utils/db';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { AppDb } from '@main/db/client';
import { sessionChangedChannel } from '@shared/core/sessions/sessionEvents';

const mocks = vi.hoisted(() => ({
  db: undefined as AppDb | undefined,
  emit: vi.fn(),
  renamed: vi.fn(),
}));

vi.mock('@main/db/client', () => ({
  get db() {
    if (!mocks.db) throw new Error('Test database not initialized');
    return mocks.db;
  },
}));

vi.mock('@main/lib/events', () => ({
  events: { emit: mocks.emit },
}));

vi.mock('./session-events', () => ({
  sessionEvents: { _emit: mocks.renamed },
}));

const renameBound = vi.fn(async (_sessionId: string, _agentUserId: string, _name: string) => {});

import { adoptLegacySessionNames, applyGeneratedTitle, applyHarnessTitle, renameSession, sessionTitleIsFallback } from './renameSession';
import { loadSessionNames, setSessionNameOwner, setSessionNamer, sessionName } from './session-name';
import { sessionAgentDisplayName } from './agent-display-name';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createAgent, listAgents, removeAgents, updateAgent, writeAgentName } from '@gugu/core/local/state/agents';

// One name per task (session-name.ts). A person's rename always applies; an automatic name (the harness's
// own title or gugu's generated one) only replaces the engine default, so the first one wins once.
describe('task name renames', () => {
  let fixture: Awaited<ReturnType<typeof openFixture>>;

  const configOf = (id: string) => JSON.parse((fixture.sqlite.prepare('SELECT config FROM sessions WHERE id = ?').get(id) as { config: string }).config);
  const nameOf = (id: string) => configOf(id).agentDisplayName as string;

  beforeEach(async () => {
    fixture = await openFixture('empty');
    mocks.db = fixture.db;
    mocks.emit.mockReset();
    mocks.renamed.mockReset();
    renameBound.mockClear();
    setSessionNamer({ defaultName: async () => 'unused', renameBound });
    fixture.sqlite.exec(`
      INSERT INTO projects (id, name, path) VALUES ('project-1', 'Project', '/repo');
      INSERT INTO sessions (id, project_id, provider, runtime, config)
        VALUES ('default', 'project-1', 'claude', 'acp',
                '{"version":"1","type":"acp","agentDisplayName":"Claude 2","firstUtterance":"In one sentence, without reading any files, what is gugu?"}');
      INSERT INTO sessions (id, project_id, provider, runtime, config)
        VALUES ('named', 'project-1', 'codex', 'pty',
                '{"version":"1","type":"pty","agentDisplayName":"Reviewer"}');
    `);
  });

  afterEach(() => {
    setSessionNamer(null);
    fixture.close();
    mocks.db = undefined;
  });

  it('an automatic name replaces the engine default once and is announced to search and the renderer', async () => {
    expect(sessionTitleIsFallback('default').fallback).toBe(true);
    expect(await applyHarnessTitle('default', 'Explain gugu briefly')).toBe(true);
    expect(nameOf('default')).toBe('Explain gugu briefly');
    expect(mocks.renamed).toHaveBeenCalledWith('session:renamed', 'default', 'project-1', 'Explain gugu briefly');
    expect(mocks.emit).toHaveBeenCalledWith(sessionChangedChannel, {
      sessionId: 'default', projectId: 'project-1', changes: { title: 'Explain gugu briefly' },
    });
    // The first automatic name wins: neither the harness nor gugu renames it again.
    expect(sessionTitleIsFallback('default').fallback).toBe(false);
    expect(await applyHarnessTitle('default', 'Something else')).toBe(false);
    expect(await applyGeneratedTitle('default', 'Generated')).toBe(false);
    expect(nameOf('default')).toBe('Explain gugu briefly');
  });

  it('an automatic name never overrides a chosen name; a person can always rename', async () => {
    expect(await applyHarnessTitle('named', 'Harness idea')).toBe(false);
    expect(await applyGeneratedTitle('named', 'Generated idea')).toBe(false);
    await renameSession('named', '  Lead   reviewer ');
    expect(nameOf('named')).toBe('Lead reviewer');
    await renameSession('default', 'Pinned');
    expect(await applyGeneratedTitle('default', 'Generated')).toBe(false);
    expect(nameOf('default')).toBe('Pinned');
  });

  it('a name given now is capped at 40 characters, a typed one and a harness title alike', async () => {
    await renameSession('named', '名'.repeat(45));
    expect(nameOf('named')).toBe('名'.repeat(40));
    expect(await applyHarnessTitle('default', 'x'.repeat(45))).toBe(true);
    expect(nameOf('default')).toBe('x'.repeat(40));
  });

  it('a "name" that only echoes the first prompt, or repeats the current one, writes nothing', async () => {
    expect(await applyHarnessTitle('default', 'In one sentence, without reading any files, what is gugu?')).toBe(false);
    expect(await applyHarnessTitle('default', '<gugu_delivery from="x">hi')).toBe(false);
    expect(await applyHarnessTitle('default', 'Claude 2')).toBe(false);
    expect(nameOf('default')).toBe('Claude 2');
    expect(mocks.emit).not.toHaveBeenCalled();
  });

  it('a blank automatic title is no name; a blank or unknown rename fails loudly', async () => {
    expect(await applyHarnessTitle('default', '   ')).toBe(false);
    await expect(renameSession('default', '  ')).rejects.toThrow(/empty name/);
    await expect(renameSession('missing', 'X')).rejects.toThrow(/not found/);
  });

  it('renaming a bound session renames its identity on the host; the row follows the roster', async () => {
    const env = { GUGU_HOME: await mkdtemp(join(tmpdir(), 'rename-bound-')) };
    await loadSessionNames(env);
    try {
      await createAgent({ name: 'Codex 7', agent_type: 'codex', path: '/w', prompt: '', gugu_user_id: 'agent-7' }, env);
      await updateAgent({ guguUserId: 'agent-7' }, { cache: { emdash_session_id: 'named', sessionpage_owner_user_id: 'owner' } }, env);
      await setSessionNameOwner('owner', env);
      await renameSession('named', 'Parser');
      expect(renameBound).toHaveBeenCalledWith('named', 'agent-7', 'Parser', 'manual');
      expect(configOf('named')).toMatchObject({ agentDisplayName: 'Codex 7', agentUserId: 'agent-7' });
    } finally {
      await rm(env.GUGU_HOME, { recursive: true, force: true });
      await setSessionNameOwner(null, env); // an empty roster: no binding leaks into the next test
    }
  });

  it('one name at a time: the row follows its identity, signed out the identity still names the task, unbinding keeps its last name', async () => {
    const env = { GUGU_HOME: await mkdtemp(join(tmpdir(), 'bind-unbind-')) };
    await loadSessionNames(env);
    const rowName = () => sessionName(fixture.sqlite.prepare('SELECT id, config FROM sessions WHERE id = ?').all('named').map((row) => {
      const { id, config } = row as { id: string; config: string };
      return { id, config: JSON.parse(config) };
    })[0]!);
    try {
      await setSessionNameOwner('owner', env);
      expect(nameOf('named')).toBe('Reviewer');
      await createAgent({ name: 'Reviewer', agent_type: 'codex', path: '/w', prompt: '', gugu_user_id: 'agent-7' }, env);
      await updateAgent({ guguUserId: 'agent-7' }, { cache: { emdash_session_id: 'named', sessionpage_owner_user_id: 'owner' } }, env);
      expect(configOf('named')).toMatchObject({ agentDisplayName: 'Reviewer', agentUserId: 'agent-7' });
      await writeAgentName('agent-7', 'Release captain', 'cloud', env);
      expect(nameOf('named')).toBe('Release captain');

      // Signed out, or another account signed in: the task keeps its identity's name.
      await setSessionNameOwner(null, env);
      expect(rowName()).toBe('Release captain');
      await setSessionNameOwner('someone-else', env);
      expect(rowName()).toBe('Release captain');

      // An archived task keeps its identity, so the identity still names it.
      await updateAgent({ guguUserId: 'agent-7' }, { status: 'archived' }, env);
      expect(configOf('named').agentUserId).toBe('agent-7');
      expect(rowName()).toBe('Release captain');

      // Removing the identity unbinds it: the row keeps its last name, which a new identity is named by.
      await removeAgents((agent) => agent.gugu_user_id === 'agent-7', env);
      expect(nameOf('named')).toBe('Release captain');
      expect(configOf('named')).not.toHaveProperty('agentUserId');
      expect(rowName()).toBe('Release captain');
    } finally {
      await rm(env.GUGU_HOME, { recursive: true, force: true });
      await setSessionNameOwner(null, env); // an empty roster: no binding leaks into the next test
    }
  });

  it('a binding never writes over a config this version cannot read', async () => {
    const env = { GUGU_HOME: await mkdtemp(join(tmpdir(), 'unreadable-')) };
    const stored = '{"version":"99","type":"acp","model":"later"}';
    fixture.sqlite.prepare("UPDATE sessions SET config = ? WHERE id = 'named'").run(stored);
    await loadSessionNames(env);
    try {
      await createAgent({ name: 'Codex 7', agent_type: 'codex', path: '/w', prompt: '', gugu_user_id: 'agent-7' }, env);
      await updateAgent({ guguUserId: 'agent-7' }, { cache: { emdash_session_id: 'named', sessionpage_owner_user_id: 'owner' } }, env);
      expect(fixture.sqlite.prepare("SELECT config FROM sessions WHERE id = 'named'").get()).toEqual({ config: stored });
      expect(mocks.renamed).toHaveBeenCalledWith('session:renamed', 'named', 'project-1', 'Codex 7');
    } finally {
      await rm(env.GUGU_HOME, { recursive: true, force: true });
      await setSessionNameOwner(null, env);
    }
  });

  it('boot writes onto the row what was bound before the row kept it', async () => {
    const env = { GUGU_HOME: await mkdtemp(join(tmpdir(), 'boot-bound-')) };
    try {
      await createAgent({ name: 'Codex 7', agent_type: 'codex', path: '/w', prompt: '', gugu_user_id: 'agent-7' }, env);
      await updateAgent({ guguUserId: 'agent-7' }, { cache: { emdash_session_id: 'named', sessionpage_owner_user_id: 'owner' } }, env);
      await loadSessionNames(env);
      expect(configOf('named')).toMatchObject({ agentDisplayName: 'Codex 7', agentUserId: 'agent-7' });
      expect(await sessionAgentDisplayName('named')).toBe('Codex 7');
    } finally {
      await rm(env.GUGU_HOME, { recursive: true, force: true });
      await setSessionNameOwner(null, env);
    }
  });

  // 12-20 (gugu#6051's run): the same profile restarted with another GUGU_HOME, so a bound session's roster record was not
  // there. Its row still names it; a start gets no name to mint under, so no second identity is made.
  it('a session whose identity is in another Gugu home keeps its name, and a start gets none to mint under', async () => {
    fixture.sqlite.exec(`INSERT INTO sessions (id, project_id, provider, runtime, config)
      VALUES ('elsewhere', 'project-1', 'codex', 'acp', '{"version":"1","type":"acp","agentDisplayName":"Codex 1","agentUserId":"agent-1"}')`);
    expect(sessionName({ id: 'elsewhere', config: configOf('elsewhere') })).toBe('Codex 1');
    expect(await sessionAgentDisplayName('elsewhere')).toBeUndefined();
  });

  it('a row bound before it kept its name goes by its id and is not renamed here; a start gets no name', async () => {
    fixture.sqlite.exec(`INSERT INTO sessions (id, project_id, provider, runtime, config)
      VALUES ('bound-before', 'project-1', 'codex', 'acp', '{"version":"1","type":"acp"}')`);
    expect(sessionName({ id: 'bound-before', config: {} })).toBe('Session bound-be');
    expect(await sessionAgentDisplayName('bound-before')).toBeUndefined();
    await expect(renameSession('bound-before', 'X')).rejects.toThrow(/^session_outside_home/);
  });

  it('after the upgrade, a default-named identity takes its task\'s old title once; a chosen name, an unbound task and a non-title stay', async () => {
    const env = { GUGU_HOME: await mkdtemp(join(tmpdir(), 'legacy-names-')) };
    await loadSessionNames(env);
    const long = `${'长'.repeat(60)} ${'x'.repeat(60)}`;
    // The legacy `title` column is what 0043 left: the name each task showed before the upgrade.
    fixture.sqlite.exec(`
      INSERT INTO sessions (id, project_id, provider, runtime, title, config) VALUES
        ('renamed', 'project-1', 'claude', 'acp', '修登录页', '{"version":"1","type":"acp","agentDisplayName":"修登录页"}'),
        ('chosen', 'project-1', 'claude', 'acp', 'Old title', '{"version":"1","type":"acp","agentDisplayName":"Old title"}'),
        ('long', 'project-1', 'codex', 'pty', '${long}', '{"version":"1","type":"pty","agentDisplayName":"${long}"}'),
        ('unbound', 'project-1', 'claude', 'acp', 'Never bound', '{"version":"1","type":"acp","agentDisplayName":"Never bound"}'),
        ('blank', 'project-1', 'claude', 'acp', 'claude', '{"version":"1","type":"acp","agentDisplayName":"claude"}'),
        ('serial', 'project-1', 'claude', 'acp', 'Claude 4', '{"version":"1","type":"acp","agentDisplayName":"Claude 4"}');
    `);
    const bind = async (sessionId: string, agentUserId: string, name: string, agentType = 'claude') => {
      await createAgent({ name, agent_type: agentType, path: '/w', prompt: '', gugu_user_id: agentUserId }, env);
      await updateAgent({ guguUserId: agentUserId }, { cache: { emdash_session_id: sessionId, sessionpage_owner_user_id: 'owner' } }, env);
    };
    // The host's rename writes the roster (pending, then published); the projection follows it.
    const renameOnRoster = vi.fn(async (_sessionId: string, agentUserId: string, name: string) => {
      await writeAgentName(agentUserId, name, 'local', env);
    });
    setSessionNamer({ defaultName: async () => 'unused', renameBound: renameOnRoster });
    try {
      await bind('renamed', 'agent-a', 'Claude 127');
      await bind('chosen', 'agent-b', 'Release captain');
      await bind('long', 'agent-c', 'Codex 12', 'codex');
      await bind('blank', 'agent-d', 'Claude 3');
      await bind('serial', 'agent-e', 'Claude 9');
      await setSessionNameOwner('owner', env);

      expect(await adoptLegacySessionNames()).toBe(2);
      expect(renameOnRoster.mock.calls).toEqual([
        ['renamed', 'agent-a', '修登录页', 'auto'],
        ['long', 'agent-c', long.slice(0, 100), 'auto'],
      ]);
      const names = Object.fromEntries((await listAgents(env)).map((agent) => [agent.gugu_user_id, agent.name]));
      expect(names).toMatchObject({
        'agent-a': '修登录页', 'agent-b': 'Release captain', 'agent-c': long.slice(0, 100), 'agent-d': 'Claude 3', 'agent-e': 'Claude 9',
      });
      expect(nameOf('unbound')).toBe('Never bound');

      // Once: the renamed identities are no longer defaults, so the next start changes nothing.
      renameOnRoster.mockClear();
      expect(await adoptLegacySessionNames()).toBe(0);
      expect(renameOnRoster).not.toHaveBeenCalled();
    } finally {
      await rm(env.GUGU_HOME, { recursive: true, force: true });
      await setSessionNameOwner(null, env); // an empty roster: no binding leaks into the next test
    }
  });
});
