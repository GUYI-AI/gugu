import type { IntegrationCliTool, IntegrationCredentials, IntegrationError } from '@gugu/session-plugins/integrations';
import {
  accessTokenExpiresSoon,
  integrationPluginRegistry,
  mcpOAuthCredentialsSchema,
  toIntegrationCredentials,
} from '@gugu/session-plugins/integrations';
import { log } from '@main/lib/logger';
import type { ConnectionStatus } from '@shared/issue-providers';
import { shell } from 'electron';
import fs from 'node:fs/promises';
import path from 'node:path';
import { cliMethodOf, publishCliLauncher, removeCliLauncher } from './cli/cli-integrations';
import { readCliLoginStatus, startCliLogin, type CliLoginRun } from './cli/cli-login';
import { cliFailureMessage } from './cli/cli-errors';
import { cliToolsRoot } from './cli/cli-paths';
import { startFeishuLogin, verifyFeishuLogin, setFeishuUserIdentity } from './cli/feishu-login';
import { cliInstallProgress, ensureCliTool, installedCliTool, isCliToolInstalled, isCliToolInstalling, type InstalledCliTool } from './cli/cli-tool-installer';
import { cliToolRecipe, type CliLoginPrompt, type CliToolRecipe } from './cli/cli-tools';
import { removeCliCredentials } from './cli/cli-credentials';
import { cliToolSupportsHost } from '@shared/integration-cli-platform';
import {
  DEFAULT_INTEGRATION_ACCOUNT_ID,
  type IntegrationAccountRecord,
} from './integration-credential-store';
import { integrationCredentialStore } from './integration-credential-store-instance';
import {
  authorizeMcpServer,
  McpReauthorizationRequiredError,
  refreshMcpCredentials,
} from './mcp-oauth-flow';
import { platformCredentials } from './platform-credentials-instance';
import { SecureStorageUnavailableError } from '@main/core/secrets/secure-storage-unavailable';
import { sessionHostCopy } from '@main/core/host-copy';

/** 改了服务器 / 地址、授权码却留空:要重新填(界面按 `secret_required` 说,❌ 当成格式不对)。 */
class SecretRequiredError extends Error {}

type ConnectResult =
  | { success: true; accountId?: string; displayName?: string; displayDetail?: string }
  | { success: false; error: string; errorType?: IntegrationError['type'] };
type ConnectFailure = Extract<ConnectResult, { success: false }>;
type ConnectionPlugin = NonNullable<ReturnType<typeof integrationPluginRegistry.get>>;

type CliLoginStartResult =
  | { success: true; prompt: CliLoginPrompt }
  | { success: true; connected: true; accountId?: string }
  | { success: false; error: string };

type CliLoginWaitResult =
  | { status: 'pending'; prompt?: CliLoginPrompt }
  | { status: 'connected'; accountId?: string }
  | { status: 'failed'; error: string };

/** `cliToolPrepare` 一问的回答:装好了、还在装(进度看 `cliLoginProgress`)、或装失败(原话)。 */
type CliToolPrepareResult =
  | { status: 'ready' }
  | { status: 'installing' }
  | { status: 'failed'; error: string };

type PendingCliLogin = {
  includeAccountId: boolean;
  recipe: CliToolRecipe;
  installed: InstalledCliTool;
  run: CliLoginRun;
  activityToken: symbol;
  result?: Promise<Exclude<CliLoginWaitResult, { status: 'pending' }>>;
};

/** 一次 `cliLoginWait` 最多挂这么久就回「还在等」:界面再问一次。远程机器上的调用不会被长连接拖断。 */
const CLI_LOGIN_WAIT_SLICE_MS = 20_000;
const AUTHORIZATION_ACTIVITY_LIMIT_MS = 30 * 60_000;

type IntegrationAccountSummary = {
  accountId: string;
  displayName?: string;
  connectedAt: number;
  isDefault: boolean;
  /** 表单里不保密那几项存着的值(邮箱地址、服务器),「编辑凭据」预填用。 */
  fields: Record<string, string>;
};

type IntegrationAccountCheck = {
  accountId: string;
  connected: boolean;
  error?: string;
  errorType?: IntegrationError['type'];
};

function formFields(integrationId: string) {
  const methods = integrationPluginRegistry.get(integrationId)?.capabilities.auth.methods ?? [];
  const form = methods.find((method) => method.kind === 'form');
  return form?.kind === 'form' ? form.fields : [];
}

function mcpOAuthServerUrl(integrationId: string): string | null {
  const methods = integrationPluginRegistry.get(integrationId)?.capabilities.auth.methods ?? [];
  const method = methods.find((candidate) => candidate.kind === 'mcp-oauth');
  return method?.kind === 'mcp-oauth' ? method.serverUrl : null;
}

function connectionCheckFailure(
  error: unknown, capabilities: ConnectionStatus['capabilities'], duringRefresh = false,
): ConnectionStatus {
  return {
    connected: false,
    error: error instanceof Error ? error.message : 'Connection check failed.',
    // 续不上(被拒,或这家根本不发续期令牌,如滴答清单):界面说「授权已失效,请重新连接」,
    // ❌ 落成一句英文原话,也 ❌ 当成还连着。
    ...(duringRefresh && error instanceof McpReauthorizationRequiredError
      ? { errorType: 'authorization_expired' as const }
      : {}),
    capabilities,
  };
}

async function cliConnectionStillSignedIn(tool: IntegrationCliTool): Promise<boolean> {
  // 记录说连着不算数,要工具自己说还登着(对方那边撤了授权、登录过期,都只有它知道)。
  const recipe = cliToolRecipe(tool);
  return isCliToolInstalled(tool) && (await readCliLoginStatus(recipe, installedCliTool(tool)));
}

export class IntegrationConnectionService {
  private readonly pendingAuthorizations = new Map<string, AbortController>();
  private readonly pendingRefreshes = new Map<string, Promise<IntegrationAccountRecord | null>>();
  private readonly cliLogins = new Map<string, PendingCliLogin>();
  /** 正在装 / 正在起登录的那一次连接的号(见 cliLoginStart)。 */
  private readonly cliStarts = new Map<string, symbol>();
  /** 后台装失败、还没交给界面的那一句(按工具)。 */
  private readonly cliInstallFailures = new Map<IntegrationCliTool, string>();
  /** 已经挂上结果处理的那份安装(同一份 Promise 只挂一次)。 */
  private readonly watchedCliInstalls = new WeakSet<Promise<unknown>>();
  private readonly authorizationActivityListeners = new Set<() => void>();
  private readonly authorizationActivity = new Map<AbortController | symbol, NodeJS.Timeout>();
  private authorizationActive = false;

  /** A person confirming authorization is account work even without a running
   * agent. Result entries outlive their process until a later poll, so map
   * membership alone cannot prove that authorization is still active. */
  hasPendingAuthorizations(): boolean {
    return this.authorizationActivity.size > 0;
  }

  private startAuthorizationActivity(token: AbortController | symbol): void {
    // This bounds the busy signal only. Provider login deadlines, process
    // cancellation and the eventual login result remain owned by that flow.
    const timer = setTimeout(() => this.stopAuthorizationActivity(token), AUTHORIZATION_ACTIVITY_LIMIT_MS);
    timer.unref();
    this.authorizationActivity.set(token, timer);
    this.reportAuthorizationActivity();
  }

  private stopAuthorizationActivity(token: AbortController | symbol): void {
    const timer = this.authorizationActivity.get(token);
    if (!timer) return;
    clearTimeout(timer);
    this.authorizationActivity.delete(token);
    this.reportAuthorizationActivity();
  }

  onAuthorizationActivityChange(listener: () => void): () => void {
    this.authorizationActivityListeners.add(listener);
    return () => { this.authorizationActivityListeners.delete(listener); };
  }

  private reportAuthorizationActivity(): void {
    const active = this.hasPendingAuthorizations();
    if (active === this.authorizationActive) return;
    this.authorizationActive = active;
    for (const listener of this.authorizationActivityListeners) listener();
  }

  /** Browser authorization for `mcp-oauth` integrations; resolves once the account is stored. */
  async authorize(integrationId: string, includeAccountId = false): Promise<ConnectResult> {
    const acquired = await this.acquireAuthorization(integrationId);
    if (!acquired.success) return acquired;
    return this.connect(integrationId, acquired.credentials, undefined, includeAccountId);
  }

  /**
   * The browser half of `authorize` alone: runs it on **this** machine and hands the credentials back
   * instead of storing them. #6264 — connecting an integration on another machine (a headless 咕咕 server)
   * cannot receive the loopback redirect there, so the desktop authorizes here and passes the result to
   * that machine's `connect`, which verifies and stores it as if it had authorized itself.
   */
  async acquireAuthorization(
    integrationId: string
  ): Promise<{ success: true; credentials: IntegrationCredentials } | { success: false; error: string }> {
    const plugin = integrationPluginRegistry.get(integrationId);
    if (!plugin) return { success: false, error: `Unknown integration: ${integrationId}` };
    const serverUrl = mcpOAuthServerUrl(integrationId);
    if (!serverUrl) {
      return {
        success: false,
        error: `${plugin.metadata.name} does not use browser authorization.`,
      };
    }

    // A second attempt supersedes the first instead of leaving two listeners racing.
    this.pendingAuthorizations.get(integrationId)?.abort();
    const controller = new AbortController();
    this.pendingAuthorizations.set(integrationId, controller);
    this.startAuthorizationActivity(controller);
    controller.signal.addEventListener('abort', () => this.stopAuthorizationActivity(controller), { once: true });
    try {
      if (plugin.capabilities.auth.methods.some((method) => method.kind === 'mcp-oauth' && method.custody === 'platform')) {
        await platformCredentials.authorizeOAuth(integrationId, controller.signal, (url) => shell.openExternal(url));
        return { success: true, credentials: { platformOAuth: integrationId } };
      }
      const credentials = await authorizeMcpServer({
        serverUrl,
        signal: controller.signal,
        openExternal: (url) => shell.openExternal(url),
      });
      return { success: true, credentials: toIntegrationCredentials(credentials) };
    } catch (error) {
      log.warn('Integration authorization failed', { integrationId, error });
      return {
        success: false,
        error:
          error instanceof Error ? error.message : `Failed to authorize ${plugin.metadata.name}.`,
      };
    } finally {
      if (this.pendingAuthorizations.get(integrationId) === controller) {
        this.pendingAuthorizations.delete(integrationId);
      }
      this.stopAuthorizationActivity(controller);
    }
  }

  cancelAuthorization(integrationId: string): void {
    this.pendingAuthorizations.get(integrationId)?.abort();
    // 还在装 / 还在起的那一次:撤掉它的号,它醒来见号不对就自己收手(见 cliLoginStart)。
    const attempt = this.cliStarts.get(integrationId);
    this.cliStarts.delete(integrationId);
    if (attempt) this.stopAuthorizationActivity(attempt);
    const login = this.cliLogins.get(integrationId);
    if (login) {
      this.cliLogins.delete(integrationId);
      this.stopAuthorizationActivity(login.activityToken);
      login.run.cancel();
    }
  }

  /**
   * 官方命令行集成的连接,第一半:装好工具(第一次要下载),在**这台机器上**起它自带的登录,
   * 等它把要给人看的那一下(授权链接 + 授权码 / 二维码)打出来就回。登录进程留着等对方确认,
   * 结果由 `cliLoginWait` 取。远程机器上照样在那台机器上跑:登录态就落在要用它的那台机器上。
   *
   * 每一次连接领一个号:新的一次、或取消,都会作废旧号。每个 await 之后核号,号不对 = 这一次已被取代或取消,
   * 只收拾**自己**起的登录、❌ 碰表里别人的那一个(审查实撞:关了弹窗再点连接,晚到的旧一次会杀掉新登录)。
   */
  cliLoginProgress(integrationId: string) {
    const method = cliMethodOf(integrationId);
    // 进度只在真在装的时候有(装完就删):`cliToolPrepare` 起的那一次也要看得见。
    return method ? cliInstallProgress(method.tool) ?? null : null;
  }

  /**
   * 第零半:把这一家的命令行装好(第一次要下载)。一问最多挂 `CLI_LOGIN_WAIT_SLICE_MS`,界面接着问。
   * 远程机器(云电脑拉 GitHub 只有几十 KB/s)装一次要十来分钟:❌ 把它绑在 `cliLoginStart` 一次远程调用上 ——
   * 链路一断,在途调用全判失败,界面只能说「连不上」,重点一次又从头等。装在后台跑(同一工具只装一份),
   * 断了重连接着问;装好了 `cliLoginStart` 当场就能起登录。
   */
  async cliToolPrepare(integrationId: string): Promise<CliToolPrepareResult> {
    const plugin = integrationPluginRegistry.get(integrationId);
    const method = cliMethodOf(integrationId);
    if (!plugin || !method) {
      return { status: 'failed', error: sessionHostCopy().integrations.notCommandLine };
    }
    if (!cliToolSupportsHost(method.tool, { platform: process.platform, arch: process.arch })) {
      return { status: 'failed', error: sessionHostCopy().integrations.notImplemented };
    }
    if (isCliToolInstalled(method.tool)) return { status: 'ready' };
    // 上一次在后台装失败了、还没人来取:先把失败交出去(❌ 悄悄再装一遍,让界面永远停在「还在装」)。
    const failed = this.cliInstallFailures.get(method.tool);
    if (failed !== undefined && !isCliToolInstalling(method.tool)) {
      this.cliInstallFailures.delete(method.tool);
      return { status: 'failed', error: failed };
    }
    const pending = ensureCliTool(method.tool);
    // 装的那十来分钟里每 20 秒会来问一次:结果只记一回(❌ 失败时同一条日志打几十遍)。
    if (!this.watchedCliInstalls.has(pending)) {
      this.watchedCliInstalls.add(pending);
      pending.then(
        () => this.cliInstallFailures.delete(method.tool),
        (error: unknown) => {
          log.warn('Integration command-line tool could not be installed', { integrationId, error });
          this.cliInstallFailures.set(method.tool, cliFailureMessage(error, 'install'));
        }
      );
    }
    let timer: NodeJS.Timeout | undefined;
    const outcome = await Promise.race([
      pending.then(() => 'ready' as const, () => 'failed' as const),
      new Promise<'installing'>((resolve) => (timer = setTimeout(() => resolve('installing'), CLI_LOGIN_WAIT_SLICE_MS))),
    ]).finally(() => clearTimeout(timer));
    if (outcome !== 'failed') return { status: outcome };
    const error = this.cliInstallFailures.get(method.tool) ?? sessionHostCopy().integrations.installFailedRetry;
    this.cliInstallFailures.delete(method.tool);
    return { status: 'failed', error };
  }

  async cliLoginStart(integrationId: string, includeAccountId = false): Promise<CliLoginStartResult> {
    const plugin = integrationPluginRegistry.get(integrationId);
    const method = cliMethodOf(integrationId);
    if (!plugin || !method) {
      return { success: false, error: sessionHostCopy().integrations.notCommandLine };
    }
    if (!cliToolSupportsHost(method.tool, { platform: process.platform, arch: process.arch })) {
      return { success: false, error: sessionHostCopy().integrations.notImplemented };
    }
    this.cancelAuthorization(integrationId);
    const attempt = Symbol(integrationId);
    this.cliStarts.set(integrationId, attempt);
    this.startAuthorizationActivity(attempt);
    const current = () => this.cliStarts.get(integrationId) === attempt;
    const superseded = { success: false as const, error: sessionHostCopy().integrations.connectionCancelled };
    const recipe = cliToolRecipe(method.tool);
    let entry: PendingCliLogin | undefined;
    try {
      const installed = await ensureCliTool(method.tool);
      if (!current()) return superseded;
      if (method.tool === 'lark-cli') {
        const reused = await this.reuseVerifiedFeishuLogin(integrationId, recipe, installed, { current, superseded, includeAccountId });
        if (reused) return reused;
      }
      // 每一次登录一个自己的工作目录(企业微信的二维码就写在这里),结束就删。
      await fs.mkdir(path.join(cliToolsRoot(), method.tool), { recursive: true });
      const work = await fs.mkdtemp(path.join(cliToolsRoot(), method.tool, 'login-'));
      await fs.mkdir(installed.homeDir, { recursive: true });
      if (!current()) {
        await fs.rm(work, { recursive: true, force: true });
        return superseded;
      }
      const run = method.tool === 'lark-cli' ? startFeishuLogin(installed, work) : startCliLogin(recipe, installed, work);
      void run.done.then(() => fs.rm(work, { recursive: true, force: true }));
      void run.done.then(() => this.stopAuthorizationActivity(attempt));
      entry = { recipe, installed, run, activityToken: attempt, includeAccountId };
      this.cliLogins.set(integrationId, entry);
      const prompt = await run.prompt;
      if (!current() || this.cliLogins.get(integrationId) !== entry) {
        run.cancel();
        return superseded;
      }
      return { success: true, prompt };
    } catch (error) {
      log.warn('Integration command-line login could not start', { integrationId, error });
      if (entry) {
        this.stopAuthorizationActivity(attempt);
        entry.run.cancel();
        if (this.cliLogins.get(integrationId) === entry) this.cliLogins.delete(integrationId);
      }
      return { success: false, error: cliFailureMessage(error, 'login') };
    } finally {
      if (this.cliStarts.get(integrationId) === attempt) this.cliStarts.delete(integrationId);
      if (!entry) this.stopAuthorizationActivity(attempt);
    }
  }

  private async reuseVerifiedFeishuLogin(
    integrationId: string,
    recipe: CliToolRecipe,
    installed: InstalledCliTool,
    attempt: { current: () => boolean; superseded: Extract<CliLoginStartResult, { success: false }>; includeAccountId: boolean },
  ): Promise<CliLoginStartResult | undefined> {
    // 上一次已经完成个人授权、但尚未写入咕咕记录时，重试复用经服务端验证的用户登录。
    const hasConfig = await fs.stat(path.join(installed.homeDir, 'config', 'config.json')).then(() => true, (error: NodeJS.ErrnoException) => {
      if (error.code === 'ENOENT') return false;
      throw error;
    });
    if (!hasConfig || !await readCliLoginStatus(recipe, installed) || !await verifyFeishuLogin(installed)) return undefined;
    const { current, superseded, includeAccountId } = attempt;
    if (!current()) return superseded;
    // 只改咕咕专属配置；后续默认以用户身份操作。
    await setFeishuUserIdentity(installed);
    if (!current()) return superseded;
    const connected = await this.connect(integrationId, { tool: recipe.tool, connectedAt: Date.now() }, undefined, includeAccountId);
    if (!connected.success) return { success: false, error: cliFailureMessage(connected.error, 'verify') };
    try {
      await publishCliLauncher(recipe, installed);
    } catch (error) {
      await integrationCredentialStore.delete(integrationId);
      throw error;
    }
    return { success: true, connected: true, ...(includeAccountId ? { accountId: connected.accountId } : {}) };
  }

  /** 第二半:登录进程结束了没有;结束了就问工具「登上了吗」,登上了才记成已连接、把命令放上 agent 的 PATH。 */
  async cliLoginWait(integrationId: string): Promise<CliLoginWaitResult> {
    const pending = this.cliLogins.get(integrationId);
    if (!pending) return { status: 'failed', error: sessionHostCopy().integrations.noPendingAuthorization };
    pending.result ??= this.finishCliLogin(integrationId, pending);
    let timer: NodeJS.Timeout | undefined;
    const result = await Promise.race([
      pending.result,
      new Promise<null>((resolve) => (timer = setTimeout(() => resolve(null), CLI_LOGIN_WAIT_SLICE_MS))),
    ]).finally(() => clearTimeout(timer));
    if (!result) return { status: 'pending', ...(pending.run.currentPrompt ? { prompt: pending.run.currentPrompt } : {}) };
    if (this.cliLogins.get(integrationId) === pending) this.cliLogins.delete(integrationId);
    return result;
  }

  private async finishCliLogin(
    integrationId: string,
    pending: PendingCliLogin
  ): Promise<Exclude<CliLoginWaitResult, { status: 'pending' }>> {
    const { recipe, installed, run } = pending;
    const outcome = await run.done;
    if (outcome.kind === 'cancelled') return { status: 'failed', error: sessionHostCopy().integrations.authorizationCancelled };
    if (outcome.kind === 'timed-out') {
      return { status: 'failed', error: sessionHostCopy().integrations.authorizationExpired };
    }
    if (outcome.code !== 0) {
      log.warn('Integration command-line login exited before authorization', { integrationId, code: outcome.code });
      return { status: 'failed', error: cliFailureMessage(outcome.output, 'login') };
    }
    try {
      if (!(await readCliLoginStatus(recipe, installed))) {
        return { status: 'failed', error: sessionHostCopy().integrations.authorizationIncomplete };
      }
      if (recipe.tool === 'lark-cli' && !(await verifyFeishuLogin(installed))) {
        return { status: 'failed', error: sessionHostCopy().integrations.feishuPersonalUnconfirmed };
      }
      // 网络验证期间也可能取消或重试，旧的一次不能再记成已连接。
      if (this.cliLogins.get(integrationId) !== pending) return { status: 'failed', error: sessionHostCopy().integrations.authorizationCancelled };
      // 先记连接、再放命令:「agent 的 PATH 上有它」必须意味着「记着连着」。放命令失败就撤回记录。
      const connected = await this.connect(integrationId, { tool: recipe.tool, connectedAt: Date.now() }, undefined, pending.includeAccountId);
      if (!connected.success) return { status: 'failed', error: cliFailureMessage(connected.error, 'verify') };
      try {
        await publishCliLauncher(recipe, installed);
      } catch (error) {
        await integrationCredentialStore.delete(integrationId);
        throw error;
      }
      return { status: 'connected', ...(pending.includeAccountId ? { accountId: connected.accountId } : {}) };
    } catch (error) {
      log.warn('Integration command-line login could not finish', { integrationId, error });
      return { status: 'failed', error: cliFailureMessage(error, 'verify') };
    }
  }

  /**
   * The stored account, with an `mcp-oauth` access token renewed first when it
   * is about to expire. Concurrent callers share one refresh: providers may
   * rotate refresh tokens, and a second request with the spent one would read
   * as a revoked authorization.
   */
  async getFreshAccount(
    integrationId: string,
    accountId?: string
  ): Promise<IntegrationAccountRecord | null> {
    const account = await integrationCredentialStore.getAccount(integrationId, accountId);
    if (!account || !mcpOAuthServerUrl(integrationId)) return account;
    const parsed = mcpOAuthCredentialsSchema.safeParse(account.credentials);
    // An unparseable record is reported by the plugin, which owns the reconnect wording.
    if (!parsed.success || !accessTokenExpiresSoon(parsed.data)) return account;

    const key = `${integrationId}:${account.accountId}`;
    const inFlight = this.pendingRefreshes.get(key);
    if (inFlight) return inFlight;

    const refresh = (async () => {
      const refreshed = await refreshMcpCredentials(parsed.data);
      const next = { ...account, credentials: toIntegrationCredentials(refreshed) };
      // The person may have disconnected or authorized again while this was on the
      // network: their change wins. The caller gets what is stored now (nothing after a
      // disconnect, the new authorization after a reauthorization), never the stale grant.
      if (!(await integrationCredentialStore.compareAndSwapAccount(integrationId, account, next.credentials))) {
        return integrationCredentialStore.getAccount(integrationId, account.accountId);
      }
      return next;
    })().finally(() => this.pendingRefreshes.delete(key));
    this.pendingRefreshes.set(key, refresh);
    return refresh;
  }

  async connect(
    integrationId: string,
    input: IntegrationCredentials,
    /** #7240「编辑凭据」:改的是哪个已存账号。表单里留空的保密项(授权码)沿用它存着的那一份。 */
    editAccountId?: string,
    includeAccountId = false
  ): Promise<ConnectResult> {
    const plugin = integrationPluginRegistry.get(integrationId);
    if (!plugin) return { success: false, error: `Unknown integration: ${integrationId}` };
    // #921 凭据由平台保管:表单交给平台(它先向对方验过再存),本机只记一行,❌ 进本机凭据库。
    // 只有这个安装压根没有这项平台服务时(`keepHere`),才照下面的老路存在这台电脑上。
    if (platformCredentials.isPlatformProvider(integrationId)) {
      const kept = await platformCredentials.connect(integrationId, input, { editing: !!editAccountId });
      if (!('keepHere' in kept)) return kept.success && includeAccountId ? { ...kept, accountId: DEFAULT_INTEGRATION_ACCOUNT_ID } : kept;
    }
    return this.connectLocally(integrationId, input, plugin, editAccountId, includeAccountId);
  }

  private async connectLocally(
    integrationId: string,
    input: IntegrationCredentials,
    plugin: ConnectionPlugin,
    editAccountId: string | undefined,
    includeAccountId: boolean,
  ): Promise<ConnectResult> {
    let credentials = input;
    if (editAccountId) {
      try {
        credentials = await this.withSavedSecrets(integrationId, input, editAccountId);
      } catch (error) {
        return {
          success: false,
          error: (error as Error).message,
          errorType: error instanceof SecretRequiredError ? 'secret_required' : 'invalid_input',
        };
      }
    }

    const result = await plugin.behavior.auth?.verify({ log }, credentials);
    if (!result?.connected) {
      return {
        success: false,
        error: result?.error?.message ?? `Failed to connect ${plugin.metadata.name}.`,
        ...(result?.error ? { errorType: result.error.type } : {}),
      };
    }

    const accountId = result.account
      ? `${result.account.host ?? integrationId}:${result.account.id}`
      : DEFAULT_INTEGRATION_ACCOUNT_ID;
    const storageFailure = await this.persistConnectedAccount(integrationId, {
      accountId,
      ...(result.displayName ? { displayName: result.displayName } : {}),
      credentials: result.credentials ?? credentials,
    }, editAccountId);
    if (storageFailure) return storageFailure;

    return {
      success: true,
      ...(includeAccountId ? { accountId } : {}),
      displayName: result.displayName,
      displayDetail: result.displayDetail,
    };
  }

  private async persistConnectedAccount(
    integrationId: string, account: IntegrationAccountRecord, editAccountId: string | undefined,
  ): Promise<ConnectFailure | undefined> {
    try {
      await integrationCredentialStore.upsertAccount(integrationId, account);
    } catch (error) {
      // 没有系统钥匙串:说成界面语言的一句话、告诉他怎么办,❌ 把 IPC 的英文原话甩给他。
      if (!(error instanceof SecureStorageUnavailableError)) throw error;
      return { success: false, error: error.message, errorType: 'secure_storage_unavailable' };
    }
    // 编辑时改了服务器:新的那份已存好,旧的那份是同一个邮箱的过时记录,删掉 ——
    // ❌ 留着两条同一地址的账号(agent 点名用它时会挑到旧的那条)。
    if (editAccountId && editAccountId !== account.accountId) {
      await integrationCredentialStore.delete(integrationId, editAccountId);
    }
    return undefined;
  }

  /** 表单里留空的保密项 → 那个账号存着的同名一项(提示「%s已保存,留空则保留」)。 */
  private async withSavedSecrets(
    integrationId: string,
    input: IntegrationCredentials,
    accountId: string
  ): Promise<IntegrationCredentials> {
    const saved = await integrationCredentialStore.getAccount(integrationId, accountId);
    if (!saved) throw new Error(`${integrationId} account ${accountId} is not saved any more; connect it again.`);
    const filled: IntegrationCredentials = { ...input };
    const fields = formFields(integrationId);
    // 存着的授权码只交还给**原来那台服务器、原来那个地址**:改了服务器 / 地址又留空授权码,❌ 把它递给新服务器。
    const changed = fields.filter(
      (field) => !field.secret && typeof saved.credentials[field.id] === 'string' && input[field.id] !== saved.credentials[field.id]
    );
    const blankSecret = fields.some((field) => field.secret && (typeof input[field.id] !== 'string' || !String(input[field.id]).trim()));
    if (changed.length > 0 && blankSecret) {
      throw new SecretRequiredError(`${changed.map((field) => field.id).join(', ')} changed: enter the authorization code again.`);
    }
    for (const field of fields) {
      const given = input[field.id];
      const kept = saved.credentials[field.id];
      if (field.secret && (typeof given !== 'string' || !given.trim()) && typeof kept === 'string') filled[field.id] = kept;
    }
    return filled;
  }

  /**
   * #7240 这一家存着的每个账号(多账号:邮箱一个地址一个),连同连上的时间,和表单里**不保密**那几项存着的值
   * (「编辑凭据」预填用;授权码这类保密项 ❌ 回给界面)。
   */
  async listAccounts(integrationId: string): Promise<IntegrationAccountSummary[]> {
    const fields = formFields(integrationId).filter((field) => !field.secret);
    return (await integrationCredentialStore.listAccounts(integrationId)).map((account) => ({
      accountId: account.accountId,
      ...(account.displayName ? { displayName: account.displayName } : {}),
      connectedAt: account.connectedAt,
      isDefault: account.isDefault,
      fields: Object.fromEntries(
        fields.flatMap((field) => {
          const value = account.credentials[field.id];
          return typeof value === 'string' ? [[field.id, value]] : [];
        })
      ),
    }));
  }

  /** #7240 每个账号各查一次还连不连得上(详情里逐个账号的状态)。 */
  async checkAccounts(integrationId: string): Promise<IntegrationAccountCheck[]> {
    const plugin = integrationPluginRegistry.get(integrationId);
    if (!plugin) throw new Error(`Unknown integration: ${integrationId}`);
    if (platformCredentials.custody(integrationId) === 'platform') {
      const checked = await platformCredentials.checkAccounts(integrationId);
      // 这一问才发现这个安装没有这项服务:改核本机保管的那份。
      if (platformCredentials.custody(integrationId) === 'platform') return checked;
    }
    const accounts = await integrationCredentialStore.listAccounts(integrationId);
    return Promise.all(
      accounts.map(async (account): Promise<IntegrationAccountCheck> => {
        try {
          const result = await plugin.behavior.auth?.verify({ log }, account.credentials);
          if (result?.connected) return { accountId: account.accountId, connected: true };
          return {
            accountId: account.accountId,
            connected: false,
            ...(result?.error ? { error: result.error.message, errorType: result.error.type } : {}),
          };
        } catch (error) {
          return { accountId: account.accountId, connected: false, error: (error as Error).message };
        }
      })
    );
  }

  /** Admitted owner device effect. Never dispatches to platform revocation. */
  async disconnectLocalAccount(integrationId: string, accountId: string): Promise<void> {
    const method = cliMethodOf(integrationId);
    if (method) {
      if (accountId !== DEFAULT_INTEGRATION_ACCOUNT_ID) throw Object.assign(new Error('CONNECTION_ACCOUNT_MISMATCH'),{ code: 'CONNECTION_ACCOUNT_MISMATCH',knownNoEffect: true });
      // CLI login state and the agent launcher belong to this installation.
      // Leaving either behind would keep the removed credential usable.
      const pending = this.cliLogins.get(integrationId)?.run;
      this.cancelAuthorization(integrationId);
      await pending?.done;
      await removeCliLauncher(cliToolRecipe(method.tool));
      await removeCliCredentials(method.tool);
    }
    if (integrationId === 'github') {
      const { githubAccountService } = await import('../github/accounts/github-account-service-instance');
      await githubAccountService.removeAccount(accountId);
    } else await integrationCredentialStore.delete(integrationId, accountId);
  }

  async disconnect(integrationId: string, accountId?: string): Promise<{ success: boolean; error?: string; errorType?: IntegrationError['type'] }> {
    // #921 平台上删(一个人一份):所有设备一起断。
    if (platformCredentials.custody(integrationId) === 'platform') return platformCredentials.disconnect(integrationId);
    if (accountId) {
      // #7240 多账号里断开一个:只删这一个(提示「只会断开 %s」)。
      try {
        if (cliMethodOf(integrationId)) await this.disconnectLocalAccount(integrationId, accountId);
        else await integrationCredentialStore.delete(integrationId, accountId);
        return { success: true };
      } catch (error) {
        log.error('Failed to disconnect integration account', { integrationId, accountId, error });
        return { success: false, error: error instanceof Error ? error.message : String(error) };
      }
    }
    const method = cliMethodOf(integrationId);
    if (method) {
      // 断开 = 先把命令从 agent 的 PATH 上拿掉、删掉工具在咕咕里的登录态(装好的程序留着,重连不用再下),
      // 再删记录:哪一步失败,卡片都还在「已连接」、还能再点断开,并说出真实原因。
      try {
        const pending = this.cliLogins.get(integrationId)?.run;
        this.cancelAuthorization(integrationId);
        await pending?.done;
        await removeCliLauncher(cliToolRecipe(method.tool));
        await removeCliCredentials(method.tool);
      } catch (error) {
        log.error('Failed to remove a command-line integration from this machine', { integrationId, error });
        return { success: false, error: error instanceof Error ? error.message : String(error) };
      }
    }
    try {
      await integrationCredentialStore.delete(integrationId);
      return { success: true };
    } catch (error) {
      log.error('Failed to disconnect integration', { integrationId, error });
      return { success: false, error: 'Unable to remove credentials from secure storage.' };
    }
  }

  async checkConnection(
    integrationId: string,
    capabilities: ConnectionStatus['capabilities'],
    accountId?: string
  ): Promise<ConnectionStatus> {
    const plugin = integrationPluginRegistry.get(integrationId);
    if (!plugin) {
      return {
        connected: false,
        error: `Unknown integration: ${integrationId}`,
        capabilities,
      };
    }
    // #921 设备上没有凭据可验:问平台。存着但对方不认了 = 要重连(authorization_expired),❌ 说成登录问题。
    if (platformCredentials.custody(integrationId) === 'platform') {
      const checked = await platformCredentials.check(integrationId);
      // 这一问才发现这个安装没有这项服务:改核本机保管的那份。
      if (platformCredentials.custody(integrationId) === 'platform') return { ...checked, capabilities };
    }

    let account: IntegrationAccountRecord | null;
    try {
      account = await this.getFreshAccount(integrationId, accountId);
    } catch (error) {
      return connectionCheckFailure(error, capabilities, true);
    }
    if (!account) return { connected: false, capabilities };

    try {
      const result = await plugin.behavior.auth?.verify({ log }, account.credentials);
      if (!result?.connected) {
        return {
          connected: false,
          error: result?.error?.message,
          ...(result?.error ? { errorType: result.error.type } : {}),
          capabilities,
        };
      }
      const cli = cliMethodOf(integrationId);
      if (cli && !await cliConnectionStillSignedIn(cli.tool)) {
        return {
          connected: false,
          error: sessionHostCopy().integrations.authorizationInvalid,
          errorType: 'authorization_expired',
          capabilities,
        };
      }
      if (result.credentials
        && !(await integrationCredentialStore.compareAndSwapAccount(integrationId, account, result.credentials))) {
        // Disconnected or authorized again during the check: this result is about credentials that are gone.
        return { connected: false, error: 'The connection changed during this check.', capabilities };
      }
      return {
        connected: true,
        displayName: result.displayName,
        displayDetail: result.displayDetail,
        capabilities,
      };
    } catch (error) {
      return connectionCheckFailure(error, capabilities);
    }
  }
}

export const integrationConnectionService = new IntegrationConnectionService();
