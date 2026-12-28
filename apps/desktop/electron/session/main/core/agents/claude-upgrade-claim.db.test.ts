// Moving a former configuration into Gugu's own puts Claude's sign-in in use: whose the present one is comes first, so
// nothing another account signed in to is lost (harness-connections.ts migrateOwnedHarnessAccounts).
import { existsSync } from 'node:fs';
import { mkdir, mkdtemp, readdir, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { openRegistryFixture, type RegistryFixture } from '@tooling/utils/provider-accounts';

const A = '11111111-1111-4111-8111-111111111111', B = '22222222-2222-4222-8222-222222222222';
const state = vi.hoisted(() => ({ fixture: null as RegistryFixture | null, root: '' }));
const own = () => join(state.root, 'accounts', B);
vi.mock('@main/db/client', () => ({ get db() { return state.fixture!.db; } }));
vi.mock('@main/core/provider-accounts/provider-account-registry-instance', () => ({ get providerAccountRegistry() { return state.fixture!.registry; } }));
vi.mock('@main/db/session-data-dir', () => ({ sessionDataAccountId: () => '22222222-2222-4222-8222-222222222222' }));
vi.mock('electron', () => ({ app: { getPath: () => own() } }));
vi.mock('@main/lib/logger', () => ({ log: { info: vi.fn(), warn: vi.fn(), error: vi.fn() } }));
vi.mock('./claude-credential-store', async (importOriginal) => {
  const actual = await importOriginal<typeof import('./claude-credential-store')>();
  return { ...actual, createClaudeCredentialStore: () => actual.createClaudeCredentialStore({ platform: 'linux' }) };
});

const live = () => join(state.root, 'gugu/agent-homes/claude/.claude');
const terminal = () => join(state.root, 'terminal/.claude');
const vault = (id: string) => join(own(), 'harness-connections/claude', id, '.claude');
async function put(root: string, person: string) {
  await mkdir(root, { recursive: true });
  await writeFile(join(root, '.credentials.json'), JSON.stringify({ claudeAiOauth: { accessToken: person, refreshToken: 'r', expiresAt: 9 } }));
  await writeFile(join(root, '.claude.json'), JSON.stringify({ oauthAccount: { accountUuid: person } }));
}
const inUse = async () => (JSON.parse(await readFile(join(live(), '.credentials.json'), 'utf8')) as { claudeAiOauth?: { accessToken: string } }).claudeAiOauth?.accessToken;
/** Each start is a process of its own: the claim is made once per process. */
async function upgrade() {
  vi.resetModules();
  const connections = await import('./harness-connections');
  connections.setSubscriptionMigrationPreparation(async () => undefined);
  return connections.migrateOwnedHarnessAccounts('claude', process.env, true);
}

beforeEach(async () => {
  state.root = await mkdtemp(join(tmpdir(), 'claude-upgrade-'));
  vi.stubEnv('GUGU_HOME', join(state.root, 'gugu'));
  vi.stubEnv('CLAUDE_CONFIG_DIR', terminal());
  await mkdir(own(), { recursive: true });
  state.fixture = await openRegistryFixture('empty');
});
afterEach(async () => {
  vi.unstubAllEnvs();
  state.fixture?.close();
  await rm(state.root, { recursive: true, force: true });
});

it('keeps a copy of the sign-in of another account it finds kept as from the terminal', async () => {
  await mkdir(join(state.root, 'accounts', A));
  await state.fixture!.registry.upsertAccount({ providerId: 'harness:claude', accountId: 'work', meta: { harnessConnection: { kind: 'account' } } });
  await state.fixture!.registry.setDefaultAccount('harness:claude', 'work');
  await put(live(), 'bob');
  await put(vault('work'), 'bob');
  await put(vault('managed-native'), 'ann');
  await writeFile(join(own(), 'harness-connections/claude/managed-live-account.json'), JSON.stringify({ connectionId: 'work', identity: 'bob' }));
  await upgrade();
  expect(await inUse()).toBe('bob');
  const aside = join(own(), 'harness-connections/claude/unrecognized-sign-ins');
  expect(existsSync(aside) ? await Promise.all((await readdir(aside)).map((name) => readFile(join(aside, name), 'utf8'))) : []).toEqual([expect.stringContaining('ann')]);
});

it('brings the terminal sign-in of the only account over, as before', async () => {
  await put(terminal(), 'ann');
  await expect(upgrade()).resolves.toMatchObject({ upgradeSignIn: 'copied', relogin: [] });
  expect(await inUse()).toBe('ann');
});

it('ends all the same when whose sign-in is in use cannot be recorded', async () => {
  await put(terminal(), 'ann');
  // The record's place is taken by a folder: neither reading nor writing it works.
  await mkdir(join(state.root, 'gugu/agent-homes/claude/live-account.json/taken'), { recursive: true });
  await expect(upgrade()).resolves.toMatchObject({ upgradeSignIn: 'relogin' });
});
