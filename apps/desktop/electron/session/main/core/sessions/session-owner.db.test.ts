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

const { getSessions } = await import('./getSessions');
const { getSessionsForProject } = await import('./getSessionsForProject');
const {
  claimSessionForAccount, fillSessionOwner, ownerForNewSession, refusingOtherAccounts, SessionOfAnotherAccountError,
} = await import('./session-owner');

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
  it('lists only the signed-in account’s sessions, and those no account holds yet', async () => {
    mocks.account = 'alice';
    expect(ids(await getSessionsForProject('p'))).toEqual(['of-a', 'unknown']);
    expect(ids(await getSessions({ signedIn: true }))).toEqual(['of-a', 'unknown']);
    expect(ids(await getSessions())).toEqual(['of-a', 'of-b', 'unknown']);
    mocks.account = 'bob';
    expect(ids(await getSessionsForProject('p'))).toEqual(['of-b', 'unknown']);
    mocks.account = null;
    expect(ids(await getSessionsForProject('p'))).toEqual(['unknown']);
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

  it('fills an old session with its bound agent’s owner once, and never changes a recorded one', () => {
    fillSessionOwner('unknown', 'alice');
    fillSessionOwner('unknown', 'bob');
    fillSessionOwner('of-b', 'alice');
    expect([ownerOf('unknown'), ownerOf('of-b')]).toEqual(['alice', 'bob']);
  });

  it('refuses a client verb given another account’s session id, as an argument or a field of one', async () => {
    mocks.account = 'bob';
    const ran: unknown[][] = [];
    const sender = Symbol.for('emdash.rpc.senderHandler');
    const subscribe = Object.assign(() => { throw new Error('IPC only'); }, { [sender]: (id: number, input: { conversationId: string }) => ran.push([id, input]) });
    const verbs = refusingOtherAccounts({
      open: (projectId: string, sessionId: string) => ran.push([projectId, sessionId]),
      archive: (targets: Array<{ sessionId: string }>) => ran.push(targets),
      subscribe,
    });
    expect(() => verbs.open('p', 'of-a')).toThrow(SessionOfAnotherAccountError);
    expect(() => verbs.archive([{ sessionId: 'of-b' }, { sessionId: 'of-a' }])).toThrow(SessionOfAnotherAccountError);
    const viaIpc = (verbs.subscribe as unknown as Record<symbol, (id: number, input: { conversationId: string }) => unknown>)[sender];
    expect(() => viaIpc(7, { conversationId: 'of-a' })).toThrow(SessionOfAnotherAccountError);
    verbs.open('p', 'of-b');
    verbs.open('p', 'unknown');
    viaIpc(7, { conversationId: 'missing' });
    expect(ran).toEqual([['p', 'of-b'], ['p', 'unknown'], [7, { conversationId: 'missing' }]]);
  });

  it('writes a new session under its parent’s owner, else the signed-in account', () => {
    mocks.account = 'bob';
    expect(ownerForNewSession('of-a')).toBe('alice');
    expect(ownerForNewSession('unknown')).toBe('bob');
    expect(ownerForNewSession()).toBe('bob');
  });
});
