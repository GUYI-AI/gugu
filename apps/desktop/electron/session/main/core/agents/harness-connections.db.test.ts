import { lstat, mkdir, mkdtemp, readFile, rename, rm, stat, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { afterAll, afterEach, beforeEach, expect, it, vi } from 'vitest';
import { openRegistryFixture, type RegistryFixture } from '@tooling/utils/provider-accounts';
import { CODEX_NATIVE_AUTH_ROOT, requestNativeCodexAccess } from '@gugu/core/local/codex-native-auth.mjs';
import { drizzle } from 'drizzle-orm/better-sqlite3';
import * as schema from '@main/db/schema';
import { openPhysicalDatabase } from '@main/db/physical-connection';
import { ProviderAccountRegistry } from '@main/core/provider-accounts/provider-account-registry';
import { applyMigrations, bundledMigrations } from '@main/db/initialize';
import { releaseNativeCodexAuthSources } from './codex-native-auth-source';

const state = vi.hoisted(() => ({ fixture: null as RegistryFixture | null, home: '', codexRoot: '', claudeRoot: '', lockedDraft: '', working: false }));
vi.mock('node:fs/promises', async (importOriginal) => {
  const fs = await importOriginal<typeof import('node:fs/promises')>();
  return { ...fs, rm: (path: Parameters<typeof fs.rm>[0], options?: Parameters<typeof fs.rm>[1]) =>
    String(path) === state.lockedDraft
      ? Promise.reject(Object.assign(new Error('draft still open'), { code: 'EBUSY' }))
      : fs.rm(path, options) };
});
const rotate = vi.hoisted(() => vi.fn(async (_held: string[], change: () => Promise<void>) => change()));
vi.mock('@main/core/sessions/session-life', () => ({ sessionLife: () => ({ running: () => [], rotate }) }));
vi.mock('@main/core/sessions/session-life-forks', () => ({ runtimeForksOf: () => [] }));
vi.mock('@main/lib/events', () => ({ events: { emit: vi.fn() } }));
vi.mock('@main/core/pty/pty-session-registry', () => ({
  ptySessionRegistry: { listActiveSessions: () => state.working
    ? [{ ptySessionId: 'project:default:old', metadata: { providerId: 'codex' } }]
    : [] },
}));
vi.mock('@main/core/acp/agent-status-bridge', () => ({ acpAgentStatusBridge: { current: () => new Map() } }));
vi.mock('@main/core/sessions/session-transport-stop', () => ({ stopExactSessionpageSession: vi.fn() }));
vi.mock('@main/db/client', () => ({
  get db() {
    return state.fixture!.db;
  },
}));
vi.mock('@main/core/provider-accounts/provider-account-registry-instance', () => ({
  get providerAccountRegistry() {
    return state.fixture!.registry;
  },
}));
vi.mock('electron', () => ({ app: { getPath: () => state.home } }));
vi.mock('@main/lib/logger', () => ({ log: { info: vi.fn(), warn: vi.fn() } }));
// Claude 凭据一律走文件:❌ 让测试读写跑测试那台机器的登录钥匙串。
vi.mock('./claude-credential-store', async (importOriginal) => {
  const actual = await importOriginal<typeof import('./claude-credential-store')>();
  return { ...actual, createClaudeCredentialStore: () => actual.createClaudeCredentialStore({ platform: 'linux' }) };
});
const {
  codexTerminalSignedIn,
  assertHarnessConnectionSelectable,
  beginCodexAccountLogin,
  cancelCodexAccountLogin,
  canonicalCodexConnectionId,
  completeCodexAccountLogin,
  listSignedInCodexAccounts,
  connectionConfigRoot,
  createHarnessConnection,
  listHarnessConnections,
  migrateOwnedHarnessAccounts,
  resolveHarnessConnection,
  selectHarnessConnection,
  removeHarnessConnection,
  sessionHarnessConnectionId,
  setSubscriptionMigrationPreparation,
  setNativeSignInSource,
} = await import('./harness-connections');
const { readNativeCodexOAuth } = await import('./codex-native-auth-source');
const { migrateCustomModelConnections } = await import('./custom-models');
const { log } = await import('@main/lib/logger');

beforeEach(async () => {
  setSubscriptionMigrationPreparation(async () => undefined);
  state.home = await mkdtemp(join(tmpdir(), 'gugu-connections-'));
  // 「用户自己的配置根」一律指到临时目录:❌ 让测试读写跑测试那台机器上真实的 ~/.codex / ~/.claude。
  vi.stubEnv('GUGU_HOME', join(state.home, 'gugu'));
  state.codexRoot = join(state.home, 'gugu', 'agent-homes', 'codex', '.codex');
  state.claudeRoot = join(state.home, 'gugu', 'agent-homes', 'claude', '.claude');
  vi.stubEnv('CODEX_HOME', join(state.home, 'terminal', '.codex'));
  vi.stubEnv('CLAUDE_CONFIG_DIR', join(state.home, 'terminal', '.claude'));
  await resetFixture(false);
});
async function resetFixture(beforeCodexModelMigration: boolean) {
  state.fixture?.close();
  state.fixture = await openRegistryFixture('empty', beforeCodexModelMigration ? { through: '0066_terminal_outbox_into_life' } : undefined);
  state.fixture.sqlite.exec(`INSERT INTO projects (id, name, path) VALUES ('project', 'Project', '/repo');
    INSERT INTO sessions (id, project_id, provider, runtime, config)
    VALUES ('old', 'project', 'codex', 'pty', '{"version":"1","type":"pty"}');`);
}

function migrateCodexModelIds() {
  const migration = bundledMigrations().find(entry => entry.tag === '0067_codex_subscription_model_ids');
  if (!migration) throw new Error('Missing 0067 Codex model migration');
  applyMigrations(state.fixture!.sqlite, [migration]);
}
afterAll(releaseNativeCodexAuthSources);

afterEach(async () => {
  state.lockedDraft = '';
  state.working = false;
  vi.restoreAllMocks();
  vi.unstubAllEnvs();
  state.fixture?.close();
  state.fixture = null;
  await rm(state.home, { recursive: true, force: true });
});

function chatgptAuth(subject: string, refresh = 'r1'): string {
  const payload = Buffer.from(JSON.stringify({ sub: subject, 'https://api.openai.com/auth': { chatgpt_account_id: 'ws' } })).toString('base64url');
  return JSON.stringify({ auth_mode: 'chatgpt', OPENAI_API_KEY: null, tokens: { id_token: `h.${payload}.s`, access_token: `access-${subject}-${refresh}`, refresh_token: refresh, account_id: 'ws' } });
}

async function writeAuthAt(root: string, text: string): Promise<void> {
  await mkdir(root, { recursive: true });
  await writeFile(join(root, 'auth.json'), text);
}

const vault = (id: string) => join(state.home, 'harness-connections', 'codex', id === 'native' ? 'managed-native' : id, '.codex');

async function sessionAuth(sessionId = 'old') {
  const context = await resolveHarnessConnection('codex', { sessionId });
  expect(context.configRootEnv).toBeUndefined();
  const access = await requestNativeCodexAccess(context.credentialEnv ?? {});
  return { connectionId: context.connectionId, root: context.credentialEnv?.[CODEX_NATIVE_AUTH_ROOT], token: access?.accessToken };
}

it('removes an unfinished Codex sign-in without registering an account', async () => {
  const attempt = await beginCodexAccountLogin({ providerId: 'codex', kind: 'account' });
  const login = await resolveHarnessConnection('codex', { connectionId: attempt.id, forLogin: true });
  expect(login.configRootEnv?.CODEX_HOME).toBe(vault(attempt.id));
  expect(await listHarnessConnections('codex')).not.toEqual(expect.arrayContaining([expect.objectContaining({ id: attempt.id })]));

  expect(await cancelCodexAccountLogin(attempt.id)).toBeNull();
  await expect(stat(vault(attempt.id))).rejects.toMatchObject({ code: 'ENOENT' });
  expect(await state.fixture!.registry.getAccount('harness:codex', attempt.id)).toBeNull();
});

it('keeps the existing Codex credentials when reauthentication returns a different account', async () => {
  const account = await createHarnessConnection({ providerId: 'codex', kind: 'account' });
  await writeAuthAt(vault(account.id), chatgptAuth('work'));
  const attempt = await beginCodexAccountLogin({ providerId: 'codex', kind: 'account', reauthenticateConnectionId: account.id });
  await resolveHarnessConnection('codex', { connectionId: attempt.id, forLogin: true });
  await writeAuthAt(vault(attempt.id), chatgptAuth('another'));

  await expect(completeCodexAccountLogin(attempt.id)).rejects.toThrow('account originally used');
  expect(await cancelCodexAccountLogin(attempt.id)).toBeNull();
  await expect(stat(vault(attempt.id))).rejects.toMatchObject({ code: 'ENOENT' });
  expect(await readFile(join(vault(account.id), 'auth.json'), 'utf8')).toBe(chatgptAuth('work'));
});

it('commits a reauthentication even when Windows cannot remove the spent draft', async () => {
  const account = await createHarnessConnection({ providerId: 'codex', kind: 'account' });
  await writeAuthAt(vault(account.id), chatgptAuth('work'));
  const attempt = await beginCodexAccountLogin({ providerId: 'codex', kind: 'account', reauthenticateConnectionId: account.id });
  await resolveHarnessConnection('codex', { connectionId: attempt.id, forLogin: true });
  await writeAuthAt(vault(attempt.id), chatgptAuth('work', 'r2'));
  state.lockedDraft = dirname(vault(attempt.id));

  await expect(Promise.all([completeCodexAccountLogin(attempt.id), cancelCodexAccountLogin(attempt.id)])).resolves.toEqual([account.id, null]);
  expect(canonicalCodexConnectionId(attempt.id)).toBe(account.id);
  expect(await readFile(join(vault(account.id), 'auth.json'), 'utf8')).toBe(chatgptAuth('work', 'r2'));
  await expect(stat(join(vault(attempt.id), 'auth.json'))).rejects.toMatchObject({ code: 'ENOENT' });
  expect(log.warn).toHaveBeenCalledWith('Could not remove the completed Codex sign-in draft', { code: 'EBUSY' });
  expect(await state.fixture!.registry.getAccount('harness:codex', attempt.id)).toBeNull();
});

it('blocks reauthentication only while the target connection is in use and rechecks before replacing the file', async () => {
  const work = await createHarnessConnection({ providerId: 'codex', kind: 'account' });
  const personal = await createHarnessConnection({ providerId: 'codex', kind: 'account' });
  await writeAuthAt(vault(work.id), chatgptAuth('work'));
  await writeAuthAt(vault(personal.id), chatgptAuth('personal'));
  await selectHarnessConnection('codex', personal.id);
  const input = { providerId: 'codex', kind: 'account' as const, reauthenticateConnectionId: work.id };
  state.fixture!.sqlite.prepare("UPDATE sessions SET agent_status = 'working', config = ? WHERE id = 'old'").run(
    JSON.stringify({ version: '1', type: 'pty', model: 'same-model' }),
  );
  state.working = true;
  await selectHarnessConnection('codex', work.id);
  await expect(beginCodexAccountLogin(input)).rejects.toMatchObject({ count: 1 });
  await selectHarnessConnection('codex', personal.id);
  const attempt = await beginCodexAccountLogin(input);
  await resolveHarnessConnection('codex', { connectionId: attempt.id, forLogin: true });
  await writeAuthAt(vault(attempt.id), chatgptAuth('work', 'r2'));

  await selectHarnessConnection('codex', work.id);
  await expect(completeCodexAccountLogin(attempt.id)).rejects.toMatchObject({ count: 1 });
  expect(await readFile(join(vault(work.id), 'auth.json'), 'utf8')).toBe(chatgptAuth('work'));
  state.lockedDraft = dirname(vault(attempt.id));
  await expect(cancelCodexAccountLogin(attempt.id)).rejects.toMatchObject({ code: 'EBUSY' });
  state.working = false;
  await expect(cancelCodexAccountLogin(attempt.id)).resolves.toBeNull();
  expect(await readFile(join(vault(work.id), 'auth.json'), 'utf8')).toBe(chatgptAuth('work'));
  const retry = await beginCodexAccountLogin(input);
  await resolveHarnessConnection('codex', { connectionId: retry.id, forLogin: true });
  await writeAuthAt(vault(retry.id), chatgptAuth('work', 'r3'));
  await expect(completeCodexAccountLogin(retry.id)).resolves.toBe(work.id);
  expect(await readFile(join(vault(work.id), 'auth.json'), 'utf8')).toBe(chatgptAuth('work', 'r3'));
});

it('keeps one row after three sign-ins and isolates two accounts that advertise the same model', async () => {
  vi.stubEnv('HOME', state.home);
  const signIn = async (name: string, subject: string, token: string) => {
    const attempt = await beginCodexAccountLogin({ providerId: 'codex', kind: 'account', name });
    await resolveHarnessConnection('codex', { connectionId: attempt.id, forLogin: true });
    await writeAuthAt(vault(attempt.id), chatgptAuth(subject, token));
    return { draft: attempt.id, canonical: await completeCodexAccountLogin(attempt.id) };
  };
  const { canonical: a } = await signIn('Personal', 'alice', 'r1');
  expect(a).toBeTruthy();
  await selectHarnessConnection('codex', a!);
  for (const token of ['r2', 'r3']) {
    const duplicate = await signIn('Personal again', 'alice', token);
    expect(duplicate.canonical).toBe(a);
    await expect.poll(async () => stat(vault(duplicate.draft)).then(() => false, error => error.code === 'ENOENT')).toBe(true);
    expect(await listSignedInCodexAccounts()).toEqual([expect.objectContaining({ id: a, current: true })]);
    expect((await state.fixture!.registry.listAccounts('harness:codex')).filter(row => row.accountId !== 'native')).toHaveLength(1);
  }
  const { canonical: b } = await signIn('Work', 'bob', 'r1');
  expect(await listSignedInCodexAccounts()).toEqual([
    expect.objectContaining({ id: a, current: true }),
    expect.objectContaining({ id: b, current: false }),
  ]);

  const model = 'same-model';
  state.fixture!.sqlite.prepare('UPDATE sessions SET config = ? WHERE id = ?').run(
    JSON.stringify({ version: '1', type: 'pty', model }), 'old',
  );
  expect(await sessionAuth()).toMatchObject({ connectionId: a, token: 'access-alice-r3' });
  expect(await sessionHarnessConnectionId('old')).toBe(a);
  const named = await resolveHarnessConnection('codex', { connectionId: b! });
  expect((await requestNativeCodexAccess(named.credentialEnv!))?.accessToken).toBe('access-bob-r1');
});

it('uses the newly selected Codex subscription for a migrated old model choice and its side chat', async () => {
  await resetFixture(true);
  const first = await createHarnessConnection({ providerId: 'codex', kind: 'account', name: 'Codex 1' });
  const second = await createHarnessConnection({ providerId: 'codex', kind: 'account', name: 'Codex 2' });
  await writeAuthAt(vault(first.id), chatgptAuth('first-subscription'));
  await writeAuthAt(vault(second.id), chatgptAuth('second-subscription'));
  await selectHarnessConnection('codex', first.id);
  const config = JSON.stringify({ version: '1', type: 'pty', model: 'gpt-6.2-sol', effort: 'high' });
  state.fixture!.sqlite.prepare('UPDATE sessions SET config = ? WHERE id = ?')
    .run(config.replace('gpt-6.2-sol', `subscription:${first.id}:gpt-6.2-sol`), 'old');
  migrateCodexModelIds();
  expect(await sessionAuth()).toMatchObject({ connectionId: first.id, token: 'access-first-subscription-r1' });

  await selectHarnessConnection('codex', second.id);

  expect(await sessionAuth()).toMatchObject({ connectionId: second.id, token: 'access-second-subscription-r1' });
  expect(await sessionHarnessConnectionId('old')).toBe(second.id);
  await expect(resolveHarnessConnection('codex', { sessionId: 'side-chat', sourceSessionId: 'old' }))
    .resolves.toMatchObject({ connectionId: second.id });
  const named = await resolveHarnessConnection('codex', { connectionId: first.id });
  expect((await requestNativeCodexAccess(named.credentialEnv ?? {}))?.accessToken).toBe('access-first-subscription-r1');
  expect(state.fixture!.sqlite.prepare('SELECT config FROM sessions WHERE id = ?').get('old')).toEqual({ config });
});

it.each(['missing row', 'migrated alias'] as const)('cold-resolves a persisted Codex model from a %s', async oldAccount => {
  await resetFixture(true);
  const terminal = process.env.CODEX_HOME!;
  const duplicate = await createHarnessConnection({ providerId: 'codex', kind: 'account', name: 'Old duplicate' });
  const current = await createHarnessConnection({ providerId: 'codex', kind: 'account', name: 'Current' });
  await writeAuthAt(terminal, chatgptAuth('old-duplicate'));
  await writeAuthAt(vault(current.id), chatgptAuth('current-subscription'));
  const registry = state.fixture!.registry;
  await registry.commitCodexNativeReference({
    operationId: 'persisted-migration', root: terminal, identity: 'chatgpt:old-duplicate|ws',
    expected: await registry.listAccounts('harness:codex'), aliases: [duplicate.id], retained: [], defaultId: current.id,
  });
  expect((await registry.getAccount('harness:codex', duplicate.id))?.meta?.harnessConnection)
    .toMatchObject({ removed: true, migratedTo: 'native' });
  const id = oldAccount === 'missing row' ? 'missing-account-id' : duplicate.id;
  if (oldAccount === 'missing row') expect(await registry.getAccount('harness:codex', id)).toBeNull();
  const model = `subscription:${id}:gpt-6.2-sol`;
  state.fixture!.sqlite.prepare('UPDATE sessions SET config = ? WHERE id = ?').run(
    JSON.stringify({ version: '1', type: 'pty', model }), 'old',
  );

  migrateCodexModelIds();
  // Reload the persisted state with a fresh registry, before any session process or draft exists.
  await reopenSourceFixture('reopened');
  await expect(sessionAuth()).resolves.toMatchObject({ connectionId: current.id, token: 'access-current-subscription-r1' });
  expect(state.fixture!.sqlite.prepare("SELECT json_extract(config, '$.model') AS model FROM sessions WHERE id = 'old'").get())
    .toEqual({ model: 'gpt-6.2-sol' });
  await expect(stat(join(vault(duplicate.id), 'auth.json'))).rejects.toMatchObject({ code: 'ENOENT' });
  expect(await readFile(join(terminal, 'auth.json'), 'utf8')).toBe(chatgptAuth('old-duplicate'));
});

it('never revives a removed or foreign Codex connection while starting a subscription session', async () => {
  const removed = await createHarnessConnection({ providerId: 'codex', kind: 'account' });
  const current = await createHarnessConnection({ providerId: 'codex', kind: 'account' });
  await writeAuthAt(vault(removed.id), chatgptAuth('removed'));
  await writeAuthAt(vault(current.id), chatgptAuth('current'));
  await selectHarnessConnection('codex', current.id);
  await removeHarnessConnection('codex', removed.id);
  const model = 'gpt-6.2-sol';
  state.fixture!.sqlite.prepare('UPDATE sessions SET config = ? WHERE id = ?').run(
    JSON.stringify({ version: '1', type: 'pty', model }), 'old',
  );
  await expect(sessionAuth()).resolves.toMatchObject({ connectionId: current.id, token: 'access-current-r1' });
  await expect(resolveHarnessConnection('codex', { connectionId: removed.id })).rejects.toThrow('unavailable');
  await expect(resolveHarnessConnection('codex', { connectionId: 'foreign' })).rejects.toThrow('unavailable');

  await rm(join(vault(current.id), 'auth.json'));
  await expect(sessionAuth()).resolves.toMatchObject({ connectionId: current.id, token: undefined });
});

it('uses only the committed default even when SQLite rejects a switch', async () => {
  const first = await createHarnessConnection({ providerId: 'codex', kind: 'account', name: 'A' });
  const second = await createHarnessConnection({ providerId: 'codex', kind: 'account', name: 'B' });
  await writeAuthAt(vault(first.id), chatgptAuth('a'));
  await writeAuthAt(vault(second.id), chatgptAuth('b'));
  await selectHarnessConnection('codex', first.id);

  state.fixture!.sqlite.exec(`CREATE TRIGGER reject_selection BEFORE UPDATE OF is_default ON provider_accounts
    WHEN NEW.account_id = '${second.id}' AND NEW.is_default = 1
    BEGIN SELECT RAISE(ABORT, 'injected default commit failure'); END`);
  await expect(selectHarnessConnection('codex', second.id)).rejects.toThrow();
  expect(await sessionAuth()).toMatchObject({ connectionId: first.id, token: 'access-a-r1' });
  state.fixture!.sqlite.exec('DROP TRIGGER reject_selection');

  await selectHarnessConnection('codex', second.id);
  expect(await sessionAuth()).toMatchObject({ connectionId: second.id, token: 'access-b-r1' });
  await selectHarnessConnection('codex', first.id);
  expect(await sessionAuth()).toMatchObject({ connectionId: first.id, token: 'access-a-r1' });
  expect(await readFile(join(vault(first.id), 'auth.json'), 'utf8')).toBe(chatgptAuth('a'));
  expect(await readFile(join(vault(second.id), 'auth.json'), 'utf8')).toBe(chatgptAuth('b'));
  await expect(stat(join(state.codexRoot, 'auth.json'))).rejects.toMatchObject({ code: 'ENOENT' });
});

it('leaves an unnamed Antigravity account untitled so its row shows the signed-in email', async () => {
  const account = await createHarnessConnection({ providerId: 'antigravity', kind: 'account' });
  expect(account.name).toBe('');
  expect((await listHarnessConnections('antigravity')).find(row => row.id === account.id)?.name).toBe('');
});

it('shows the email for an Antigravity account that kept its old automatic name, but keeps a chosen one', async () => {
  const automatic = await createHarnessConnection({ providerId: 'antigravity', kind: 'account', name: 'Antigravity 1' });
  const chosen = await createHarnessConnection({ providerId: 'antigravity', kind: 'account', name: 'Antigravity work' });
  const rows = await listHarnessConnections('antigravity');
  expect(rows.find(row => row.id === automatic.id)?.name).toBe('');
  expect(rows.find(row => row.id === chosen.id)?.name).toBe('Antigravity work');
});

it('isolates Antigravity sign-ins while preserving managed history and native credentials', async () => {
  const first = await createHarnessConnection({ providerId: 'antigravity', kind: 'account', name: 'Google A' });
  const second = await createHarnessConnection({ providerId: 'antigravity', kind: 'account', name: 'Google B' });
  const a = await resolveHarnessConnection('antigravity', { connectionId: first.id, forLogin: true });
  const b = await resolveHarnessConnection('antigravity', { connectionId: second.id, forLogin: true });
  expect(a.configRootEnv!.GEMINI_HOME).not.toBe(b.configRootEnv!.GEMINI_HOME);
  // Both legs, login and the model catalog read the vault file; the shared keyring item is never used (agy >= 1.5.16).
  expect(a.credentialEnv).toEqual({ SSH_CONNECTION: '127.0.0.1 1 127.0.0.1 2', AGY_CLI_FORCE_FILE_TOKEN_STORAGE: '1' });
  await expect(assertHarnessConnectionSelectable('antigravity', second.id)).rejects.toThrow('no saved sign-in');
  const token = (root: string, name: string) => writeFile(join(root, 'antigravity-cli/antigravity-oauth-token'), JSON.stringify({ token: { refresh_token: name } }), { mode: 0o600 });
  await token(a.configRootEnv!.GEMINI_HOME, 'account-a');
  await token(b.configRootEnv!.GEMINI_HOME, 'account-b');
  await assertHarnessConnectionSelectable('antigravity', second.id);
  await selectHarnessConnection('antigravity', second.id);
  expect((await resolveHarnessConnection('antigravity')).configRootEnv).toEqual(b.configRootEnv);
  expect((await resolveHarnessConnection('antigravity', { sessionId: 'an-existing-session', connectionId: first.id })).connectionId).toBe(second.id);
  const history = join(a.configRootEnv!.GEMINI_HOME, 'antigravity-cli/conversations/history.db');
  await writeFile(history, 'shared managed history');
  expect(await readFile(join(b.configRootEnv!.GEMINI_HOME, 'antigravity-cli/conversations/history.db'), 'utf8')).toBe('shared managed history');
  await removeHarnessConnection('antigravity', second.id);
  expect((await resolveHarnessConnection('antigravity')).connectionId).toBe('native');
  expect(await readFile(join(a.configRootEnv!.GEMINI_HOME, 'antigravity-cli/antigravity-oauth-token'), 'utf8')).toContain('account-a');
  await removeHarnessConnection('antigravity', 'native');
  await expect(resolveHarnessConnection('antigravity', { connectionId: 'native', forLogin: true })).rejects.toThrow('unavailable');
  expect((await listHarnessConnections('antigravity')).map(c => c.id)).toEqual([first.id]);
  const disconnected = await resolveHarnessConnection('antigravity');
  expect(disconnected.credentialEnv).toEqual(a.credentialEnv);
  expect(disconnected.configRootEnv!.GEMINI_HOME).not.toBe(a.configRootEnv!.GEMINI_HOME);
  await selectHarnessConnection('antigravity', first.id);
  await removeHarnessConnection('antigravity', first.id);
  expect(await listHarnessConnections('antigravity')).toEqual([]);
});

it('can select signed-out Antigravity native again while a removed named account remains unavailable', async () => {
  const account = await createHarnessConnection({ providerId: 'antigravity', kind: 'account', name: 'Google A' });
  await removeHarnessConnection('antigravity', account.id);
  await removeHarnessConnection('antigravity', 'native');
  await expect(assertHarnessConnectionSelectable('antigravity', account.id)).rejects.toThrow('Connection no longer exists');
  await expect(assertHarnessConnectionSelectable('antigravity', 'native')).resolves.toBeUndefined();
  await expect(resolveHarnessConnection('antigravity')).resolves.toMatchObject({ connectionId: 'native' });
  await expect(resolveHarnessConnection('antigravity', { connectionId: 'native', forLogin: true }))
    .rejects.toThrow('The Antigravity account is unavailable');
});

it('distinguishes a missing vendor account from a stored account whose key is unavailable', async () => {
  await expect(resolveHarnessConnection('pi')).resolves.toEqual({});
  await expect(resolveHarnessConnection('kilocode')).resolves.toEqual({});
  await expect(resolveHarnessConnection('kilocode', { connectionId: 'missing' }))
    .rejects.toThrow('The vendor account is unavailable');
  const stored = await createHarnessConnection({ providerId: 'kilocode', kind: 'account', apiKey: 'fixture-key' });
  state.fixture!.secretStore.secrets.clear();
  await expect(resolveHarnessConnection('kilocode', { connectionId: stored.id }))
    .rejects.toThrow('The vendor account’s key is unavailable');
});

it('references the terminal account and keeps the former native vault as an independent account without writing the terminal', async () => {
  const work = await createHarnessConnection({ providerId: 'codex', kind: 'account' });
  const stateDir = join(state.home, 'harness-connections', 'codex');
  const terminalRoot = process.env.CODEX_HOME!;
  const formerNative = join(stateDir, 'native', '.codex');
  await state.fixture!.registry.setDefaultAccount('harness:codex', work.id);
  await writeAuthAt(terminalRoot, chatgptAuth('work', 'latest'));
  await writeAuthAt(formerNative, chatgptAuth('terminal'));
  await writeAuthAt(vault(work.id), chatgptAuth('work'));
  const before = await readFile(join(terminalRoot, 'auth.json'));
  await migrateOwnedHarnessAccounts('codex', process.env);
  await migrateOwnedHarnessAccounts('codex', process.env);
  const connections = await listHarnessConnections('codex');
  expect(connections).toHaveLength(2);
  expect(connections.find(row => row.current)?.id).toBe('native');
  const independent = connections.find(row => row.id !== 'native')!;
  expect(await readFile(join(vault(independent.id), 'auth.json'), 'utf8')).toBe(chatgptAuth('terminal'));
  expect(await readFile(join(terminalRoot, 'auth.json'))).toEqual(before);
  await expect(readFile(join(vault(work.id), 'auth.json'))).rejects.toMatchObject({ code: 'ENOENT' });
  await expect(readFile(join(state.codexRoot, 'auth.json'))).rejects.toMatchObject({ code: 'ENOENT' });
  expect((await state.fixture!.registry.getAccount('harness:codex', work.id))?.meta?.harnessConnection?.migratedTo).toBe('native');
});

it('lists the ChatGPT sign-in the terminal already holds as the native connection, without a request, a copy or a row per read', async () => {
  const terminalRoot = process.env.CODEX_HOME!;
  await writeAuthAt(terminalRoot, chatgptAuth('person'));
  const before = await readFile(join(terminalRoot, 'auth.json'));
  const first = await listHarnessConnections('codex');
  expect(first).toMatchObject([{ id: 'native', kind: 'native', current: true }]);
  const rows = (await state.fixture!.registry.listAccounts('harness:codex')).map(row => row.accountId).sort();
  for (let index = 0; index < 3; index += 1) expect(await listHarnessConnections('codex')).toEqual(first);
  expect((await state.fixture!.registry.listAccounts('harness:codex')).map(row => row.accountId).sort()).toEqual(rows);
  expect(await readFile(join(terminalRoot, 'auth.json'))).toEqual(before);
  await expect(readFile(join(state.codexRoot, 'auth.json'))).rejects.toMatchObject({ code: 'ENOENT' });
});

it('migrates copied OAuth into one native reference and removes both managed copies idempotently', async () => {
  const terminal = process.env.CODEX_HOME!;
  const terminalAuth = join(terminal, 'auth.json');
  const managedAuth = join(state.codexRoot, 'auth.json');
  const former = chatgptAuth('person', 'source');
  const copied = await createHarnessConnection({ providerId: 'codex', kind: 'account' });
  await writeAuthAt(terminal, former);
  await writeAuthAt(state.codexRoot, chatgptAuth('person', 'old-copy'));
  await writeAuthAt(vault(copied.id), chatgptAuth('person', 'other-copy'));
  await expect(migrateOwnedHarnessAccounts('codex', process.env, true)).resolves.toMatchObject({ upgradeSignIn: 'reference' });
  await expect(readFile(managedAuth)).rejects.toMatchObject({ code: 'ENOENT' });
  await expect(readFile(join(vault(copied.id), 'auth.json'))).rejects.toMatchObject({ code: 'ENOENT' });
  await migrateOwnedHarnessAccounts('codex', process.env, true);
  expect(await listHarnessConnections('codex')).toHaveLength(1);
  expect(await readFile(terminalAuth, 'utf8')).toBe(former);
});

it('asks for Codex sign-in when the existing account uses a keyring, without reading it', async () => {
  const terminal = process.env.CODEX_HOME!;
  await mkdir(terminal, { recursive: true });
  await writeFile(join(terminal, 'config.toml'), 'cli_auth_credentials_store = "keyring"');
  await expect(migrateOwnedHarnessAccounts('codex', process.env, true)).resolves.toMatchObject({ upgradeSignIn: 'relogin' });
  await expect(stat(join(state.codexRoot, 'auth.json'))).rejects.toMatchObject({ code: 'ENOENT' });
});

it('returns the credential storage error from a manual Codex migration', async () => {
  const terminal = process.env.CODEX_HOME!;
  const auth = chatgptAuth('terminal');
  await writeAuthAt(terminal, auth);
  await writeFile(join(terminal, 'config.toml'), 'cli_auth_credentials_store = "keyring"');
  await expect(migrateOwnedHarnessAccounts('codex', process.env)).rejects.toThrow('keyring');
  expect(await readFile(join(terminal, 'auth.json'), 'utf8')).toBe(auth);
  await expect(stat(join(state.codexRoot, 'auth.json'))).rejects.toMatchObject({ code: 'ENOENT' });
});

it('carries the active file-backed Codex API key into the managed slot during upgrade', async () => {
  const terminal = process.env.CODEX_HOME!;
  const former = '{"auth_mode":"apikey","OPENAI_API_KEY":"fixture-local-key"}\n';
  await writeAuthAt(terminal, former);
  const result = await migrateOwnedHarnessAccounts('codex', process.env, true);
  expect('upgradeSignIn' in result).toBe(false);
  expect(await readFile(join(state.codexRoot, 'auth.json'), 'utf8')).toBe(former);
  expect(await readFile(join(terminal, 'auth.json'), 'utf8')).toBe(former);
});

it('removes the current Codex account credentials and restores the same row on sign-in', async () => {
  vi.stubEnv('HOME', state.home);
  await writeAuthAt(state.codexRoot, chatgptAuth('original'));
  const work = await createHarnessConnection({ providerId: 'codex', kind: 'account', name: 'Work' });
  await writeAuthAt(vault(work.id), chatgptAuth('work'));
  await selectHarnessConnection('codex', work.id);
  const config = JSON.stringify({ version: '1', type: 'pty', model: 'gpt-6.2-sol', effort: 'high' });
  state.fixture!.sqlite.prepare('UPDATE sessions SET config = ? WHERE id = ?').run(config, 'old');
  expect(await sessionAuth()).toMatchObject({ connectionId: work.id, token: 'access-work-r1' });

  await removeHarnessConnection('codex', work.id);
  expect(await listHarnessConnections('codex')).toEqual([
    { id: 'native', kind: 'native', name: '', current: true, terminal: true },
  ]);
  expect(await readFile(join(state.codexRoot, 'auth.json'), 'utf8')).toBe(chatgptAuth('original'));
  await expect(stat(join(vault(work.id), 'auth.json'))).rejects.toMatchObject({ code: 'ENOENT' });
  expect((await state.fixture!.registry.getAccount('harness:codex', work.id))?.meta?.harnessConnection?.removed).toBe(true);
  expect(await sessionHarnessConnectionId('old')).toBe('native');
  expect(await sessionAuth()).toMatchObject({ connectionId: 'native', token: 'access-original-r1' });
  expect(state.fixture!.sqlite.prepare('SELECT config FROM sessions WHERE id = ?').get('old')).toEqual({ config });
  // 原生那一份删不掉:它是 CLI 自己的配置。
  await expect(removeHarnessConnection('codex', 'native')).rejects.toThrow('cannot be removed');
  const attempt = await beginCodexAccountLogin({ providerId: 'codex', kind: 'account' });
  await resolveHarnessConnection('codex', { connectionId: attempt.id, forLogin: true });
  await writeAuthAt(vault(attempt.id), chatgptAuth('work', 'new'));
  expect(await completeCodexAccountLogin(attempt.id)).toBe(work.id);
  expect((await state.fixture!.registry.getAccount('harness:codex', work.id))?.meta?.harnessConnection?.removed).toBe(false);
  expect(await readFile(join(vault(work.id), 'auth.json'), 'utf8')).toBe(chatgptAuth('work', 'new'));
  expect((await state.fixture!.registry.listAccounts('harness:codex')).filter(row => row.accountId !== 'native')).toHaveLength(1);
});

it('offers the terminal sign-in as a subscription, alone or beside a Gugu account', async () => {
  vi.stubEnv('HOME', state.home);
  const terminal = join(state.home, 'terminal', '.codex');
  await writeAuthAt(terminal, chatgptAuth('local'));
  await listHarnessConnections('codex');
  expect(await listSignedInCodexAccounts()).toEqual([expect.objectContaining({ id: 'native', current: true })]);

  const work = await createHarnessConnection({ providerId: 'codex', kind: 'account', name: 'Work' });
  await writeAuthAt(vault(work.id), chatgptAuth('work'));
  expect(await listSignedInCodexAccounts()).toEqual(expect.arrayContaining([
    expect.objectContaining({ id: 'native', current: true }),
    expect.objectContaining({ id: work.id, current: false }),
  ]));
  await selectHarnessConnection('codex', work.id);
  expect(await listSignedInCodexAccounts()).toEqual(expect.arrayContaining([
    expect.objectContaining({ id: 'native', current: false }),
    expect.objectContaining({ id: work.id, current: true }),
  ]));

  // One person signed in twice is one subscription.
  await writeAuthAt(vault(work.id), chatgptAuth('local'));
  expect(await listSignedInCodexAccounts()).toEqual([expect.objectContaining({ id: work.id, current: true })]);
});

it('treats a terminal sign-in kept in the keyring as no sign-in', async () => {
  vi.stubEnv('HOME', state.home);
  const terminal = join(state.home, 'terminal', '.codex');
  await writeAuthAt(terminal, chatgptAuth('local'));
  await writeFile(join(terminal, 'config.toml'), 'cli_auth_credentials_store = "keyring"\n');
  await listHarnessConnections('codex');
  expect(await readNativeCodexOAuth(terminal)).toBeNull();
  expect(await codexTerminalSignedIn({ CODEX_HOME: terminal })).toBe(false);
  expect(await listSignedInCodexAccounts()).toEqual([]);
});

it('leaves a legacy removed account hidden until its owner signs in again', async () => {
  vi.stubEnv('HOME', state.home);
  const scope = 'harness:codex';
  const account = await createHarnessConnection({ providerId: 'codex', kind: 'account' });
  await writeAuthAt(vault(account.id), chatgptAuth('work'));
  await state.fixture!.registry.retireAccount(scope, account.id, { harnessConnection: { kind: 'account', removed: true } });
  expect(await listSignedInCodexAccounts()).toEqual([]);
  const cancelled = await beginCodexAccountLogin({ providerId: 'codex', kind: 'account' });
  await resolveHarnessConnection('codex', { connectionId: cancelled.id, forLogin: true });
  expect(await cancelCodexAccountLogin(cancelled.id)).toBeNull();
  const attempt = await beginCodexAccountLogin({ providerId: 'codex', kind: 'account' });
  await resolveHarnessConnection('codex', { connectionId: attempt.id, forLogin: true });
  await writeAuthAt(vault(attempt.id), chatgptAuth('work', 'new'));
  // The window closes just after the CLI writes the new login.
  expect(await cancelCodexAccountLogin(attempt.id)).toBe(account.id);
  const rows = (await state.fixture!.registry.listAccounts(scope)).filter(row => row.accountId !== 'native');
  expect(rows).toHaveLength(1);
  expect(rows[0]).toMatchObject({ accountId: account.id });
  expect(rows[0].meta?.harnessConnection?.removed).toBe(false);
  expect(await listSignedInCodexAccounts()).toEqual([expect.objectContaining({ id: account.id })]);
});

it('leaves a rotated legacy credential in its original root and switches by reference', async () => {
  const first = await createHarnessConnection({ providerId: 'codex', kind: 'account', name: 'A' });
  const second = await createHarnessConnection({ providerId: 'codex', kind: 'account', name: 'B' });
  await writeAuthAt(vault(first.id), chatgptAuth('a', 'old'));
  await writeAuthAt(vault(second.id), chatgptAuth('b'));
  await writeAuthAt(vault('native'), chatgptAuth('original'));
  await writeAuthAt(state.codexRoot, chatgptAuth('a', 'rotated'));
  const liveState = join(state.home, 'harness-connections', 'codex', 'managed-live-account.json');
  const receipt = JSON.stringify({ connectionId: first.id, identity: 'chatgpt:a|ws' });
  await writeFile(liveState, receipt);

  await selectHarnessConnection('codex', second.id);
  expect(await sessionAuth()).toMatchObject({ connectionId: second.id, token: 'access-b-r1' });
  const named = await resolveHarnessConnection('codex', { connectionId: first.id });
  expect((await requestNativeCodexAccess(named.credentialEnv!))?.accessToken).toBe('access-a-rotated');
  await selectHarnessConnection('codex', 'native');
  expect(await sessionAuth()).toMatchObject({ connectionId: 'native', token: 'access-original-r1' });
  await selectHarnessConnection('codex', first.id);
  expect(await sessionAuth()).toMatchObject({ connectionId: first.id, token: 'access-a-rotated' });
  expect(await readFile(join(state.codexRoot, 'auth.json'), 'utf8')).toBe(chatgptAuth('a', 'rotated'));
  expect(await readFile(join(vault(first.id), 'auth.json'), 'utf8')).toBe(chatgptAuth('a', 'old'));
  expect(await readFile(liveState, 'utf8')).toBe(receipt);
});

it('clears the legacy login binding when a removed Codex account is added again', async () => {
  vi.stubEnv('HOME', state.home);
  const account = await createHarnessConnection({ providerId: 'codex', kind: 'account' });
  await writeAuthAt(vault(account.id), chatgptAuth('work', 'old'));
  await writeAuthAt(state.codexRoot, chatgptAuth('work', 'rotated'));
  const login = await resolveHarnessConnection('codex', { connectionId: account.id, forLogin: true });
  expect(login.configRootEnv?.CODEX_HOME).toBe(state.codexRoot);

  await removeHarnessConnection('codex', account.id);
  await expect(stat(join(state.codexRoot, 'auth.json'))).rejects.toMatchObject({ code: 'ENOENT' });
  await expect(stat(join(vault(account.id), 'auth.json'))).rejects.toMatchObject({ code: 'ENOENT' });

  const attempt = await beginCodexAccountLogin({ providerId: 'codex', kind: 'account' });
  await resolveHarnessConnection('codex', { connectionId: attempt.id, forLogin: true });
  await writeAuthAt(vault(attempt.id), chatgptAuth('work', 'new'));
  expect(await completeCodexAccountLogin(attempt.id)).toBe(account.id);
  expect(await listSignedInCodexAccounts()).toEqual([expect.objectContaining({ id: account.id })]);
});

it('keeps a legacy connection on the same credential source when explicit re-login changes its identity', async () => {
  const account = await createHarnessConnection({ providerId: 'codex', kind: 'account', name: 'Work' });
  await writeAuthAt(vault(account.id), chatgptAuth('work', 'old'));
  await writeAuthAt(state.codexRoot, chatgptAuth('work', 'rotated'));
  await selectHarnessConnection('codex', account.id);
  expect(await sessionAuth()).toMatchObject({ connectionId: account.id, token: 'access-work-rotated' });

  const login = await resolveHarnessConnection('codex', { connectionId: account.id, forLogin: true });
  expect(login.configRootEnv?.CODEX_HOME).toBe(state.codexRoot);
  await writeAuthAt(state.codexRoot, chatgptAuth('new-account'));
  expect(await sessionAuth()).toMatchObject({ connectionId: account.id, token: 'access-new-account-r1' });
  expect(await readFile(join(vault(account.id), 'auth.json'), 'utf8')).toBe(chatgptAuth('work', 'old'));
});

it('keeps a pre-receipt sign-in with its owner across switches', async () => {
  const first = await createHarnessConnection({ providerId: 'codex', kind: 'account', name: 'A' });
  const second = await createHarnessConnection({ providerId: 'codex', kind: 'account', name: 'B' });
  await writeAuthAt(vault(first.id), chatgptAuth('a', 'old'));
  await writeAuthAt(vault(second.id), chatgptAuth('b'));
  await writeAuthAt(state.codexRoot, chatgptAuth('a', 'rotated'));

  await selectHarnessConnection('codex', second.id);
  expect(await sessionAuth()).toMatchObject({ connectionId: second.id, token: 'access-b-r1' });
  await selectHarnessConnection('codex', 'native');
  expect(await sessionAuth()).toMatchObject({ connectionId: 'native', token: undefined });
  await selectHarnessConnection('codex', first.id);
  expect(await sessionAuth()).toMatchObject({ connectionId: first.id, token: 'access-a-rotated' });
});

it('moves every Codex session, including ones pinned before the fix, onto the default subscription', async () => {
  const work = await createHarnessConnection({ providerId: 'codex', kind: 'account' });
  state.fixture!.sqlite.exec(`INSERT INTO sessions (id, project_id, provider, runtime, config, provider_session_id)
    VALUES ('ran', 'project', 'codex', 'acp', '{"version":"1","type":"acp","subscriptionConnectionId":"${work.id}"}', 'thread-1'),
           ('fork', 'project', 'codex', 'acp', '{"version":"1","type":"acp","forkedFrom":{"sessionId":"ran","title":"Ran"}}', NULL);`);
  for (const sessionId of ['ran', 'fork', 'old']) {
    const context = await resolveHarnessConnection('codex', { sessionId });
    expect(context.connectionId).toBe('native');
    expect(context.configRootEnv).toBeUndefined();
    expect(await sessionHarnessConnectionId(sessionId)).toBe('native');
  }
  expect((await resolveHarnessConnection('codex', { sessionId: 'runtime-view', sourceSessionId: 'ran' })).connectionId).toBe('native');
});

it('checks the selected account before stopping sessions and ignores another account’s storage setting', async () => {
  await writeAuthAt(state.codexRoot, chatgptAuth('original'));
  const work = await createHarnessConnection({ providerId: 'codex', kind: 'account' });
  await expect(assertHarnessConnectionSelectable('codex', work.id)).rejects.toThrow('no saved sign-in');
  await writeAuthAt(vault(work.id), chatgptAuth('work'));
  await assertHarnessConnectionSelectable('codex', work.id);
  await assertHarnessConnectionSelectable('codex', 'native');
  await expect(assertHarnessConnectionSelectable('codex', 'missing')).rejects.toThrow('no longer exists');
  await writeFile(join(state.codexRoot, 'config.toml'), 'cli_auth_credentials_store = "keyring"\n');
  await assertHarnessConnectionSelectable('codex', work.id);
  // A sign-in kept in the keyring is one Gugu cannot read: the account has no sign-in, like any signed-out one.
  await writeFile(join(vault(work.id), 'config.toml'), 'cli_auth_credentials_store = "keyring"\n');
  await expect(assertHarnessConnectionSelectable('codex', work.id)).rejects.toThrow('no saved sign-in');
  // 只是预检:用户根原样。
  expect(await readFile(join(state.codexRoot, 'auth.json'), 'utf8')).toBe(chatgptAuth('original'));

  await writeClaudeSignIn(state.claudeRoot, 'u-original', claudeCredential('original', 100));
  const empty = await createHarnessConnection({ providerId: 'claude', kind: 'account' });
  await expect(assertHarnessConnectionSelectable('claude', empty.id)).rejects.toThrow('no saved sign-in');
  await writeClaudeSignIn(claudeVault(empty.id), 'u-work', claudeCredential('work', 200));
  await assertHarnessConnectionSelectable('claude', empty.id);
  await assertHarnessConnectionSelectable('claude', 'native');
});

const claudeVault = (id: string) => join(state.home, 'harness-connections', 'claude', id === 'native' ? 'managed-native' : id, '.claude');
const claudeCredential = (access: string, expiresAt: number, extra: Record<string, unknown> = {}) =>
  JSON.stringify({ claudeAiOauth: { accessToken: access, refreshToken: `r-${access}`, expiresAt }, ...extra });
const accessAt = async (root: string) =>
  (JSON.parse(await readFile(join(root, '.credentials.json'), 'utf8')) as { claudeAiOauth: { accessToken: string } }).claudeAiOauth.accessToken;
const accountAt = async (root: string) =>
  (JSON.parse(await readFile(join(root, '.claude.json'), 'utf8')) as { oauthAccount: { accountUuid: string } }).oauthAccount.accountUuid;

async function writeClaudeSignIn(root: string, uuid: string, credential: string, config: Record<string, unknown> = {}): Promise<void> {
  await mkdir(root, { recursive: true });
  await writeFile(join(root, '.credentials.json'), credential);
  await writeFile(join(root, '.claude.json'), JSON.stringify({ oauthAccount: { accountUuid: uuid }, hasCompletedOnboarding: true, ...config }));
}

it('switches Claude by moving the sign-in through the managed root and runs every session there on the default', async () => {
  await writeClaudeSignIn(state.claudeRoot, 'u-original', claudeCredential('original', 100, { mcpOAuth: { docs: 'kept' } }), {
    projects: { '/repo': { allowedTools: ['Bash'] } },
  });
  const work = await createHarnessConnection({ providerId: 'claude', kind: 'account', name: 'Work' });
  await writeClaudeSignIn(claudeVault(work.id), 'u-work', claudeCredential('work', 200));
  // 不在用户根里的账号:按连接问登录态时读它的保管目录。
  expect(await resolveHarnessConnection('claude', { connectionId: work.id })).toMatchObject({
    credentialHome: join(state.home, 'harness-connections', 'claude', work.id),
    configRootEnv: { CLAUDE_CONFIG_DIR: claudeVault(work.id) },
  });
  state.fixture!.sqlite.exec(`INSERT INTO sessions (id, project_id, provider, runtime, config)
    VALUES ('pinned', 'project', 'claude', 'acp', '{"version":"1","type":"acp","subscriptionConnectionId":"native"}');`);

  await selectHarnessConnection('claude', work.id);
  expect(await accessAt(state.claudeRoot)).toBe('work');
  expect(JSON.parse(await readFile(join(state.claudeRoot, '.credentials.json'), 'utf8'))).toMatchObject({ mcpOAuth: { docs: 'kept' } });
  expect(await accountAt(state.claudeRoot)).toBe('u-work');
  expect(JSON.parse(await readFile(join(state.claudeRoot, '.claude.json'), 'utf8'))).toMatchObject({ projects: { '/repo': { allowedTools: ['Bash'] } } });
  expect(await accessAt(claudeVault('native'))).toBe('original');
  for (const sessionId of ['pinned', undefined]) {
    const context = await resolveHarnessConnection('claude', sessionId ? { sessionId } : {});
    expect(context.connectionId).toBe(work.id);
    expect(context.configRootEnv).toBeUndefined();
    expect(context.credentialHome).toBeUndefined();
    expect(context.unsetEnv).toContain('ANTHROPIC_API_KEY');
  }
  expect(await sessionHarnessConnectionId('pinned')).toBe(work.id);
  expect((await resolveHarnessConnection('claude', { connectionId: work.id })).configRootEnv).toBeUndefined();

  // CLI 在用户根里轮换了 token:换走时这份新的要回到 Work 手里。
  await writeFile(join(state.claudeRoot, '.credentials.json'), claudeCredential('work-rotated', 300));
  await selectHarnessConnection('claude', 'native');
  expect(await accessAt(state.claudeRoot)).toBe('original');
  expect(await accountAt(state.claudeRoot)).toBe('u-original');
  expect(await accessAt(claudeVault(work.id))).toBe('work-rotated');
  expect(await sessionHarnessConnectionId('pinned')).toBe('native');
  expect(await sessionHarnessConnectionId('deleted')).toBeUndefined();
});

/** First run's answer, as the import record keeps it. */
async function answerFirstRun(signInSource: 'terminal' | 'gugu') {
  const home = join(state.home, 'gugu', 'agent-homes', 'codex');
  await mkdir(home, { recursive: true });
  await writeFile(join(home, '.gugu-agent-home.json'), JSON.stringify({ importedAt: '2026-12-11T00:00:00.000Z', sourceRoot: '', groups: [], files: {}, signInSource }));
}

it('leaves the terminal Codex sign-in alone when first run chose a separate one', async () => {
  const terminal = join(state.home, 'terminal', '.codex');
  await writeAuthAt(terminal, chatgptAuth('terminal'));
  expect(await codexTerminalSignedIn(process.env)).toBe(true);
  await answerFirstRun('gugu');
  expect(await listSignedInCodexAccounts()).toEqual([]);
  expect((await listHarnessConnections('codex'))[0]).toMatchObject({ id: 'native', terminal: false });
  expect((await resolveHarnessConnection('codex', { sessionId: 'old' })).credentialEnv).toBeUndefined();
  expect((await resolveHarnessConnection('codex', { forLogin: true })).configRootEnv).toEqual({ CODEX_HOME: state.codexRoot });
  await writeAuthAt(state.codexRoot, chatgptAuth('own'));
  await listHarnessConnections('codex');
  expect(await sessionAuth()).toMatchObject({ connectionId: 'native', token: 'access-own-r1' });
  expect(await readFile(join(terminal, 'auth.json'), 'utf8')).toBe(chatgptAuth('terminal'));
});

it('refuses a Claude account with no saved sign-in and never falls back when a connection is missing', async () => {
  await writeClaudeSignIn(state.claudeRoot, 'u-original', claudeCredential('original', 100));
  const empty = await createHarnessConnection({ providerId: 'claude', kind: 'account' });
  await expect(selectHarnessConnection('claude', empty.id)).rejects.toThrow('no saved sign-in');
  expect(await accessAt(state.claudeRoot)).toBe('original');
  expect((await listHarnessConnections('claude')).find((row) => row.current)?.id).toBe('native');
  expect((await resolveHarnessConnection('codex')).connectionId).toBe('native');
  await expect(resolveHarnessConnection('claude', { connectionId: 'missing' })).rejects.toThrow('unavailable');
});

it('a Claude connection config root is where its old sessions ran (now its vault); native and Codex have none', async () => {
  const connection = await createHarnessConnection({ providerId: 'claude', kind: 'account' });
  const asked = await resolveHarnessConnection('claude', { connectionId: connection.id });
  expect(connectionConfigRoot('claude', connection.id)).toBe(asked.configRootEnv?.CLAUDE_CONFIG_DIR);
  expect(connectionConfigRoot('claude', 'native')).toBeNull();
  expect(connectionConfigRoot('codex', connection.id)).toBeNull();
});

it('a default Claude API connection from an earlier release becomes a custom model, and Claude sessions still start on native', async () => {
  await state.fixture!.registry.upsertAccount({ providerId: 'harness:claude', accountId: 'api', secret: 'fixture-key',
    meta: { displayName: 'Anthropic API', harnessConnection: { kind: 'api-key', models: ['claude-sonnet-4-5'] } } });
  await state.fixture!.registry.setDefaultAccount('harness:claude', 'api');
  // The upgrade, in boot order.
  migrateCustomModelConnections();
  await migrateOwnedHarnessAccounts('claude', process.env, true);
  const migratedTo = (await state.fixture!.registry.getAccount('harness:claude', 'api'))?.meta?.harnessConnection?.migratedTo;
  expect((await state.fixture!.registry.getAccount('models:custom', migratedTo!))?.meta?.customModel).toBeTruthy();
  expect(log.info).toHaveBeenCalledWith('custom-model migration: moved API connections',
    { migrated: [{ namespace: 'harness:claude', from: 'api', to: `models:custom/${migratedTo}`, sessions: 0, automations: 0 }] });
  await expect(resolveHarnessConnection('claude', { sessionId: 'old' })).resolves.toMatchObject({ connectionId: 'native' });
  await expect(resolveHarnessConnection('claude', {})).resolves.toMatchObject({ connectionId: 'native' });
  await expect(resolveHarnessConnection('claude', { connectionId: 'api' })).resolves.toMatchObject({ connectionId: 'native' });
});

async function reopenSourceFixture(name: string) {
  const original = state.fixture!;
  const file = join(state.home, name + '.db');
  await original.sqlite.backup(file);
  original.close();
  state.fixture = null;
  const sqlite = openPhysicalDatabase(file);
  const db = drizzle(sqlite, { schema });
  state.fixture = { ...original, sqlite, db, registry: new ProviderAccountRegistry(db, original.secretStore), close: () => sqlite.close() };
}

const terminalCases = [
  { provider: 'claude', key: 'CLAUDE_CONFIG_DIR', directory: '.claude', file: '.credentials.json' },
  { provider: 'antigravity', key: 'GEMINI_HOME', directory: '.gemini', file: 'antigravity-cli/antigravity-oauth-token' },
] as const;

it.each(terminalCases)('keeps $provider settings private and follows a replaced terminal file', async ({ provider, key, directory, file }) => {
  const terminal = join(state.home, 'terminal', directory);
  vi.stubEnv(key, terminal);
  const personal = join(terminal, file);
  const managed = join(state.home, 'gugu', 'agent-homes', provider, directory, file);
  const token = (name: string) => JSON.stringify(provider === 'claude'
    ? { claudeAiOauth: { accessToken: name } } : { token: { refresh_token: name } });
  for (const path of [personal, managed]) await mkdir(dirname(path), { recursive: true });
  await writeFile(managed, token('private'));
  await writeFile(join(terminal, 'personal-only'), 'leave here');
  await expect(setNativeSignInSource(provider, 'terminal')).rejects.toThrow(/terminal/i);
  expect((await resolveHarnessConnection(provider)).configRootEnv).toBeUndefined();
  await writeFile(personal, token('one'));
  if (process.platform === 'darwin') {
    await expect(setNativeSignInSource(provider, 'terminal')).rejects.toThrow(/keychain/i);
    return;
  }
  await setNativeSignInSource(provider, 'terminal');
  // Open the persisted database with a new registry rather than trusting the in-memory selection.
  await reopenSourceFixture('personal');
  expect(await listHarnessConnections(provider)).toContainEqual(expect.objectContaining({ id: 'native', signInSource: 'terminal', terminal: true }));
  const view = (await resolveHarnessConnection(provider, { sessionId: 'session' })).configRootEnv![key];
  expect(view).not.toBe(terminal);
  await expect(stat(join(view, 'personal-only'))).rejects.toMatchObject({ code: 'ENOENT' });
  expect((await lstat(join(view, file))).isSymbolicLink()).toBe(true);
  await writeFile(personal + '.next', token('two'));
  await rename(personal + '.next', personal);
  expect(await readFile(join(view, file), 'utf8')).toBe(token('two'));
  await expect(resolveHarnessConnection(provider, { connectionId: 'native', forLogin: true })).rejects.toThrow(/terminal/i);
  const other = await createHarnessConnection({ providerId: provider, kind: 'account' });
  const vault = await resolveHarnessConnection(provider, { connectionId: other.id, forLogin: true });
  expect(vault.configRootEnv?.[key]).not.toBe(view);
  await rename(personal, personal + '.saved');
  await expect(resolveHarnessConnection(provider)).rejects.toThrow(/terminal/i);
  await setNativeSignInSource(provider, 'gugu');
  await reopenSourceFixture('private');
  expect(await listHarnessConnections(provider)).toContainEqual(expect.objectContaining({ id: 'native', signInSource: 'gugu', terminal: false }));
  expect((await resolveHarnessConnection(provider)).configRootEnv).toBeUndefined();
  expect(await readFile(managed, 'utf8')).toBe(token('private'));
  expect(await readFile(personal + '.saved', 'utf8')).toBe(token('two'));
  await expect(lstat(join(view, file))).rejects.toMatchObject({ code: 'ENOENT' });
});

it('separates a first-run Antigravity link from a new Gugu sign-in', async () => {
  const file = 'antigravity-cli/antigravity-oauth-token';
  const personal = join(state.home, 'terminal', '.gemini', file);
  const managed = join(state.home, 'gugu', 'agent-homes', 'antigravity', '.gemini', file);
  vi.stubEnv('GEMINI_HOME', dirname(dirname(personal)));
  for (const path of [personal, managed]) await mkdir(dirname(path), { recursive: true });
  await writeFile(personal, 'original');
  await symlink(personal, managed, 'file');
  await setNativeSignInSource('antigravity', 'gugu');
  const login = await resolveHarnessConnection('antigravity', { forLogin: true });
  await writeFile(join(login.configRootEnv!.GEMINI_HOME, file), 'managed');
  expect(await readFile(personal, 'utf8')).toBe('original');
});

it('keeps separate Codex credentials intact and protects terminal sign-out', async () => {
  const terminal = process.env.CODEX_HOME!;
  await writeAuthAt(terminal, chatgptAuth('personal'));
  await writeAuthAt(vault('native'), chatgptAuth('own'));
  await setNativeSignInSource('codex', 'terminal');
  expect(await listHarnessConnections('codex')).toContainEqual(expect.objectContaining({ id: 'native', signInSource: 'terminal', terminal: true }));
  expect((await resolveHarnessConnection('codex')).credentialEnv?.[CODEX_NATIVE_AUTH_ROOT]).toBe(terminal);
  await expect(resolveHarnessConnection('codex', { forLogin: true })).rejects.toThrow(/terminal/i);
  await rename(join(terminal, 'auth.json'), join(terminal, 'saved.json'));
  expect(await listSignedInCodexAccounts()).toEqual([]);
  await expect(resolveHarnessConnection('codex')).rejects.toThrow(/terminal/i);
  await rename(join(terminal, 'saved.json'), join(terminal, 'auth.json'));
  await setNativeSignInSource('codex', 'gugu');
  expect(await listHarnessConnections('codex')).toContainEqual(expect.objectContaining({ id: 'native', signInSource: 'gugu', terminal: false }));
  expect((await resolveHarnessConnection('codex')).credentialEnv?.[CODEX_NATIVE_AUTH_ROOT]).toBe(vault('native'));
  expect(await readFile(join(terminal, 'auth.json'), 'utf8')).toBe(chatgptAuth('personal'));
});

it('refuses a source change while a subscription session is running', async () => {
  await listHarnessConnections('codex');
  state.working = true;
  await expect(setNativeSignInSource('codex', 'gugu')).rejects.toThrow(/close running sessions/i);
  expect((await listHarnessConnections('codex'))[0].signInSource).toBeUndefined();
});

it.skipIf(process.platform === 'darwin')('keeps a selected Claude account and allows returning to a terminal-only native connection', async () => {
  const terminal = process.env.CLAUDE_CONFIG_DIR!;
  await writeClaudeSignIn(terminal, 'terminal', claudeCredential('personal', 100));
  const other = await createHarnessConnection({ providerId: 'claude', kind: 'account' });
  await writeClaudeSignIn(claudeVault(other.id), 'work', claudeCredential('job', 200));
  await selectHarnessConnection('claude', other.id);
  await setNativeSignInSource('claude', 'terminal');
  expect((await resolveHarnessConnection('claude')).connectionId).toBe(other.id);
  await assertHarnessConnectionSelectable('claude', 'native');
  await selectHarnessConnection('claude', 'native');
  const view = (await resolveHarnessConnection('claude')).configRootEnv!.CLAUDE_CONFIG_DIR;
  expect(await accessAt(view)).toBe('personal');
  await setNativeSignInSource('claude', 'gugu');
  expect(await accessAt(claudeVault(other.id))).toBe('job');
  expect(await accessAt(terminal)).toBe('personal');
  await selectHarnessConnection('claude', other.id);
  expect(await accessAt(state.claudeRoot)).toBe('job');
});

it.skipIf(process.platform === 'darwin')('refuses a redirected reference directory without changing the source', async () => {
  const terminal = process.env.CLAUDE_CONFIG_DIR!;
  await writeClaudeSignIn(terminal, 'terminal', claudeCredential('personal', 100));
  const view = claudeVault('terminal-reference');
  await mkdir(dirname(view), { recursive: true });
  await symlink(terminal, view, process.platform === 'win32' ? 'junction' : 'dir');
  await expect(setNativeSignInSource('claude', 'terminal')).rejects.toThrow(/must not be a link/i);
  expect(await accessAt(terminal)).toBe('personal');
  expect((await resolveHarnessConnection('claude')).configRootEnv).toBeUndefined();
});

it('does not accept a leftover API key when the selected Codex login mode is signed out', async () => {
  const terminal = process.env.CODEX_HOME!;
  await writeAuthAt(terminal, JSON.stringify({ auth_mode: 'chatgpt', OPENAI_API_KEY: 'unused-key' }));
  await expect(setNativeSignInSource('codex', 'terminal')).rejects.toThrow(/terminal/i);
  expect((await listHarnessConnections('codex'))[0].signInSource).toBeUndefined();
});

it('rejects a signed-out Codex terminal before stopping sessions or changing the working default', async () => {
  const { switchSubscription } = await import('../sessions/subscription-switch');
  const { stopExactSessionpageSession } = await import('../sessions/session-transport-stop');
  const terminal = process.env.CODEX_HOME!;
  await writeAuthAt(terminal, chatgptAuth('personal'));
  await setNativeSignInSource('codex', 'terminal');
  const work = await createHarnessConnection({ providerId: 'codex', kind: 'account' });
  await writeAuthAt(vault(work.id), chatgptAuth('work'));
  await selectHarnessConnection('codex', work.id);
  const before = await sessionAuth();
  expect(before).toMatchObject({ connectionId: work.id, token: 'access-work-r1' });
  await rm(join(terminal, 'auth.json'));
  state.working = true;
  rotate.mockClear();
  vi.mocked(stopExactSessionpageSession).mockClear();
  await expect(switchSubscription('codex', 'native', {}, { stopBusySessions: true })).rejects.toThrow(/terminal/i);
  expect(rotate).not.toHaveBeenCalled();
  expect(stopExactSessionpageSession).not.toHaveBeenCalled();
  await expect(selectHarnessConnection('codex', 'native')).rejects.toThrow(/terminal/i);
  expect(await sessionAuth()).toEqual(before);
  expect((await listHarnessConnections('codex')).find(row => row.current)?.id).toBe(work.id);
});

it.skipIf(process.platform === 'darwin').each(terminalCases)('revalidates $provider before switching to a missing terminal login', async ({ provider, key, directory, file }) => {
  const root = join(state.home, 'terminal', directory);
  vi.stubEnv(key, root);
  const path = join(root, file);
  await mkdir(dirname(path), { recursive: true });
  await writeFile(path, JSON.stringify(provider === 'claude'
    ? { claudeAiOauth: { accessToken: 'fake' } } : { token: { refresh_token: 'fake' } }));
  await setNativeSignInSource(provider, 'terminal');
  await assertHarnessConnectionSelectable(provider, 'native');
  await rm(path);
  await expect(assertHarnessConnectionSelectable(provider, 'native')).rejects.toThrow(/terminal/i);
  await expect(selectHarnessConnection(provider, 'native')).rejects.toThrow(/terminal/i);
});
