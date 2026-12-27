// Each Gugu account on this computer uses its own Claude sign-in: its process claims the one live config root before
// anything runs there (claude-auth-slot.ts @@@claude-slot-claim).
import { existsSync } from 'node:fs';
import { mkdir, mkdtemp, readdir, readFile, rm, utimes, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { activateClaudeAccount, claimClaudeSlot, claudeCredentialRoot, ownLiveRootForLogin, type ClaudeAuthSlotPaths } from './claude-auth-slot';
import { createClaudeCredentialStore } from './claude-credential-store';

vi.mock('@main/lib/logger', () => ({ log: { info: vi.fn(), warn: vi.fn() } }));

let dir = '';
beforeEach(async () => { dir = await mkdtemp(join(tmpdir(), 'claude-slot-')); });
afterEach(() => rm(dir, { recursive: true, force: true }));

const store = createClaudeCredentialStore({ platform: 'linux' });
const live = () => join(dir, 'agent-homes/claude/.claude');
const record = () => join(dir, 'agent-homes/claude/live-account.json');
const shared = () => join(dir, 'data/harness-connections/claude');
/** `own`: each account keeps its sign-ins in its own directory; else they share the app's. */
const homeOf = (account: string, own: boolean) => own ? join(dir, 'data/accounts', account, 'harness-connections/claude') : shared();
const vaultOf = (account: string, connection: string, own = true) => join(homeOf(account, own), connection === 'native' ? 'managed-native' : connection, '.claude');
function paths(account: string, own = true): ClaudeAuthSlotPaths {
  return {
    nativeRoot: live(), nativeGlobalConfig: join(live(), '.claude.json'), nativeSuffixed: true,
    vaultRoot: (id) => vaultOf(account, id, own), backupDir: join(homeOf(account, own), 'unrecognized-sign-ins'),
    liveStateFile: record(), store, lockRetries: 0, account,
    homes: own
      ? { shared: shared(), mixed: async () => false, list: async () => ['A', 'B'].map((name) => ({ account: name, root: homeOf(name, true) })) }
      : { shared: shared(), mixed: async () => true, list: async () => [{ account, root: shared() }] },
  };
}
async function put(root: string, person: string, token: string, expiresAt = 1) {
  await mkdir(root, { recursive: true });
  await writeFile(join(root, '.credentials.json'), JSON.stringify({ claudeAiOauth: { accessToken: token, refreshToken: `r-${token}`, expiresAt } }));
  await writeFile(join(root, '.claude.json'), JSON.stringify({ oauthAccount: { accountUuid: person }, hasCompletedOnboarding: true }));
}
const json = async (path: string) => JSON.parse(await readFile(path, 'utf8')) as { claudeAiOauth?: { accessToken: string }; mcpOAuth?: object; oauthAccount?: { accountUuid: string }; account?: { oauthAccount: { accountUuid: string } } };
/** `person token`, or what is missing of the two. */
async function at(root: string) {
  if (!existsSync(join(root, '.credentials.json'))) return 'nothing';
  const person = (await json(join(root, '.claude.json'))).oauthAccount?.accountUuid, token = (await json(join(root, '.credentials.json'))).claudeAiOauth?.accessToken;
  return person || token ? `${person} ${token}` : 'signed out';
}
const A = ['native', 'a-work'], B = ['native', 'b-work'];
const claimA = (own = true) => claimClaudeSlot(paths('A', own), A, 'a-work');
const claimB = (own = true) => claimClaudeSlot(paths('B', own), B, 'b-work');
async function signInBoth(own: boolean) {
  await put(vaultOf('A', 'a-work', own), 'ann', 'a1');
  await put(vaultOf('B', 'b-work', own), 'bob', 'b1');
}

describe.each([['its own directory', true], ['the app\'s directory', false]])('accounts keeping their sign-ins in %s', (_name, own) => {
  it('each uses its own sign-in, A to B and back to A, with what Claude renewed meanwhile', async () => {
    await signInBoth(own);
    await claimA(own);
    expect(await at(live())).toBe('ann a1');
    // Claude keeps other sign-ins beside the account's: they stay where they are.
    await writeFile(join(live(), '.credentials.json'), JSON.stringify({ claudeAiOauth: { accessToken: 'a2', expiresAt: 5 }, mcpOAuth: { docs: 'kept' } }));
    await claimB(own);
    expect(await at(live())).toBe('bob b1');
    expect((await json(join(live(), '.credentials.json'))).mcpOAuth).toEqual({ docs: 'kept' });
    expect(await at(vaultOf('A', 'a-work', own))).toBe('ann a2');
    expect(await claudeCredentialRoot(paths('B', own), B, 'b-work', 'b-work')).toBe('native');
    await put(live(), 'bob', 'b2', 6);
    await claimA(own);
    expect(await at(live())).toBe('ann a2');
    expect(await at(vaultOf('B', 'b-work', own))).toBe('bob b2');
    expect(existsSync(vaultOf('A', 'native', own))).toBe(false);
    // Claimed already: nothing moves.
    await claimA(own);
    expect(await at(live())).toBe('ann a2');
  });

  it('is signed out for an account with no sign-in, and what it signs in to is its own', async () => {
    await put(vaultOf('A', 'a-work', own), 'ann', 'a1');
    await claimA(own);
    await claimB(own);
    expect(await at(live())).toBe('signed out');
    expect(await at(vaultOf('A', 'a-work', own))).toBe('ann a1');
    expect(await claudeCredentialRoot(paths('B', own), B, 'b-work', 'b-work')).toBe('native');
    await put(live(), 'bob', 'b1', 3);
    await claimA(own);
    expect(await at(live())).toBe('ann a1');
    expect(await at(vaultOf('B', 'b-work', own))).toBe('bob b1');
  });

  describe('a sign-in that was put away, is in use again, and is signed out where it is used', () => {
    const signOut = async () => { await rm(join(live(), '.credentials.json')); await writeFile(join(live(), '.claude.json'), '{}'); };
    /** Claude refused the sign-in and dropped it, but the account it was for is still named. */
    const refused = () => writeFile(join(live(), '.credentials.json'), '{}');
    const select = (id: string, from: string) => activateClaudeAccount(paths('A', own), A, id, from, { signedOutAllowed: true });
    const readAt = (id: string, selected = id) => claudeCredentialRoot(paths('A', own), A, id, selected);
    /** The copy from when it was put away stays in its directory. */
    async function usedAgain(id: string) {
      await signInBoth(own);
      await put(live(), 'tina', 't1');
      await writeFile(record(), JSON.stringify({ account: 'A', connectionId: 'native', identity: 'tina' }));
      await select('a-work', 'native');
      if (id === 'native') await select('native', 'a-work');
      else { await select('native', id); await select(id, 'native'); }
      expect(await at(live())).toBe(id === 'native' ? 'tina t1' : 'ann a1');
    }

    it.each([['native', 'a-work', 'ann a1', signOut], ['a-work', 'native', 'tina t1', signOut],
      ['native', 'a-work', 'ann a1', refused], ['a-work', 'native', 'tina t1', refused]] as const)('%s stays signed out (%#)', async (id, other, others, end) => {
      await usedAgain(id);
      await end();
      const out = await at(live());
      // The list reads the live root; the next session runs there.
      expect(await readAt(id)).toBe('native');
      await claimClaudeSlot(paths('A', own), A, id);
      await select(id, id);
      expect(await at(live())).toBe(out);
      // Another connection's turn, and another account's.
      await select(other, id);
      expect(await at(live())).toBe(others);
      await select(id, other);
      expect(await at(live())).toBe('signed out');
      await claimB(own);
      expect(await at(live())).toBe('bob b1');
      await claimClaudeSlot(paths('A', own), A, id);
      expect(await at(live())).toBe('signed out');
      await select(other, id);
      expect(await at(live())).toBe(others);
    });

    it('stays signed out when another account runs next', async () => {
      await usedAgain('native');
      await signOut();
      await claimB(own);
      expect(await at(live())).toBe('bob b1');
      await claimClaudeSlot(paths('A', own), A, 'native');
      expect(await at(live())).toBe('signed out');
      expect(await at(vaultOf('A', 'a-work', own))).toBe('ann a1');
      expect(await at(vaultOf('B', 'b-work', own))).toBe('bob b1');
    });

    it('is the terminal\'s own when it signs in as somebody else', async () => {
      await usedAgain('native');
      await signOut();
      await put(live(), 'zoe', 'z1');
      expect(await readAt('native')).toBe('native');
      await select('a-work', 'native');
      await select('native', 'a-work');
      expect(await at(live())).toBe('zoe z1');
    });

    it('keeps whoever signs in to that connection in Gugu, and stays signed out when nobody does', async () => {
      await usedAgain('a-work');
      await signOut();
      await ownLiveRootForLogin(paths('A', own), 'a-work');
      await select('native', 'a-work');
      await select('a-work', 'native');
      expect(await at(live())).toBe('signed out');
      await ownLiveRootForLogin(paths('A', own), 'a-work');
      await put(live(), 'zoe', 'z1');
      expect(await readAt('a-work')).toBe('native');
      await select('native', 'a-work');
      expect(await at(live())).toBe('tina t1');
      await select('a-work', 'native');
      expect(await at(live())).toBe('zoe z1');
    });

    it('does not hide a sign-in saved for a connection that was put in use without one', async () => {
      await put(live(), 'tina', 't1');
      await writeFile(record(), JSON.stringify({ account: 'A', connectionId: 'native', identity: 'tina' }));
      await select('a-work', 'native');
      expect(await at(live())).toBe('signed out');
      await put(vaultOf('A', 'a-work', own), 'ann', 'a1');
      await select('native', 'a-work');
      expect(await at(vaultOf('A', 'a-work', own))).toBe('ann a1');
      await select('a-work', 'native');
      expect(await at(live())).toBe('ann a1');
    });

    it.each([['native', 'a-work', 'ann a1', 'tina t1'], ['a-work', 'native', 'tina t1', 'ann a1']].flatMap((ids) =>
      [['cut off', '{"claudeAiOauth":{"accessTo'], ['empty', '']].flatMap((text) => [[...ids, ...text, true], [...ids, ...text, false]])) as
      [string, string, string, string, string, string, boolean][])('%s is not taken for signed out when its live sign-in cannot be read (%#)', async (id, other, others, kept, _what, text, named) => {
      const damage = async () => {
        await writeFile(join(live(), '.credentials.json'), text);
        if (!named) await writeFile(join(live(), '.claude.json'), '{}');
      };
      await usedAgain(id);
      await damage();
      // Used where it is, from another connection, and after another account.
      await select(id, id);
      expect(await at(live())).toBe(kept);
      await damage();
      await select(other, id);
      expect(await at(live())).toBe(others);
      expect(await at(vaultOf('A', id, own))).toBe(kept);
      await select(id, other);
      expect(await at(live())).toBe(kept);
      await damage();
      await claimB(own);
      expect(await at(live())).toBe('bob b1');
      await claimClaudeSlot(paths('A', own), A, id);
      expect(await at(live())).toBe(kept);
    });

    it('is not taken for signed out when the switch back to it was cut short', async () => {
      await usedAgain('native');
      await signOut();
      await writeFile(record(), JSON.stringify({ account: 'A', connectionId: 'native', identity: 'tina', pending: true }));
      expect(await readAt('native')).toBe('vault');
      await claimClaudeSlot(paths('A', own), A, 'native');
      expect(await at(live())).toBe('tina t1');
    });
  });

  it('goes back to its owner when signed in from a terminal under another name', async () => {
    await signInBoth(own);
    await claimA(own);
    await put(live(), 'someone', 's1', 9);
    await claimB(own);
    expect(await at(live())).toBe('bob b1');
    // Nothing was kept as A's native sign-in, so this one is.
    expect(await at(vaultOf('A', 'native', own))).toBe('someone s1');
  });
});

describe('a switch cut short', () => {
  const pending = { account: 'B', connectionId: 'b-work', identity: 'bob', pending: true };
  /** What a switch from A to B leaves on disk at each point it can stop. */
  const cuts: [string, () => Promise<void>][] = [
    ['before the sign-in was written', async () => undefined],
    ['between the sign-in and the account', async () => { await writeFile(join(live(), '.credentials.json'), await readFile(join(vaultOf('B', 'b-work'), '.credentials.json'), 'utf8')); }],
    ['before it was recorded as done', async () => { await put(live(), 'bob', 'b1'); }],
  ];
  it.each(cuts)('%s: is finished by whichever account runs next', async (_name, cut) => {
    for (const [claim, expected] of [[claimB, 'bob b1'], [claimA, 'ann a1']] as const) {
      await rm(dir, { recursive: true, force: true });
      await signInBoth(true);
      await claimA();
      await writeFile(record(), JSON.stringify(pending));
      await cut();
      await claim();
      expect(await at(live())).toBe(expected);
      expect(await json(record())).not.toHaveProperty('pending');
      expect(await at(vaultOf('A', 'a-work'))).toBe('ann a1');
      expect(await at(vaultOf('B', 'b-work'))).toBe('bob b1');
    }
  });

  it('is not finished with a sign-in that is no longer the recorded one: signed out, both kept', async () => {
    await signInBoth(true);
    await claimA();
    await writeFile(record(), JSON.stringify(pending));
    await put(vaultOf('B', 'b-work'), 'other', 'o1');
    await claimB();
    expect(await at(live())).toBe('signed out');
    expect(await at(vaultOf('B', 'b-work'))).toBe('other o1');
    const [kept] = await readdir(join(homeOf('B', true), 'unrecognized-sign-ins'));
    expect((await json(join(homeOf('B', true), 'unrecognized-sign-ins', kept!))).account?.oauthAccount.accountUuid).toBe('ann');
  });

  it('puts everything back when a write fails', async () => {
    await signInBoth(true);
    await claimA();
    const before = await readFile(record(), 'utf8');
    const failing = { ...paths('B'), store: { ...store, write: vi.fn(store.write).mockImplementationOnce(store.write)
      .mockImplementationOnce(async () => { throw new Error('disk full'); }) } };
    await expect(claimClaudeSlot(failing, B, 'b-work')).rejects.toThrow('disk full');
    expect(await at(live())).toBe('ann a1');
    expect(await readFile(record(), 'utf8')).toBe(before);
    await claimB();
    expect(await at(live())).toBe('bob b1');
  });
});

describe('records kept by earlier builds', () => {
  const earlier = async (home: string, state: object, at: number) => {
    await mkdir(home, { recursive: true });
    const file = join(home, 'managed-live-account.json');
    await writeFile(file, JSON.stringify(state));
    await utimes(file, new Date(at), new Date(at));
  };

  it('finds the account the live sign-in belongs to among every account\'s record', async () => {
    await signInBoth(true);
    await put(live(), 'ann', 'a3', 8);
    await earlier(homeOf('A', true), { connectionId: 'a-work', identity: 'ann' }, 1000);
    // B looked at it later and took it for its own native one.
    await earlier(homeOf('B', true), { connectionId: 'native', identity: 'ann' }, 2000);
    await claimB();
    expect(await at(live())).toBe('bob b1');
    expect(await at(vaultOf('A', 'a-work'))).toBe('ann a3');
    expect(existsSync(vaultOf('B', 'native'))).toBe(false);
  });

  it.each([['its own directory', true], ['the app\'s directory', false]])('uses no native sign-in that is another account\'s connection, and keeps a copy: %s', async (_name, own) => {
    await signInBoth(own);
    await put(live(), 'bob', 'b3', 8);
    await put(vaultOf('B', 'native', own), 'ann', 'a9', 9);
    await earlier(homeOf('B', own), { connectionId: 'b-work', identity: 'bob' }, 1000);
    await claimB(own);
    expect(await at(live())).toBe('bob b3');
    expect(await at(vaultOf('B', 'native', own))).toBe('signed out');
    expect(await readdir(join(homeOf('B', own), 'unrecognized-sign-ins'))).toHaveLength(1);
    await expect(activateClaudeAccount(paths('B', own), B, 'native', 'b-work')).rejects.toThrow('no saved sign-in');
    await claimA(own);
    expect(await at(live())).toBe('ann a1');
  });

  // What the window keeps at its first start (desktop-startup-maintenance.ts @@@claude-last-account).
  const lastUsedBy = async (account: string) => writeFile(record(), JSON.stringify({ lastAccount: account }));
  const native = (account: string) => claimClaudeSlot(paths(account), account === 'A' ? A : B, 'native');

  it.each(['A', 'B'])('leaves a terminal sign-in nobody recorded with the account used last, %s opening first', async (first) => {
    await put(live(), 'ann', 'a3', 8);
    await lastUsedBy('A');
    for (const account of first === 'A' ? ['A', 'B'] : ['B', 'A']) {
      await native(account);
      expect(await at(live())).toBe(account === 'A' ? 'ann a3' : 'signed out');
    }
    await native('A');
    expect(await at(live())).toBe('ann a3');
  });

  it.each(['A', 'B'])('leaves one another account only recorded as from the terminal with the account used last, %s opening first', async (first) => {
    await put(live(), 'ann', 'a3', 8);
    await earlier(homeOf('B', true), { connectionId: 'native', identity: 'ann' }, 1000);
    await lastUsedBy('A');
    for (const account of first === 'A' ? ['A', 'B', 'A'] : ['B', 'A', 'B']) {
      await native(account);
      expect(await at(live())).toBe(account === 'A' ? 'ann a3' : 'signed out');
    }
  });

  it.each(['A', 'B'])('leaves one that is no record\'s with the account used last, and each recorded one with its own, %s opening first', async (first) => {
    await put(live(), 'ann', 'a3', 8);
    await put(vaultOf('B', 'b-work'), 'bob', 'b1');
    await earlier(homeOf('B', true), { connectionId: 'b-work', identity: 'bob' }, 1000);
    await lastUsedBy('A');
    for (const account of first === 'A' ? ['A', 'B', 'A'] : ['B', 'A', 'B']) {
      await (account === 'A' ? native('A') : claimB());
      expect(await at(live())).toBe(account === 'A' ? 'ann a3' : 'bob b1');
    }
  });

  it.each(['A', 'B'])('uses no kept terminal sign-in that no record says is the account\'s, and keeps a copy, %s opening first', async (first) => {
    await put(live(), 'bob', 'b3', 8);
    await put(vaultOf('B', 'b-work'), 'bob', 'b1');
    await put(vaultOf('B', 'native'), 'ann', 'a9', 9);
    await earlier(homeOf('B', true), { connectionId: 'b-work', identity: 'bob' }, 1000);
    await lastUsedBy('B');
    for (const account of first === 'A' ? ['A', 'B'] : ['B', 'A']) {
      await (account === 'A' ? native('A') : claimB());
      expect(await at(live())).toBe(account === 'A' ? 'signed out' : 'bob b3');
    }
    await claimB();
    await expect(activateClaudeAccount(paths('B'), B, 'native', 'b-work')).rejects.toThrow('no saved sign-in');
    expect(await readdir(join(homeOf('B', true), 'unrecognized-sign-ins'))).toHaveLength(1);
  });

  // window-data-carry.ts brings it from the shared folder to the account that kept sign-ins there last.
  it.each([['A', 'signed out'], ['B', 'ann a1']])('uses the terminal sign-in brought from the shared folder, where %s used that last', async (sharedOwner, found) => {
    const b = { ...paths('B'), homes: { ...paths('B').homes!, sharedOwner } };
    await put(live(), 'bob', 'b3', 8);
    await put(vaultOf('B', 'b-work'), 'bob', 'b1');
    await put(join(shared(), 'managed-native/.claude'), 'ann', 'a1');
    await put(vaultOf('B', 'native'), 'ann', 'a1');
    await earlier(shared(), { connectionId: 'b-work', identity: 'bob' }, 1000);
    await claimClaudeSlot(b, B, 'b-work');
    expect(await at(live())).toBe('bob b3');
    expect(await at(vaultOf('B', 'native'))).toBe(found);
  });

  // window-data-carry.ts writes this record when it brings the sign-in of an account that had opened without one.
  it('puts in use a sign-in that was brought after the account had opened without one', async () => {
    await claimB();
    expect(await at(live())).toBe('nothing');
    await put(vaultOf('B', 'b-work'), 'bob', 'b1');
    await writeFile(record(), JSON.stringify({ account: '', connectionId: 'b-work', identity: '' }));
    await claimB();
    expect(await at(live())).toBe('bob b1');
  });

  it('leaves a terminal sign-in with the account used last when only another one has a directory yet', async () => {
    const onlyB = { ...paths('B'), homes: { ...paths('B').homes!, list: async () => [{ account: 'B', root: homeOf('B', true) }] } };
    await put(live(), 'ann', 'a3', 8);
    await lastUsedBy('A');
    await claimClaudeSlot(onlyB, B, 'native');
    expect(await at(live())).toBe('signed out');
    expect(await at(join(shared(), 'managed-native/.claude'))).toBe('ann a3');
  });

  it('keeps a terminal sign-in the account\'s own record names', async () => {
    await put(live(), 'cara', 'c3', 8);
    await put(vaultOf('A', 'a-work'), 'cara', 'c1');
    await put(vaultOf('B', 'native'), 'bob', 'b1');
    await earlier(homeOf('A', true), { connectionId: 'a-work', identity: 'cara' }, 2000);
    await earlier(homeOf('B', true), { connectionId: 'native', identity: 'bob' }, 1000);
    await lastUsedBy('A');
    await native('B');
    expect(await at(live())).toBe('bob b1');
    await claimA();
    expect(await at(live())).toBe('cara c3');
  });

  it('uses none whose account cannot be told, and keeps a copy', async () => {
    await put(live(), 'ann', 'a3', 8);
    await lastUsedBy('');
    await native('B');
    expect(await at(live())).toBe('signed out');
    expect(await readdir(join(homeOf('B', true), 'unrecognized-sign-ins'))).toHaveLength(1);
    await native('A');
    expect(await at(live())).toBe('signed out');
  });

  it('changes nothing for the only account, and what it signs in to later stays its own', async () => {
    const only = { ...paths('A'), homes: { ...paths('A').homes!, list: async () => [{ account: 'A', root: homeOf('A', true) }] } };
    await put(live(), 'ann', 'a3', 8);
    await put(vaultOf('A', 'native'), 'ann', 'a1');
    await claimClaudeSlot(only, A, 'native');
    expect([await at(live()), await at(vaultOf('A', 'native'))]).toEqual(['ann a3', 'ann a1']);
    // Not signed in to Claude yet: what it signs in to in a terminal afterwards is its own.
    await rm(join(dir, 'agent-homes'), { recursive: true });
    await rm(vaultOf('A', 'native'), { recursive: true });
    await claimClaudeSlot(only, A, 'native');
    await put(live(), 'amy', 'm1', 8);
    await native('B');
    expect(await at(live())).toBe('signed out');
    await native('A');
    expect(await at(live())).toBe('amy m1');
  });

  it('leaves the live sign-in with the account that selected it before it had a directory of its own', async () => {
    await put(live(), 'ann', 'a3', 8);
    await earlier(shared(), { connectionId: 'a-work', identity: 'ann' }, 1000);
    await claimA();
    expect(await at(live())).toBe('ann a3');
    expect(await json(record())).toEqual({ account: 'A', connectionId: 'a-work', identity: 'ann' });
  });
});
