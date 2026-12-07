import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { openFixture } from '@tooling/utils/db';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { AppDb } from '@main/db/client';
import { sessionChangedChannel } from '@shared/core/sessions/sessionEvents';

const mocks = vi.hoisted(() => ({
  db: undefined as AppDb | undefined,
  emit: vi.fn(),
  /** agent id → the chats it sits in. */
  seats: {} as Record<string, string[]>,
  rpc: vi.fn(),
}));

vi.mock('@main/db/client', () => ({
  get db() {
    if (!mocks.db) throw new Error('Test database not initialized');
    return mocks.db;
  },
}));
vi.mock('@main/lib/events', () => ({ events: { emit: mocks.emit } }));
// Each session's agent is `agent-<session id>`, except the one created without an identity.
vi.mock('@main/core/sessionpage/sessionpage-session-agent', () => ({
  localAgentForSession: async (sessionId: string, _env: unknown, owner: string) =>
    owner === 'owner-1' && sessionId !== 'no-agent' ? { gugu_user_id: `agent-${sessionId}` } : null,
}));
vi.mock('@gugu/core/cloud/bearerSupabaseClient', () => ({
  createBearerSupabaseClient: () => ({ rpc: mocks.rpc }),
}));

import { backfillProjectBirthChats } from './project-birth-backfill';

const ME = 'owner-1';
const account = { userId: ME, accessToken: 'token' };

describe('project birth chat backfill', () => {
  let fixture: Awaited<ReturnType<typeof openFixture>>;
  let home: string;
  const env = () => ({ GUGU_HOME: home }) as NodeJS.ProcessEnv;

  const configOf = (id: string) => {
    const row = fixture.sqlite.prepare('SELECT config FROM sessions WHERE id = ?').get(id) as { config: string };
    return JSON.parse(row.config) as Record<string, unknown>;
  };
  const writeMapping = (mapping: unknown) => writeFile(join(home, 'taskpage-project-groups.json'), JSON.stringify(mapping));

  beforeEach(async () => {
    home = await mkdtemp(join(tmpdir(), 'birth-backfill-'));
    fixture = await openFixture('empty');
    mocks.db = fixture.db;
    mocks.emit.mockReset();
    mocks.seats = { 'agent-old': ['group-a'], 'agent-left': [], 'agent-born-later': ['group-own'] };
    mocks.rpc.mockReset();
    mocks.rpc.mockImplementation(async (name: string, args: { p_as_user_id: string }) => {
      expect(name).toBe('list_my_chats_as');
      return { data: (mocks.seats[args.p_as_user_id] ?? []).map((chat_id) => ({ chat_id, kind: 'group' })), error: null };
    });
    const config = (extra: Record<string, unknown> = {}) => JSON.stringify({ version: '1', type: 'acp', agentDisplayName: 'Agent', ...extra });
    const insert = fixture.sqlite.prepare('INSERT INTO sessions (id, project_id, provider, runtime, config, parent_session_id) VALUES (?, ?, ?, ?, ?, ?)');
    fixture.sqlite.exec(`
      INSERT INTO projects (id, name, path) VALUES ('p-a', 'A', '/a'), ('p-left', 'Left', '/left'), ('p-none', 'None', '/none'), ('p-other', 'Other', '/other');
    `);
    insert.run('old', 'p-a', 'claude', 'acp', config(), null);
    insert.run('old-child', 'p-a', 'claude', 'acp', config(), 'old');
    insert.run('born-elsewhere', 'p-a', 'claude', 'acp', config({ birthChatId: 'group-own', birthJoinAnnounced: true }), null);
    insert.run('task-chat', 'p-a', 'claude', 'acp', config({ taskChatId: 'group-own' }), null);
    insert.run('left', 'p-left', 'claude', 'acp', config(), null);
    // Created plainly in the mapped project after the mapping stopped being written: its agent never joined the group.
    insert.run('born-later', 'p-a', 'claude', 'acp', config(), null);
    insert.run('no-agent', 'p-a', 'claude', 'acp', config(), null);
    insert.run('no-group', 'p-none', 'claude', 'acp', config(), null);
    insert.run('other-account', 'p-other', 'claude', 'acp', config(), null);
    await writeMapping({
      owners: { [ME]: { 'p-a': 'group-a', 'p-left': 'group-left' }, 'owner-2': { 'p-other': 'group-a' } },
      unowned: { 'p-other': 'group-a', 'p-none': 'group-a' },
    });
  });

  afterEach(async () => {
    fixture.close();
    mocks.db = undefined;
    await rm(home, { recursive: true, force: true });
  });

  it('gives an old root task the group of its project and announces the change to list readers', async () => {
    expect(await backfillProjectBirthChats(account, env())).toBe(1);
    expect(configOf('old')).toMatchObject({ birthChatId: 'group-a', birthJoinAnnounced: true, agentDisplayName: 'Agent' });
    expect(mocks.emit).toHaveBeenCalledTimes(1);
    expect(mocks.emit).toHaveBeenCalledWith(sessionChangedChannel, { sessionId: 'old', projectId: 'p-a', changes: { bornInChatId: 'group-a' } });
  });

  it('leaves children, tasks with a birth or task chat, agents not seated in the group, unmapped projects and other accounts alone', async () => {
    const before = Object.fromEntries(['old-child', 'born-elsewhere', 'task-chat', 'left', 'born-later', 'no-agent', 'no-group', 'other-account'].map((id) => [id, configOf(id)]));
    await backfillProjectBirthChats(account, env());
    for (const [id, config] of Object.entries(before)) expect(configOf(id)).toEqual(config);
  });

  it('changes nothing when run again', async () => {
    await backfillProjectBirthChats(account, env());
    const after = configOf('old');
    mocks.emit.mockReset();
    expect(await backfillProjectBirthChats(account, env())).toBe(0);
    expect(configOf('old')).toEqual(after);
    expect(mocks.emit).not.toHaveBeenCalled();
  });

  it('does nothing without a mapping file, and throws on an unreadable one', async () => {
    await rm(join(home, 'taskpage-project-groups.json'));
    expect(await backfillProjectBirthChats(account, env())).toBe(0);
    expect(mocks.rpc).not.toHaveBeenCalled();
    await writeFile(join(home, 'taskpage-project-groups.json'), '{not json');
    await expect(backfillProjectBirthChats(account, env())).rejects.toThrow(/unreadable/);
    expect(configOf('old').birthChatId).toBeUndefined();
  });

  it('writes nothing when membership cannot be read', async () => {
    mocks.rpc.mockResolvedValueOnce({ data: null, error: { message: 'JWT expired' } });
    await expect(backfillProjectBirthChats(account, env())).rejects.toThrow(/JWT expired/);
    expect(configOf('old').birthChatId).toBeUndefined();
  });
});
