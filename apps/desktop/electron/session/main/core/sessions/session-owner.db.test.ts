import { openFixture } from '@tooling/utils/db';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { AppDb } from '@main/db/client';

/** A session belongs to one account: another account signed in on this computer neither lists nor opens it. */
const mocks = vi.hoisted(() => ({ db: undefined as AppDb | undefined, account: null as string | null }));
vi.mock('@main/db/client', () => ({
  get db() {
    if (!mocks.db) throw new Error('Test database not initialized');
    return mocks.db;
  },
}));
vi.mock('../apps/account-token', () => ({ currentAccountUserId: () => mocks.account }));

const { getAccountSessions } = await import('./getSessions');
const { getSessionsForProject } = await import('./getSessionsForProject');
const {
  backfillSessionOwners, claimSessionForAccount, ownerForNewSession, SessionOfAnotherAccountError,
} = await import('./session-owner');
const {
  accountSessionsSql, onAccountSessions, otherAccountSessionIds, requireAccountSession, shownSessionIds,
} = await import('./account-sessions');

let fixture: Awaited<ReturnType<typeof openFixture>>;
const ownerOf = (id: string) =>
  (fixture.sqlite.prepare('SELECT owner_user_id AS owner FROM sessions WHERE id = ?').get(id) as { owner: string | null }).owner;
const ids = (rows: Array<{ id: string }>) => rows.map(row => row.id).sort();

beforeEach(async () => {
  fixture = await openFixture('empty');
  mocks.db = fixture.db;
  fixture.sqlite.exec(`
    INSERT INTO projects (id, name, path) VALUES ('p', 'P', '/p');
  `);
  const insert = fixture.sqlite.prepare(`INSERT INTO sessions (id, project_id, runtime, provider, owner_user_id, config) VALUES (?, 'p', 'acp', 'claude', ?, ?)`);
  for (const [id, owner] of [['of-a', 'alice'], ['of-b', 'bob'], ['unknown', null]] as const) {
    insert.run(id, owner, JSON.stringify({ version: '1', type: 'acp', agentDisplayName: id }));
  }
});
afterEach(() => {
  fixture.close();
  mocks.db = undefined;
  mocks.account = null;
});

describe('session ownership', () => {
  it('lists only the sessions the viewer is shown, and those no account holds yet', async () => {
    const alice = { accountUserId: 'alice' }, bob = { accountUserId: 'bob' }, nobody = { accountUserId: null };
    expect(ids(await getSessionsForProject(alice, 'p'))).toEqual(['of-a', 'unknown']);
    expect(ids(await getAccountSessions(alice))).toEqual(['of-a', 'unknown']);
    expect(ids(await getSessionsForProject(bob, 'p'))).toEqual(['of-b', 'unknown']);
    expect(ids(await getSessionsForProject(nobody, 'p'))).toEqual(['unknown']);
    expect([...shownSessionIds(bob)].sort()).toEqual(['of-b', 'unknown']);
    expect([...otherAccountSessionIds(bob, ['of-a', 'of-b', 'unknown', 'missing'])]).toEqual(['of-a']);
  });

  it('refuses another account’s session by id, and lets its own, an unclaimed and a missing one through', () => {
    const bob = { accountUserId: 'bob' };
    expect(() => requireAccountSession(bob, 'of-a')).toThrow(SessionOfAnotherAccountError);
    for (const id of ['of-b', 'unknown', 'missing']) expect(() => requireAccountSession(bob, id)).not.toThrow();
    mocks.account = 'bob';
    const opened: string[] = [];
    const open = onAccountSessions((id: string) => [id], (id: string) => { opened.push(id); return id; });
    expect(() => open('of-a')).toThrow(SessionOfAnotherAccountError);
    expect(open('of-b')).toBe('of-b');
    expect(opened).toEqual(['of-b']);
  });

  it('gives raw SQL the same table', () => {
    const shown = accountSessionsSql({ accountUserId: 'alice' });
    const rows = fixture.sqlite.prepare(`WITH ${shown.sql} SELECT id FROM account_sessions ORDER BY id`).all(...shown.params) as Array<{ id: string }>;
    expect(rows.map((row) => row.id)).toEqual(['of-a', 'unknown']);
  });

  it('claims a session no account holds once, and refuses another account’s', () => {
    claimSessionForAccount('unknown', 'bob');
    expect(ownerOf('unknown')).toBe('bob');
    expect(() => claimSessionForAccount('unknown', 'alice')).toThrow(SessionOfAnotherAccountError);
    expect(() => claimSessionForAccount('of-a', 'bob')).toThrow(SessionOfAnotherAccountError);
    expect(ownerOf('of-a')).toBe('alice');
    claimSessionForAccount('of-a', 'alice');
    expect(() => claimSessionForAccount('missing', 'alice')).toThrow('does not exist');
  });

  it('backfills only sessions without an owner', () => {
    expect(backfillSessionOwners(new Map([['unknown', 'alice'], ['of-b', 'alice']]))).toBe(1);
    expect(ownerOf('unknown')).toBe('alice');
    expect(ownerOf('of-b')).toBe('bob');
  });

  it('writes a new session under its parent’s owner, else the signed-in account', () => {
    mocks.account = 'bob';
    expect(ownerForNewSession('of-a')).toBe('alice');
    expect(ownerForNewSession('unknown')).toBe('bob');
    expect(ownerForNewSession()).toBe('bob');
  });
});
