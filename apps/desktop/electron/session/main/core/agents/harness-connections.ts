import { createHash, randomUUID } from 'node:crypto';
import { homedir } from 'node:os';
import { realpath, rename, rm } from 'node:fs/promises';
import { join } from 'node:path';
import { app } from 'electron';
import { eq } from 'drizzle-orm';
import { pluginRegistry, requireNativeHome } from '@gugu/session-plugins/agents';
import type { AgentRunContext } from '@gugu/session-core/agents/agent-run-context';
import type {
  CreateHarnessConnection,
  HarnessConnection,
} from '@gugu/session-core/workspace-server/agent-config';
import { providerAccountRegistry as registry } from '@main/core/provider-accounts/provider-account-registry-instance';
import { db } from '@main/db/client';
import { sessions } from '@main/db/schema';
import { log } from '@main/lib/logger';
import { SubscriptionSessionsBusyError } from '@main/core/sessions/subscription-sessions-busy';
import {
  activateClaudeAccount,
  copyClaudeUpgradeSignIn,
  restoreClaudeTerminalForMigration,
  claudeCredentialRoot,
  claudeSignInSaved,
  ensureClaudeVault,
  type ClaudeAuthSlotPaths,
} from './claude-auth-slot';
import { createClaudeCredentialStore, type ClaudeCredentialStore } from './claude-credential-store';
import { nativeHomeRoot, readAgentHomeMarker, resolveAgentHome } from '@gugu/session-core/agents/plugins/helpers';
import {
  copyCodexUpgradeSignIn,
  assertCodexFileCredentialStore,
  codexAccountUsesLegacyRoot,
  bindLegacyCodexRootForLogin,
  clearCodexLegacyAccountBinding,
  ensureCodexVault,
  type CodexAuthSlotPaths,
} from './codex-auth-slot';
import {
  CLAUDE_CONNECTION_UNSET_ENV,
  CODEX_CONNECTION_UNSET_ENV,
} from './harness-connection-launch';
import { customModelRefFromOption } from '@gugu/session-core/models/custom-model';
import { migrateCustomModelConnections } from './custom-models';
import { reportAgentHomeMigrationFailure } from '../../../../foundation/error-summary-reporting-host';
import { loginShellEnv } from '@main/utils/userEnv';
import { nativeConfigRoot } from './native-config-root';
import { nativeCodexApiKey, nativeCodexAuthEnvironment, readNativeCodexOAuth } from './codex-native-auth-source';
import { withCodexNativeAuthLease } from './codex-native-auth-lease';
import { reconcileCodexNativeReference } from './codex-native-auth-migration';
import { planFromAuthJson } from '@gugu/session-plugins/agents/codex-auth';
import { CODEX_NATIVE_AUTH_ROOT, codexOAuthIdentity } from '@gugu/core/local/codex-native-auth.mjs';
import { detachTerminalProfile, hasLinkedSignIn, terminalProfile } from './terminal-sign-in';
import { ANTIGRAVITY_ACCOUNT_ENV, antigravitySignInSaved, ensureAntigravityVault } from './antigravity-auth-slot';

/** Subscription selection and credential routing for installed harnesses. */

type Provider = 'claude' | 'codex';

const namespace = (providerId: string) => `harness:${providerId}`;

type PrepareMigration = (providerId: string) => Promise<void>;
let migrationPreparation: PrepareMigration | undefined;

export function setSubscriptionMigrationPreparation(prepare: PrepareMigration): void {
  migrationPreparation = prepare;
}

async function prepareMigration(providerId: Provider): Promise<void> {
  if (!migrationPreparation) throw new Error('Harness subscription migration is not wired');
  await migrationPreparation(providerId);
}

/** Claude / Codex:账号连接 + API 连接,换凭据的代码逐家写(下面那一整套)。 */
function isAccountProvider(providerId: string): providerId is Provider {
  return providerId === 'claude' || providerId === 'codex';
}

function vendorKeyOf(providerId: string) {
  const auth = pluginRegistry.get(providerId)?.capabilities.auth;
  return auth?.kind === 'supported' ? auth.vendorKey : undefined;
}

/** 这一家能不能有连接 —— 只有主进程这一处判。 */
export function harnessHasConnections(providerId: string): boolean {
  return providerId === 'antigravity' || isAccountProvider(providerId) || vendorKeyOf(providerId) !== undefined;
}

function supported(providerId: string): void {
  if (!harnessHasConnections(providerId)) throw new Error('Connection management is unavailable for this harness');
}

type StoredConnection = NonNullable<NonNullable<Awaited<ReturnType<typeof registry.getAccount>>>['meta']>['harnessConnection'];

function connectionView(row: { accountId: string; isDefault: boolean; meta?: { displayName?: string; credentialSource?: string; harnessConnection?: StoredConnection } | null }): HarnessConnection {
  return {
    id: row.accountId,
    kind: row.meta?.credentialSource === 'vendor-key' || row.meta?.harnessConnection?.kind === 'account' ? 'account' : 'native',
    name: row.meta?.displayName ?? '',
    current: row.isDefault,
    ...(row.accountId === 'native' && row.meta?.harnessConnection?.signInSource
      ? { signInSource: row.meta.harnessConnection.signInSource, terminal: row.meta.harnessConnection.signInSource === 'terminal' } : {}),
  };
}

async function ensureNative(providerId: string): Promise<void> {
  if (await registry.getAccount(namespace(providerId), 'native')) return;
  await registry.upsertAccount({
    providerId: namespace(providerId),
    accountId: 'native',
    meta: { harnessConnection: { kind: 'native' } },
  });
}

export async function listHarnessConnections(providerId: string): Promise<HarnessConnection[]> {
  supported(providerId);
  migrateCustomModelConnections();
  await ensureNative(providerId);
  if (providerId === 'codex') await reconcileNativeCodex();
  const current = providerId === 'codex' ? await defaultConnectionId('codex') : undefined;
  const codexTerminal = providerId === 'codex' ? { terminal: await codexUsesTerminal() } : {};
  return (await registry.listAccounts(namespace(providerId)))
    .filter((row) => !row.meta?.harnessConnection?.removed && (row.meta?.harnessConnection?.kind !== 'api-key' || row.meta.credentialSource === 'vendor-key'))
    .map(row => {
      const view = { ...connectionView(current ? { ...row, isDefault: row.accountId === current } : row), ...row.accountId === 'native' ? codexTerminal : {} };
      if (providerId !== 'antigravity') return view;
      return { ...view, ...view.id === 'native' ? { kind: 'account' as const } : {}, ...isNumberedName(providerId, view.name) ? { name: '' } : {} };
    });
}

function numberedName(providerId: string, count: number): string {
  return `${pluginRegistry.get(providerId)!.metadata.name} ${count}`;
}

/** Antigravity accounts were once auto-named like this; such a name was never chosen, so the row shows the email instead. */
function isNumberedName(providerId: string, name: string): boolean {
  const prefix = `${pluginRegistry.get(providerId)!.metadata.name} `;
  return name.startsWith(prefix) && /^[1-9]\d*$/.test(name.slice(prefix.length));
}

export async function createHarnessConnection(input: CreateHarnessConnection): Promise<HarnessConnection> {
  supported(input.providerId);
  const vendor = vendorKeyOf(input.providerId);
  if (vendor ? !input.apiKey : input.apiKey) throw new Error(vendor ? 'An API key is required' : 'Account sign-in cannot include API credentials');
  const id = randomUUID();
  // An unnamed Antigravity account is titled by its signed-in email (Models row `defaultName`): a numbered name would
  // hide that two rows are one Google account.
  const name = input.name || (input.providerId === 'antigravity' ? ''
    : numberedName(input.providerId, (await listHarnessConnections(input.providerId)).length));
  if (input.providerId === 'codex') await ensureCodexVault(vaultRoot('codex', id));
  else if (input.providerId === 'claude') await ensureClaudeVault(vaultRoot('claude', id));
  else if (input.providerId === 'antigravity') await ensureAntigravityVault(antigravityVaultRoot(id), antigravityManagedRoot());
  await registry.upsertAccount({
    providerId: namespace(input.providerId), accountId: id,
    ...(vendor ? { secret: input.apiKey } : {}),
    meta: { displayName: name, ...(vendor ? { credentialSource: 'vendor-key' } : {}), harnessConnection: { kind: vendor ? 'api-key' : 'account' } },
  });
  return { id, name, kind: 'account', current: false };
}

// A new OAuth attempt is private until the CLI has written a usable sign-in.
const codexDrafts = new Map<string, HarnessConnection & { expectedIdentity?: string; reauthenticateConnectionId?: string }>();
const completedCodexDrafts = new Map<string, string>();
let codexDraftOperations: Promise<unknown> = Promise.resolve();

function codexAccountOperation<T>(operation: () => Promise<T>): Promise<T> {
  const next = codexDraftOperations.then(operation);
  codexDraftOperations = next.catch(() => undefined);
  return next;
}

function codexIdentityDigest(identity: string): string {
  return createHash('sha256').update(identity).digest('hex');
}

export async function beginCodexAccountLogin(input: CreateHarnessConnection): Promise<HarnessConnection> {
  if (input.apiKey) throw new Error('Account sign-in cannot include API credentials');
  const scope = namespace('codex');
  const accounts = await registry.listAccounts(scope);
  const expectedIdentity = input.reauthenticateConnectionId
    ? await codexReauthenticationIdentity(input.reauthenticateConnectionId)
    : undefined;
  const draft: HarnessConnection = {
    id: randomUUID(), name: input.name || `Codex ${Math.max(1, accounts.length)}`, kind: 'account', current: false,
  };
  if (input.reauthenticateConnectionId) await assertCodexReauthenticationIdle(input.reauthenticateConnectionId);
  codexDrafts.set(draft.id, { ...draft, expectedIdentity, reauthenticateConnectionId: input.reauthenticateConnectionId });
  return draft;
}

async function assertCodexReauthenticationIdle(connectionId: string): Promise<void> {
  const { assertSubscriptionSessionsIdle, liveSessions } = await import('@main/core/sessions/subscription-migration');
  const live = (await defaultConnectionId('codex')) === connectionId ? liveSessions('codex') : [];
  assertSubscriptionSessionsIdle('codex', live, 'reauthenticate');
}

async function codexReauthenticationIdentity(connectionId: string): Promise<string | undefined> {
  const row = await registry.getAccount(namespace('codex'), connectionId);
  const connection = row?.meta?.harnessConnection;
  if (connection?.kind !== 'account' || connection.removed || connection.migratedTo) throw new Error('Connection no longer exists');
  const identity = await savedCodexIdentity(await codexConnectionCredentialRoot(connectionId));
  return identity ? codexIdentityDigest(identity) : connection.codexIdentity;
}

export function isCodexAccountDraft(providerId: string, connectionId: string | undefined): connectionId is string {
  return providerId === 'codex' && connectionId !== undefined && codexDrafts.has(connectionId);
}

async function discardCodexDraft(connectionId: string): Promise<null> {
  codexDrafts.delete(connectionId);
  await rm(connectionHome('codex', connectionId), { recursive: true, force: true });
  return null;
}

async function reuseCodexAccount(root: string, identity: string, reauthenticateConnectionId: string | undefined): Promise<string | undefined> {
  const scope = namespace('codex');
  const codexIdentity = codexIdentityDigest(identity);
  const accounts = (await registry.listAccounts(scope))
    .filter(row => row.meta?.harnessConnection?.kind === 'account' && !row.meta.harnessConnection.migratedTo &&
      (!reauthenticateConnectionId || row.accountId === reauthenticateConnectionId && !row.meta.harnessConnection.removed))
    .sort((a, b) => Number(Boolean(a.meta?.harnessConnection?.removed)) - Number(Boolean(b.meta?.harnessConnection?.removed)) ||
      Number(b.isDefault) - Number(a.isDefault) || b.updatedAt - a.updatedAt);
  for (const row of accounts) {
    const stored = row.meta?.harnessConnection;
    const existing = stored?.removed ? vaultRoot('codex', row.accountId) : await codexConnectionCredentialRoot(row.accountId);
    let saved: string | null;
    try { saved = await savedCodexIdentity(existing); }
    catch {
      log.warn('Could not read a previous Codex sign-in while matching accounts', { connectionId: row.accountId });
      continue;
    }
    const priorDigest = saved ? codexIdentityDigest(saved) : stored?.codexIdentity;
    const unusedTarget = !priorDigest && row.accountId === reauthenticateConnectionId;
    if (!unusedTarget && priorDigest !== codexIdentity) continue;
    await ensureCodexVault(existing);
    await withCodexAccountFile(existing, async (authFile) => {
      const currentIdentity = await savedCodexIdentity(existing);
      if (currentIdentity && currentIdentity !== identity) throw new Error('The Codex account changed during sign-in');
      // A turn can start while the browser is open or while the credential lease is held elsewhere.
      await assertCodexReauthenticationIdle(row.accountId);
      await rename(join(root, 'auth.json'), authFile);
      // An active row already owns this identity. Replacing its file is the only persistent change.
      if (stored?.removed) {
        await registry.upsertAccount({ providerId: scope, accountId: row.accountId,
          meta: { ...row.meta, harnessConnection: { kind: 'account', codexIdentity, removed: false } } });
      }
    });
    return row.accountId;
  }
  return undefined;
}

function settleCodexDraft(connectionId: string, cancelled: boolean): Promise<string | null> {
  return codexAccountOperation(async () => {
    const draft = codexDrafts.get(connectionId);
    if (!draft) return null;
    const root = vaultRoot('codex', connectionId);
    const identity = await savedCodexIdentity(root);
    if (!identity) return cancelled ? discardCodexDraft(connectionId) : null;

    const codexIdentity = codexIdentityDigest(identity);
    if (draft.expectedIdentity && draft.expectedIdentity !== codexIdentity) {
      if (cancelled) return discardCodexDraft(connectionId);
      throw new Error('Sign in with the ChatGPT account originally used for this connection');
    }
    const existing = await reuseCodexAccount(root, identity, draft.reauthenticateConnectionId).catch((error: unknown) => {
      if (cancelled && error instanceof SubscriptionSessionsBusyError) return null;
      throw error;
    });
    if (existing === null) return discardCodexDraft(connectionId);
    if (draft.reauthenticateConnectionId && !existing) {
      if (cancelled) return discardCodexDraft(connectionId);
      throw new Error('The Codex connection changed during sign-in');
    }
    const canonical = existing ?? connectionId;
    if (existing) {
      completedCodexDrafts.set(connectionId, existing);
      // Credentials and the canonical ID are committed; a Windows process can still hold the draft directory.
      void discardCodexDraft(connectionId).catch((error: NodeJS.ErrnoException) => {
        log.warn('Could not remove the completed Codex sign-in draft', { code: error.code });
      });
    } else {
      await registry.upsertAccount({ providerId: namespace('codex'), accountId: canonical,
        meta: { displayName: draft.name, harnessConnection: { kind: 'account', codexIdentity } } });
      codexDrafts.delete(connectionId);
    }
    log.info('Codex subscription sign-in saved', { connectionId: canonical });
    return canonical;
  });
}

async function withCodexAccountFile<T>(root: string, work: (authFile: string) => Promise<T>): Promise<T> {
  const authFile = join(await realpath(root), 'auth.json');
  const leaseKey = await realpath(authFile).catch((error: NodeJS.ErrnoException) => {
    if (error.code !== 'ENOENT') throw error;
    return authFile;
  });
  return withCodexNativeAuthLease(join(homedir(), '.gugu-codex-native-auth-operations'), leaseKey, () => work(authFile));
}

export function completeCodexAccountLogin(connectionId: string): Promise<string | null> {
  return settleCodexDraft(connectionId, false);
}

export function cancelCodexAccountLogin(connectionId: string): Promise<string | null> {
  return settleCodexDraft(connectionId, true);
}

export function canonicalCodexConnectionId(connectionId: string): string {
  return completedCodexDrafts.get(connectionId) ?? connectionId;
}

function usableCodexIdentity(auth: Record<string, unknown> | null): string | null {
  const tokens = auth?.tokens as { access_token?: unknown } | undefined;
  return typeof tokens?.access_token === 'string' && tokens.access_token.trim() ? codexOAuthIdentity(auth) : null;
}

async function savedCodexIdentity(root: string): Promise<string | null> {
  return usableCodexIdentity(await readNativeCodexOAuth(root));
}

type SignedInCodexAccount = HarnessConnection & { plan: string };

export async function listSignedInCodexAccounts(): Promise<SignedInCodexAccount[]> {
  const scope = namespace('codex');
  await ensureNative('codex');
  // The terminal's own `codex login` is the `native` connection: a sign-in like any other, so it is listed by the same rule.
  const rows = (await registry.listAccounts(scope)).filter(row => {
    const connection = row.meta?.harnessConnection;
    return (row.accountId === 'native' || connection?.kind === 'account') && !connection?.removed && !connection?.migratedTo;
  });
  const selected = await defaultConnectionId('codex');
  const terminal = await codexUsesTerminal() ? nativeConfigRoot('codex', { ...process.env, ...loginShellEnv() }) : null;
  // The saved identity is read only from each connection's own sign-in. A damaged one cannot hide the others.
  const accounts = await Promise.all(rows.map(async row => {
    try {
      const personal = row.accountId === 'native' && terminal ? await readNativeCodexOAuth(terminal) : null;
      if (!personal && row.meta?.harnessConnection?.signInSource === 'terminal') return null;
      const auth = personal ?? await readNativeCodexOAuth(await codexConnectionCredentialRoot(row.accountId));
      const identity = usableCodexIdentity(auth);
      if (!identity) return null;
      const plan = planFromAuthJson(auth);
      return { identity, connection: { ...connectionView(row), current: row.accountId === selected,
        plan: plan.payer === 'subscription' ? plan.plan ?? 'ChatGPT' : 'ChatGPT' } };
    } catch {
      log.warn('Could not read Codex subscription sign-in', { connectionId: row.accountId });
      return null;
    }
  }));
  const distinct = new Map<string, SignedInCodexAccount>();
  for (const account of accounts) {
    if (account && (!distinct.has(account.identity) || account.connection.current)) distinct.set(account.identity, account.connection);
  }
  return [...distinct.values()];
}

/** Rename metadata on this device; never rewrite credentials or the selected account. */
export async function renameHarnessConnection(input: { providerId: string; connectionId: string; name: string }): Promise<HarnessConnection> {
  supported(input.providerId);
  const name = input.name.trim();
  if (!name || name.length > 80) throw new Error('Connection name must contain 1–80 characters');
  const scope = namespace(input.providerId);
  const target = await registry.getAccount(scope, input.connectionId);
  if (!target || target.meta?.harnessConnection?.removed) throw new Error('Connection no longer exists');
  const renamed = await registry.renameAccount(scope, input.connectionId, name);
  if (renamed.meta?.harnessConnection?.removed) throw new Error('Connection no longer exists');
  return connectionView(renamed);
}

export async function selectHarnessConnection(
  providerId: string,
  connectionId: string,
  options: { nativeEnv?: Record<string, string | undefined> } = {}
): Promise<void> {
  supported(providerId);
  await ensureNative(providerId);
  await applyHarnessSelection(providerId, connectionId, options.nativeEnv);
}

async function applyHarnessSelection(
  providerId: string,
  connectionId: string,
  nativeEnv: Record<string, string | undefined> | undefined,
): Promise<void> {
  const target = await registry.getAccount(namespace(providerId), connectionId);
  if (!target || target.meta?.harnessConnection?.removed && !(providerId === 'antigravity' && connectionId === 'native')) throw new Error('Connection no longer exists');
  if (connectionId === 'native' && target.meta?.harnessConnection?.signInSource === 'terminal') {
    await assertTerminalSignInAvailable(providerId);
  }
  if (providerId === 'claude' && target.meta?.harnessConnection?.kind !== 'api-key') {
    const paths = claudeSlotPaths(nativeEnv);
    paths.allowEmptyNative = target.meta?.harnessConnection?.signInSource === 'terminal';
    await activateClaudeAccount(paths, await accountConnectionIds(providerId), connectionId, await defaultConnectionId(providerId));
  }
  if (!(await registry.setDefaultAccount(namespace(providerId), connectionId))) {
    throw new Error('Connection no longer exists');
  }
}

/**
 * 切换前先看换不换得成(连接还在、它的登录还存着、Codex 的凭据在文件里):换不成就别先停掉在跑的会话,
 * 否则用户白白丢了进程、订阅还是旧的。只是预检,真正的切换仍在 `selectHarnessConnection` 里再判一次。
 */
export async function assertHarnessConnectionSelectable(
  providerId: string,
  connectionId: string,
  options: { nativeEnv?: Record<string, string | undefined> } = {}
): Promise<void> {
  supported(providerId);
  await ensureNative(providerId);
  const target = await registry.getAccount(namespace(providerId), connectionId);
  if (!target || target.meta?.harnessConnection?.removed && !(providerId === 'antigravity' && connectionId === 'native')) throw new Error('Connection no longer exists');
  if (connectionId === 'native' && target.meta?.harnessConnection?.signInSource === 'terminal') {
    return assertTerminalSignInAvailable(providerId);
  }
  if (providerId === 'antigravity') {
    if (connectionId === 'native' || await antigravitySignInSaved(antigravityVaultRoot(connectionId))) return;
    throw new Error('The selected Antigravity account has no saved sign-in; sign in to it again');
  }
  if (target.meta?.credentialSource === 'vendor-key' || !isAccountProvider(providerId)) return;
  if (providerId === 'codex') {
    // Returning to the native connection is also how the user returns to a signed-out state.
    if (connectionId === 'native') return;
    if (await hasSelectableCodexSignIn(connectionId)) return;
  } else if ((await claudeConnectionCredentialRoot(connectionId, options.nativeEnv)) === 'native'
    || await claudeSignInSaved(claudeSlotPaths(options.nativeEnv), connectionId)) return;
  throw new Error(`The selected ${providerId === 'codex' ? 'Codex' : 'Claude'} account has no saved sign-in; sign in to it again`);
}

async function hasSelectableCodexSignIn(connectionId: string): Promise<boolean> {
  const auth = await readNativeCodexOAuth(await codexConnectionCredentialRoot(connectionId));
  const tokens = auth?.tokens as { access_token?: unknown } | undefined;
  return Boolean(codexOAuthIdentity(auth) && typeof tokens?.access_token === 'string' && tokens.access_token.trim());
}

/**
 * 任何连接都能删(#2507,owner 2026-11-12「删掉最后一个连接要能回到『没有』」)。删的是当前连接 ⇒ 先落回原生
 * (CLI 自己那一份;界面上它真有东西才列,没有就是「没有」),再拿掉它 —— ❌ 要人先切走:只剩它一个、
 * 原生又不列的时候根本没处可切。有别的连接也一样落回原生,❌ 替人挑下一个。
 *
 * 落回原生是一次切换:在跑的会话、「有会话在忙就不切」那道护栏归调用方(宿主先走 `switchSubscription`),
 * 这里只保证删完之后默认连接不会是一条已删的。
 */
export async function removeHarnessConnection(
  providerId: string,
  connectionId: string,
  options: { nativeEnv?: Record<string, string | undefined> } = {}
): Promise<void> {
  supported(providerId);
  if (connectionId === 'native') await assertNativeSignOutAllowed(providerId);
  if (connectionId === 'native' && providerId !== 'antigravity') throw new Error('The existing CLI configuration cannot be removed');
  if (providerId === 'codex') {
    return codexAccountOperation(async () => {
      const scope = namespace('codex');
      const target = await registry.getAccount(scope, connectionId);
      const connection = target?.meta?.harnessConnection;
      if (!target || connection?.kind !== 'account' || connection.removed) throw new Error('Connection no longer exists');
      const root = await codexConnectionCredentialRoot(connectionId);
      const vault = vaultRoot('codex', connectionId);
      const identity = await savedCodexIdentity(root);
      if (target.isDefault) await selectHarnessConnection('codex', 'native', options);
      for (const path of new Set([root, vault])) {
        await withCodexAccountFile(path, authFile => rm(authFile, { force: true })).catch((error: NodeJS.ErrnoException) => {
          if (error.code !== 'ENOENT') throw error;
        });
      }
      await clearCodexLegacyAccountBinding(codexSlotPaths(), connectionId);
      await registry.retireAccount(scope, connectionId, { ...target.meta, harnessConnection: {
        ...connection, removed: true, codexIdentity: identity ? codexIdentityDigest(identity) : connection.codexIdentity,
      } });
    });
  }
  const target = await registry.getAccount(namespace(providerId), connectionId);
  if (!target || target.meta?.harnessConnection?.removed) throw new Error('Connection no longer exists');
  if (target.isDefault) await selectHarnessConnection(providerId, 'native', options);
  // 只从列表里拿掉:保管目录里的登录仍归它,用户根里要是正好是它的账号,换走时还得写回去。API Key 连接的 key 随这一步删掉。
  await registry.retireAccount(namespace(providerId), connectionId,
    { ...target.meta, harnessConnection: { ...target.meta!.harnessConnection!, removed: true } });
}

/**
 * 登录进程跑在哪个连接上(#2507)。Claude / Codex 登的是指名的那个账号连接(原样)。
 * 其余家的账号只有它 CLI 自己那一份 ⇒ 恒是原生:CLI 自己的目录,❌ 默认连接 —— 选着一把 API Key 时,
 * 那把 key(环境变量 / 参数 / 「这是 API Key」的标记)也不进登录进程。没有连接的家原样(它的 run context 不看这一格)。
 */
export function harnessLoginConnectionId(providerId: string, connectionId: string | undefined): string | undefined {
  return vendorKeyOf(providerId) ? 'native' : connectionId;
}

function connectionHome(providerId: Provider, id: string): string {
  return join(app.getPath('userData'), 'harness-connections', providerId, id === 'native' ? 'managed-native' : id);
}

/** 连接的保管目录:布局与用户根相同(`<连接 home>/.claude` / `.codex`),登录与用量读取以它为配置根。 */
function vaultRoot(providerId: Provider, id: string): string {
  return join(connectionHome(providerId, id), requireNativeHome(providerId).userPath);
}

/**
 * 单一目录之前,Claude 账号 / API 连接上的会话跑在连接自己的配置根里,记录也在那里(就是今天的保管目录)。
 * 旧记录仍可从保管目录读取；不再在启动时向终端配置根搬运。原生连接与 Codex ⇒ null。
 */
export function connectionConfigRoot(providerId: string, connectionId: string): string | null {
  if (providerId !== 'claude' || connectionId === 'native') return null;
  return vaultRoot('claude', connectionId);
}

function managedHome(providerId: Provider) {
  const bundle = pluginRegistry.get(providerId)!.capabilities.sessionBundle!;
  return resolveAgentHome({ providerId, injectionMode: bundle.injectionMode, configRoot: bundle.configRoot,
    guguHome: process.env.GUGU_HOME ?? '', osHomeDir: homedir(), sourceEnv: process.env })!;
}

export function managedConfigRoot(providerId: Provider): string {
  return managedHome(providerId).configRoot;
}

type SourceProvider = Provider | 'antigravity';

async function explicitSource(provider: string) {
  return (await registry.getAccount(namespace(provider), 'native'))?.meta?.harnessConnection?.signInSource;
}

const terminalRoot = (provider: Exclude<SourceProvider, 'codex'>) =>
  provider === 'claude' ? vaultRoot('claude', 'terminal-reference') : antigravityVaultRoot('terminal-reference');

async function resolveTerminalProfile(provider: 'claude' | 'antigravity', input: HarnessConnectionInput): Promise<Partial<AgentRunContext>> {
  if (input.forLogin) throw new Error('Manage this sign-in in your terminal. Switch to Gugu storage to sign in here.');
  if (process.platform !== 'win32' && process.platform !== 'linux') {
    throw new Error('Terminal sign-in needs a file-backed CLI on Windows or Linux. macOS Keychain is unsupported.');
  }
  // Use the same terminal profile for validation and every subsequent launch, independent of per-CLI settings.
  const env = { ...process.env, ...loginShellEnv() };
  const root = terminalRoot(provider);
  const descriptor = provider === 'claude' ? requireNativeHome(provider) : pluginRegistry.get(provider)!.capabilities.sessionBundle!.configRoot!;
  const managed = provider === 'claude' ? managedConfigRoot(provider) : antigravityManagedRoot();
  await terminalProfile(provider, root, managed, nativeHomeRoot(descriptor, env, homedir()));
  return {
    connectionId: 'native', credentialHome: join(root, '..'), configRootEnv: { [descriptor.envVar]: root },
    ...(provider === 'claude' ? { unsetEnv: [...CLAUDE_CONNECTION_UNSET_ENV] }
      : { credentialEnv: { ...ANTIGRAVITY_ACCOUNT_ENV }, unsetEnv: ['GEMINI_API_KEY', 'GOOGLE_API_KEY'] }),
  };
}

export async function assertNativeSignOutAllowed(provider: string) {
  if (await explicitSource(provider) === 'terminal') {
    throw new Error('Manage this sign-in in your terminal. Switch to Gugu storage to disconnect it here.');
  }
}

// A saved preference alone says nothing about whether the terminal is still signed in.
// Check the same source when opting in, before stopping sessions, and on direct selection.
async function assertTerminalSignInAvailable(provider: string): Promise<void> {
  if (provider === 'codex') {
    const env = { ...process.env, ...loginShellEnv() };
    await assertCodexFileCredentialStore(nativeConfigRoot('codex', env));
    if (!await codexTerminalSignedIn(env)) throw new Error('Sign in to Codex in the terminal first.');
  } else if (provider === 'claude' || provider === 'antigravity') {
    await resolveTerminalProfile(provider, {});
  } else {
    throw new Error('Terminal sign-in is unavailable for this CLI.');
  }
}

const changingSource = new Set<string>();

/** Changing a sign-in never selects another account or runs a login, logout or import. */
export async function setNativeSignInSource(provider: SourceProvider, source: 'terminal' | 'gugu') {
  if (changingSource.has(provider)) throw new Error('A sign-in source change is in progress.');
  changingSource.add(provider);
  try {
    const { liveSessions } = await import('@main/core/sessions/subscription-migration');
    if (liveSessions(provider).length) throw new Error('Close running sessions for this CLI before changing sign-in source.');
    await ensureNative(provider);
    if (source === 'terminal') await assertTerminalSignInAvailable(provider);
    if (source === 'gugu' && provider !== 'codex' && await explicitSource(provider) === 'terminal') {
      await detachTerminalProfile(provider, terminalRoot(provider));
    }
    registry.setNativeSignInSource(namespace(provider), source);
  } finally {
    changingSource.delete(provider);
  }
}

/** Whether Codex's native connection is the terminal's own sign-in: it is, unless first run was answered with a separate one. */
async function codexUsesTerminal(): Promise<boolean> {
  const source = await explicitSource('codex');
  if (source) return source === 'terminal';
  // An unreadable record gives no answer: the import page reports it, and a session starts as it did before first run asked.
  const marker = await readAgentHomeMarker(managedHome('codex')).catch(() => null);
  return marker?.signInSource !== 'gugu';
}

/** First run: whether the terminal holds a Codex sign-in that the native connection could use as it is. Reads only. */
export async function codexTerminalSignedIn(env: Record<string, string | undefined>): Promise<boolean> {
  const auth = await readNativeCodexOAuth(nativeConfigRoot('codex', env));
  return Boolean(usableCodexIdentity(auth) || nativeCodexApiKey(auth));
}

function codexSlotPaths(_env?: Record<string, string | undefined>): CodexAuthSlotPaths {
  return {
    nativeRoot: managedConfigRoot('codex'),
    vaultRoot: (id) => vaultRoot('codex', id),
    backupDir: join(app.getPath('userData'), 'harness-connections', 'codex', 'unrecognized-sign-ins'),
    liveStateFile: join(app.getPath('userData'), 'harness-connections', 'codex', 'managed-live-account.json'),
  };
}

let claudeStore: ClaudeCredentialStore | null = null;

function claudeSlotPaths(_env?: Record<string, string | undefined>): ClaudeAuthSlotPaths {
  const nativeRoot = managedConfigRoot('claude');
  claudeStore ??= createClaudeCredentialStore();
  return {
    nativeRoot, nativeGlobalConfig: join(nativeRoot, '.claude.json'), nativeSuffixed: true,
    vaultRoot: (id) => vaultRoot('claude', id),
    backupDir: join(app.getPath('userData'), 'harness-connections', 'claude', 'unrecognized-sign-ins'),
    liveStateFile: join(app.getPath('userData'), 'harness-connections', 'claude', 'managed-live-account.json'),
    store: claudeStore,
  };
}

async function defaultConnectionId(providerId: Provider): Promise<string> {
  const id = await registry.getDefaultAccountId(namespace(providerId));
  const row = id ? await registry.getAccount(namespace(providerId), id) : null;
  return row?.meta?.harnessConnection?.migratedTo ? 'native' : id ?? 'native';
}

let nativeReconciliation: Promise<boolean> | undefined;
function reconcileNativeCodex(nativeEnv?: Record<string, string | undefined>): Promise<boolean> {
  if (nativeReconciliation) return nativeReconciliation;
  const env = nativeEnv ?? { ...process.env, ...loginShellEnv() };
  const paths = codexSlotPaths();
  const sourceRoot = nativeConfigRoot('codex', env);
  const work = (async () => {
    // A separate sign-in in Gugu is never merged into the terminal's.
    if (await explicitSource('codex') || !await codexUsesTerminal()) return false;
    // An unsupported native store is not a file candidate. Explicit native status/login still reports its diagnostic;
    // it must not prevent using an unrelated Gugu account or merge a stale auth.json from that store.
    try { await assertCodexFileCredentialStore(sourceRoot); } catch { return false; }
    return reconcileCodexNativeReference({ sourceRoot, managedRoot: paths.nativeRoot,
    stateRoot: join(app.getPath('userData'), 'harness-connections', 'codex'), vaultRoot: paths.vaultRoot,
    rows: () => registry.listAccounts(namespace('codex')),
    commit: async value => {
      await registry.commitCodexNativeReference(value);
      if (value.aliases.length) log.info('Codex sign-ins merged into the existing CLI configuration', {
        merged: value.aliases, kept: value.retained.map(row => row.id), selected: value.defaultId,
      });
    },
    beforeMove: () => prepareMigration('codex'),
    });
  })();
  nativeReconciliation = work;
  void work.finally(() => { if (nativeReconciliation === work) nativeReconciliation = undefined; }).catch(() => undefined);
  return work;
}

/** `native` 与账号连接，含可能仍拥有旧版保留凭据的已移除连接。 */
async function accountConnectionIds(providerId: Provider): Promise<string[]> {
  return (await registry.listAccounts(namespace(providerId)))
    .filter((row) => (row.meta?.harnessConnection?.kind ?? 'native') !== 'api-key')
    .map((row) => row.accountId);
}

async function claudeConnectionCredentialRoot(
  connectionId: string, nativeEnv?: Record<string, string | undefined>
): Promise<'native' | 'vault'> {
  return claudeCredentialRoot(claudeSlotPaths(nativeEnv), await accountConnectionIds('claude'), connectionId, await defaultConnectionId('claude'));
}

async function codexConnectionCredentialRoot(connectionId: string): Promise<string> {
  const paths = codexSlotPaths();
  return await codexAccountUsesLegacyRoot(paths, () => accountConnectionIds('codex'), connectionId)
    ? paths.nativeRoot : paths.vaultRoot(connectionId);
}

type HarnessConnectionInput = {
  connectionId?: string;
  sessionId?: string;
  sourceSessionId?: string;
  /** 解析「用户自己的配置根」用的 env(含用户 shell 里导出的 `CLAUDE_CONFIG_DIR` / `CODEX_HOME`)。 */
  nativeEnv?: Record<string, string | undefined>;
  forLogin?: boolean;
};

/** Resolved exclusively on the credential-owning machine, never in a renderer. */
export async function resolveHarnessConnection(
  providerId: string,
  input: HarnessConnectionInput = {},
): Promise<Partial<AgentRunContext>> {
  if (changingSource.has(providerId)) throw new Error('A sign-in source change is in progress.');
  if (providerId === 'antigravity') return resolveAntigravityConnection(input);
  if (!isAccountProvider(providerId)) {
    const vendor = vendorKeyOf(providerId);
    if (!vendor) return {};
    migrateCustomModelConnections();
    const id = input.connectionId ?? (await registry.getDefaultAccountId(namespace(providerId))) ?? 'native';
    if (id === 'native') return {};
    const row = await registry.getAccount(namespace(providerId), id);
    if (row?.meta?.credentialSource !== 'vendor-key') throw new Error('The vendor account is unavailable');
    const secret = await registry.resolveSecret(namespace(providerId), id);
    if (!secret) throw new Error('The vendor account’s key is unavailable');
    return { connectionId: id, credentialEnv: Object.fromEntries(vendor.envVars.map((name) => [name, secret])), unsetEnv: [...vendor.unsetEnv], vendorKeyAccount: true };
  }
  await ensureNative(providerId);
  return resolveAccountHarnessConnection(providerId, input);
}

async function resolveAntigravityConnection(input: HarnessConnectionInput): Promise<Partial<AgentRunContext>> {
  await ensureNative('antigravity');
  const scope = namespace('antigravity');
  const id = (!input.sessionId ? input.connectionId : undefined) ?? await registry.getDefaultAccountId(scope) ?? 'native';
  const row = await registry.getAccount(scope, id);
  if (!row || row.meta?.harnessConnection?.removed && (id !== 'native' || input.forLogin)) throw new Error('The Antigravity account is unavailable');
  const native = id === 'native' && !row.meta?.harnessConnection?.removed;
  if (native) {
    const source = row.meta?.harnessConnection?.signInSource;
    if (source === 'terminal') return resolveTerminalProfile('antigravity', input);
    // An earlier first-run import may already point at a terminal token. Never use that link for a private login.
    if (source !== 'gugu') return { connectionId: id };
    if (!await hasLinkedSignIn('antigravity', antigravityManagedRoot())
        && !await antigravitySignInSaved(antigravityVaultRoot('managed-native'))) {
      return { connectionId: id, credentialEnv: { ...ANTIGRAVITY_ACCOUNT_ENV }, unsetEnv: ['GEMINI_API_KEY', 'GOOGLE_API_KEY'] };
    }
  }
  const root = antigravityVaultRoot(native ? 'managed-native' : id === 'native' ? 'signed-out' : id);
  await ensureAntigravityVault(root, antigravityManagedRoot());
  return { connectionId: id, credentialHome: join(root, '..'), configRootEnv: { GEMINI_HOME: root },
    credentialEnv: { ...ANTIGRAVITY_ACCOUNT_ENV }, unsetEnv: ['GEMINI_API_KEY', 'GOOGLE_API_KEY'] };
}

async function resolveAccountHarnessConnection(
  providerId: Provider,
  input: HarnessConnectionInput,
): Promise<Partial<AgentRunContext>> {
  // A conversation (including a side chat) uses Settings' selection. Explicit IDs are for named account operations.
  const requestedId = !input.sessionId && !(providerId === 'codex' && input.sourceSessionId) ? input.connectionId : undefined;
  const selectedId = providerId === 'codex' && requestedId ? canonicalCodexConnectionId(requestedId) : requestedId;
  const scope = namespace(providerId);
  if (isCodexAccountDraft(providerId, selectedId)) {
    const root = vaultRoot('codex', selectedId);
    if (input.forLogin) await ensureCodexVault(root);
    return { connectionId: selectedId, unsetEnv: [...CODEX_CONNECTION_UNSET_ENV],
      credentialHome: connectionHome('codex', selectedId), configRootEnv: { CODEX_HOME: root } };
  }
  let account = await registry.getAccount(scope, selectedId ?? (providerId === 'codex' ? await defaultConnectionId('codex') : undefined));
  if (account?.meta?.harnessConnection?.migratedTo) account = await registry.getAccount(scope, 'native');
  if (!account || providerId === 'codex' && (account.meta?.harnessConnection?.removed ||
      account.accountId !== 'native' && account.meta?.harnessConnection?.kind !== 'account')) {
    throw new Error(`The session’s subscription connection is unavailable (${scope}/${input.connectionId ?? 'default'})`);
  }
  const { accountId, meta } = account;
  return providerId === 'codex' ? resolveCodexConnection(accountId, meta?.harnessConnection, input) : resolveClaudeConnection(accountId, meta?.harnessConnection, input);
}

async function resolveClaudeConnection(
  id: string, details: StoredConnection, input: HarnessConnectionInput,
): Promise<Partial<AgentRunContext>> {
  if (id === 'native' && details?.signInSource === 'terminal') return resolveTerminalProfile('claude', input);
  const unset = details?.kind === 'account' || details?.signInSource === 'gugu' ? { unsetEnv: [...CLAUDE_CONNECTION_UNSET_ENV] } : {};
  if (input.sessionId || !input.connectionId || (await claudeConnectionCredentialRoot(id, input.nativeEnv)) === 'native') {
    return { connectionId: id, ...unset };
  }
  await ensureClaudeVault(vaultRoot('claude', id));
  return {
    connectionId: id, credentialHome: connectionHome('claude', id),
    configRootEnv: { [requireNativeHome('claude').envVar]: vaultRoot('claude', id) }, ...unset,
  };
}

async function resolveCodexConnection(
  id: string, details: StoredConnection, input: HarnessConnectionInput
): Promise<Partial<AgentRunContext>> {
  const terminalEnv = details?.signInSource === 'terminal' ? undefined : input.nativeEnv;
  const env = Object.fromEntries(Object.entries(terminalEnv ?? { ...process.env, ...loginShellEnv() })
    .filter((entry): entry is [string, string] => typeof entry[1] === 'string'));
  const unsetEnv = [...CODEX_CONNECTION_UNSET_ENV];
  const ownNative = id === 'native' && !await codexUsesTerminal();
  const terminal = id === 'native' && !ownNative ? nativeConfigRoot('codex', env) : undefined;
  if (input.forLogin && terminal && details?.signInSource === 'terminal') throw new Error('Manage this Codex sign-in in your terminal.');
  if (input.forLogin && terminal) {
    return { connectionId: id, unsetEnv, configRootEnv: { CODEX_HOME: terminal } };
  }
  if (terminal) {
    const credentialEnv = await nativeCodexAuthEnvironment(terminal, env);
    if (credentialEnv) return { connectionId: id, credentialEnv, unsetEnv };
    if (details?.signInSource === 'terminal') throw new Error('Sign in to Codex in the terminal first.');
    if (details?.nativeOAuth) {
      return { connectionId: id, credentialEnv: { [CODEX_NATIVE_AUTH_ROOT]: terminal }, unsetEnv };
    }
  }

  const stored = await codexConnectionCredentialRoot(id);
  const managed = managedConfigRoot('codex');
  if (input.forLogin) {
    if (ownNative) await ensureCodexVault(stored);
    else if (stored === managed) await bindLegacyCodexRootForLogin(codexSlotPaths(), id);
    else await ensureCodexVault(stored);
    return {
      connectionId: id, unsetEnv, configRootEnv: { CODEX_HOME: stored },
      ...(stored !== managed ? { credentialHome: connectionHome('codex', id) } : {}),
    };
  }
  // Conversations keep the managed history root; only the account-specific auth route changes.
  const credentialEnv = await nativeCodexAuthEnvironment(stored, env);
  if (credentialEnv || stored !== managed || id !== 'native') {
    return { connectionId: id, credentialEnv: credentialEnv ?? { [CODEX_NATIVE_AUTH_ROOT]: stored }, unsetEnv };
  }
  // New installations with no saved file can still use the native CLI's usual sign-in flow.
  return { connectionId: id };
}

/** An event must be attributed to the account the session actually ran on, never a guess. */
export async function sessionHarnessConnectionId(sessionId: string | undefined): Promise<string | undefined> {
  if (!sessionId) return undefined;
  const row = db.select().from(sessions).where(eq(sessions.id, sessionId)).get();
  if (!row) return undefined;
  const custom = customModelRefFromOption(row.config?.model);
  if (custom) return custom.connectionId;
  // Codex subscription and ordinary native sessions both use the account chosen in Settings.
  const { provider } = row;
  if (provider === 'codex' || provider === 'claude') return defaultConnectionId(provider);
  if (provider && (provider === 'antigravity' || vendorKeyOf(provider))) return await registry.getDefaultAccountId(namespace(provider)) ?? 'native';
  return 'native';
}

function antigravityVaultRoot(id: string): string {
  return join(app.getPath('userData'), 'harness-connections', 'antigravity', id, '.gemini');
}

function antigravityManagedRoot(): string {
  const bundle = pluginRegistry.get('antigravity')!.capabilities.sessionBundle!;
  return resolveAgentHome({ providerId: 'antigravity', injectionMode: bundle.injectionMode, configRoot: bundle.configRoot,
    guguHome: process.env.GUGU_HOME ?? '', osHomeDir: homedir(), sourceEnv: process.env })!.configRoot;
}

type RestoredTerminal = {
  relogin: string | null;
  terminalNeedsSignIn: boolean;
  legacyVaultUnverified?: boolean;
  moved?: { connectionId: string; identity: string };
};

type HarnessAccountMigrationResult = {
  terminalNeedsSignIn: boolean; relogin: { connectionId: string; name: string; methodId: string }[];
  upgradeSignIn?: 'copied' | 'relogin' | 'reference';
};

type CopyUpgradeSignIn = (vaultIdentity?: string) => Promise<'oauth' | 'api-key' | false | undefined>;

async function migrateOwnedCodexAccounts(
  env: Record<string, string | undefined>,
  automatic: boolean,
): Promise<HarnessAccountMigrationResult> {
  await ensureNative('codex');
  try {
    await assertCodexFileCredentialStore(nativeConfigRoot('codex', env));
    if (await reconcileNativeCodex(env)) return { terminalNeedsSignIn: false, relogin: [], upgradeSignIn: 'reference' };
    // OAuth is never copied, restored, or written into the terminal directory. API keys keep the old copy path.
    if (automatic) {
      const managed = codexSlotPaths();
      const copied = await copyCodexUpgradeSignIn({ ...managed, nativeRoot: nativeConfigRoot('codex', env) }, managed, 'native');
      if (copied === false) return { terminalNeedsSignIn: false, relogin: [], upgradeSignIn: 'relogin' };
    }
    return { terminalNeedsSignIn: false, relogin: [] };
  } catch (error) {
    if (!automatic) throw error;
    reportAgentHomeMigrationFailure(error, 'sign-in');
    return { terminalNeedsSignIn: false, relogin: [], upgradeSignIn: 'relogin' };
  }
}

/** Split the old shared slot and use the compatibility copy only for an existing installation. */
export async function migrateOwnedHarnessAccounts(
  providerId: Provider,
  env: Record<string, string | undefined>,
  automatic = false,
): Promise<HarnessAccountMigrationResult> {
  if (providerId === 'codex') return migrateOwnedCodexAccounts(env, automatic);
  const ids = await accountConnectionIds(providerId);
  const selected = await defaultConnectionId(providerId);
  const account = await registry.getAccount(namespace(providerId), selected);
  const owned = account?.meta?.harnessConnection?.kind === 'account';
  const formerRoot = nativeConfigRoot(providerId, env);
  const stateDir = join(app.getPath('userData'), 'harness-connections', providerId);
  const oldNativeVault = join(stateDir, 'native', requireNativeHome(providerId).userPath);
  const previousVaultRoot = (id: string) => id === 'native' ? oldNativeVault : vaultRoot(providerId, id);
  const liveStateFile = join(stateDir, 'live-account.json');
  const finish = async (restore: () => Promise<RestoredTerminal>, activate: () => Promise<unknown>, copy: CopyUpgradeSignIn) => {
    let result: RestoredTerminal = { relogin: null, terminalNeedsSignIn: false };
    try {
      await prepareMigration(providerId);
      result = await restore();
      if (owned && result.relogin !== selected) {
        await activate();
        return migrationNotice(providerId, result);
      }
    } catch (error) {
      if (!automatic) throw error;
      log.warn('Could not split the previous account slot during upgrade', { providerId });
      reportAgentHomeMigrationFailure(error, 'sign-in');
    }
    let upgradeSignIn: 'copied' | 'relogin' | undefined;
    if (automatic && (owned || selected === 'native')) {
      upgradeSignIn = await copyRestoredSignIn(providerId, selected, result.moved, copy);
    }
    const notice = await migrationNotice(providerId, result);
    return upgradeSignIn ? { ...notice, upgradeSignIn } : notice;
  };
  {
    const managed = claudeSlotPaths();
    const exported = Boolean(env.CLAUDE_CONFIG_DIR?.trim());
    const previous = { ...managed, nativeRoot: formerRoot, nativeSuffixed: exported, vaultRoot: previousVaultRoot,
      nativeGlobalConfig: exported ? join(formerRoot, '.claude.json') : join(homedir(), '.claude.json'),
      liveStateFile };
    return finish(() => restoreClaudeTerminalForMigration(previous, ids),
      () => activateClaudeAccount(managed, ids, selected, 'native'),
      async (vaultIdentity) => {
        const root = previous.vaultRoot(selected);
        const copied = await copyClaudeUpgradeSignIn(vaultIdentity ? {
          ...previous, nativeRoot: root, nativeGlobalConfig: join(root, '.claude.json'), nativeSuffixed: true,
        } : previous, managed, selected, vaultIdentity);
        return copied ? 'oauth' : copied;
      });
  }
}

async function copyRestoredSignIn(
  providerId: Provider,
  selected: string,
  moved: RestoredTerminal['moved'],
  copy: CopyUpgradeSignIn,
): Promise<'copied' | 'relogin' | undefined> {
  try {
    // If B is already back in the terminal, the old in-use sign-in is the verified A now in its vault.
    const copied = await copy(moved?.connectionId === selected ? moved.identity : undefined);
    return copied === 'oauth' ? 'copied' : copied === false ? 'relogin' : undefined;
  } catch (error) {
    log.warn('Could not transfer the previous sign-in during upgrade', { providerId });
    reportAgentHomeMigrationFailure(error, 'sign-in');
    return 'relogin';
  }
}

async function migrationNotice(providerId: Provider, result: RestoredTerminal) {
  if (result.legacyVaultUnverified) log.warn('Skipped legacy native vault cleanup because the terminal identity could not be verified', { providerId });
  const account = result.relogin ? await registry.getAccount(namespace(providerId), result.relogin) : null;
  const auth = pluginRegistry.get(providerId)?.capabilities.auth;
  const method = auth?.kind === 'supported' ? auth.methods.find((method) => method.kind === 'cli-login') : undefined;
  return { terminalNeedsSignIn: result.terminalNeedsSignIn,
    relogin: account && method ? [{ connectionId: account.accountId, name: account.meta?.displayName ?? account.accountId, methodId: method.id }] : [] };
}
