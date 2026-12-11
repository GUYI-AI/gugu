import { resolve } from 'node:path';
import { createJsonlReader } from '@gugu/core/local/jsonl.mjs';
import { serverNow } from '@gugu/core/shared/serverClock';
import { retryCodexPreparation, type CodexPreparation } from '@gugu/core/local/codex-initialize.mjs';
import type {
  AgentAuthContext,
  ISubscriptionBehavior,
  SubscriptionPlanReading,
  SubscriptionUsageReading,
  SubscriptionUsageWindow,
} from '@gugu/session-core/agents/plugins';
import { spawnOwnedChild } from '@gugu/session-core/exec';
import { parse as parseTOML } from 'smol-toml';
import { requestSubscriptionJson } from '../../helpers/subscription-http';
import { readCodexCredentials } from './credentials';
import { authorizeCodexDevice, type CodexDeviceLoginPort } from './device-login-protocol';
import { CODEX_NATIVE_AUTH_ENDPOINT, nativeCodexSessionArgs, requestNativeCodexAccess } from '@gugu/core/local/codex-native-auth.mjs';
import {
  chatgptPlanName,
  chatgptPlanTypeOf,
  clampPercent,
  endpointHost,
  errorMessage,
  finiteNumber,
  jwtPayload,
  objectAt,
  usageUnavailable,
  usageWindows,
} from '../../helpers/subscription';

/**
 * Codex 的「订阅」读数(product spec)。出处对照 openai/codex rust-v0.160.0:
 *
 * 套餐:`$CODEX_HOME/auth.json`(默认 `~/.codex/auth.json`)。`auth_mode: 'chatgpt'` 时登录令牌
 * (`tokens.id_token`)里的 `https://api.openai.com/auth`.`chatgpt_plan_type` 就是档位
 * (`login/src/auth/manager.rs:678`;app-server `account/read` 的 `planType` 也取它)。
 * ⚠️ 先看 `config.toml`:`model_provider` 指到了自定义 provider(中转 / 自建网关)时推理不走 ChatGPT 订阅,
 *    哪怕登着 ChatGPT —— 照实说「自定义服务」。provider 的**名字**可以叫 "OpenAI"(本机就是),判的是 id。
 *
 * 用量:参考 cockpit-tools codex_quota.rs，从 wham/usage 读取结构化窗口。
 * 凭据读取遵循所选 profile 的 file/keyring 模式；令牌过期时由 Codex 自己续期。
 * primary/secondary 按返回的 limit_window_seconds 命名，不按位置猜窗口时长。
 */

const BUILTIN_PROVIDERS = new Set(['openai']);
const APP_SERVER_TIMEOUT_MS = 30_000;
const CODEX_USAGE_PAGE = 'https://chatgpt.com/codex/settings/usage';

export function codexSubscriptionBehavior(): ISubscriptionBehavior {
  return { readPlan: readCodexPlan, readUsage: readCodexUsage };
}

export async function readCodexPlan(ctx: AgentAuthContext): Promise<SubscriptionPlanReading> {
  const env: Partial<AgentAuthContext['env']> = ctx.env;
  // 用户自己挪了 CODEX_HOME 而 fs 照不到 ⇒ 读出来的会是别的账号，判不出。
  if (env.CODEX_HOME?.trim() && !ctx.fsFollowsConfigRoot) {
    return { payer: 'unknown', message: 'CODEX_HOME 指到了别处，咕咕读不到那一份。' };
  }
  const configRaw = await ctx.fs.read('.codex/config.toml').catch(() => null);
  const custom = configRaw ? customProviderOf(configRaw) : null;
  const apiKey = env.OPENAI_API_KEY?.trim() || env.CODEX_API_KEY?.trim();
  if (custom && !(custom === 'api.openai.com' && apiKey)) return { payer: 'custom-endpoint', endpoint: custom };
  if (apiKey) return { payer: 'api-key' };
  return planFromAuthJson(await readCodexCredentials(ctx));
}

/** `config.toml` 里选中的自定义 provider → 它的主机名(没写 base_url 就给 provider id)。内置的 openai ⇒ null。 */
export function customProviderOf(raw: string): string | null {
  let config: Record<string, unknown>;
  try {
    config = parseTOML(raw) as Record<string, unknown>;
  } catch {
    return null;
  }
  const selected = typeof config.model_provider === 'string' ? config.model_provider.trim() : '';
  if (!selected || BUILTIN_PROVIDERS.has(selected)) return null;
  const provider = objectAt(objectAt(config, 'model_providers'), selected);
  return endpointHost(provider?.base_url) ?? selected;
}

export function planFromAuthJson(auth: Record<string, unknown> | null): SubscriptionPlanReading {
  if (!auth) return { payer: 'not-signed-in' };
  if (auth.auth_mode === 'apikey') return { payer: 'api-key' };
  if (auth.auth_mode !== 'chatgpt') return { payer: 'unknown' };
  const tokens = objectAt(auth, 'tokens');
  const name = chatgptPlanName(chatgptPlanTypeOf(tokens?.id_token));
  return name ? { payer: 'subscription', plan: name } : { payer: 'subscription', plan: 'ChatGPT', tierUnknown: true };
}

export async function readCodexUsage(
  ctx: AgentAuthContext,
  plan: SubscriptionPlanReading
): Promise<SubscriptionUsageReading> {
  if (plan.payer === 'not-signed-in') return usageUnavailable('not-signed-in');
  if (plan.payer === 'custom-endpoint') return usageUnavailable('custom-endpoint');
  if (plan.payer !== 'subscription') return usageUnavailable('not-reported');
  try {
    const native = Boolean(ctx.env[CODEX_NATIVE_AUTH_ENDPOINT]);
    let tokens = objectAt(native ? (await requestNativeCodexAccess(ctx.env, { useToken: true }))?.credentials : await readCodexCredentials(ctx), 'tokens');
    const accessToken = tokens?.access_token;
    if (typeof accessToken !== 'string' || !accessToken) throw new Error('Codex 登录凭据中没有可读取的访问令牌。');
    // Refresh through Codex, the authority for this profile, rather than rotating its token independently.
    const payload = jwtPayload(accessToken);
    // `exp` is the issuer's clock; `serverNow()` is this runtime's best reading of real time (`@@@server-clock`).
    if (!native && typeof payload?.exp === 'number' && payload.exp * 1000 <= serverNow()) {
      await withCodexAppServer(ctx, server => server.request('account/read', { refreshToken: true }));
      tokens = objectAt(await readCodexCredentials(ctx), 'tokens');
    }
    const token = tokens?.access_token;
    if (typeof token !== 'string' || !token) throw new Error('Codex 登录已失效，请重新登录。');
    const accountId = tokens?.account_id;
    const response = await requestSubscriptionJson(ctx, 'https://chatgpt.com/backend-api/wham/usage', {
      authorization: `Bearer ${token}`,
      ...(typeof accountId === 'string' && accountId ? { 'ChatGPT-Account-Id': accountId } : {}),
    });
    const windows = windowsFromUsage(response);
    return windows.length > 0
      ? usageWindows(windows)
      : usageUnavailable('error', { message: 'Codex 答了，但没有任何额度窗口。', consoleUrl: CODEX_USAGE_PAGE });
  } catch (error) {
    return usageUnavailable('error', { message: errorMessage(error), consoleUrl: CODEX_USAGE_PAGE });
  }
}

type AdditionalRateLimit = { limit_name?: unknown; metered_feature?: unknown; rate_limit?: unknown };

/** primary/secondary are positions; the provider's duration supplies the labels. */
export function windowsFromUsage(response: unknown, now = Date.now()): SubscriptionUsageWindow[] {
  const snapshots: Array<[string | undefined, unknown]> = [[undefined, objectAt(response, 'rate_limit')]];
  const additional = (response as { additional_rate_limits?: (AdditionalRateLimit | null)[] } | null)?.additional_rate_limits;
  if (Array.isArray(additional)) for (const item of additional) {
    const name = item?.limit_name ?? item?.metered_feature;
    if (typeof name === 'string') snapshots.push([name, item?.rate_limit]);
  }
  return snapshots.flatMap(([group, snapshot]) => ['primary_window', 'secondary_window'].flatMap(key => {
    const window = objectAt(snapshot, key);
    const usedPercent = finiteNumber(window?.used_percent);
    if (usedPercent === undefined) return [];
    const seconds = finiteNumber(window?.limit_window_seconds);
    const resetAt = finiteNumber(window?.reset_at);
    const resetAfter = finiteNumber(window?.reset_after_seconds);
    return [{
      ...(group ? { group } : {}),
      ...(seconds !== undefined && seconds > 0 ? { windowMinutes: Math.ceil(seconds / 60) } : {}),
      usedPercent: clampPercent(usedPercent),
      ...(resetAt !== undefined ? { resetsAt: resetAt * 1000 } : resetAfter !== undefined && resetAfter >= 0 ? { resetsAt: now + resetAfter * 1000 } : {}),
    }];
  }));
}

/**
 * 起一个 `codex app-server`,握手、问一句、拿到回答就停掉整棵进程树。
 * env 用宿主给的那份(代理、CODEX_HOME 都在里面);app-server 的 stderr 只留最后一段做报错原话。
 */
export type CodexPrepareOptions = { verifyThreads?: readonly { id: string; path: string }[]; signal?: AbortSignal; onProgress?: (progress: CodexPreparation | null) => void };

/** Native initialize is also the migration's index preparation entry; it never edits state tables. */
export async function prepareCodexHistory(ctx: Pick<AgentAuthContext, 'cli' | 'env'>, options: CodexPrepareOptions = {}): Promise<void> {
  await withCodexAppServer(ctx, async server => server.initialized, options);
}

export type CodexAppServer = { initialized: unknown; request: (method: string, params: unknown) => Promise<unknown> };
export type CodexAppServerOptions = CodexPrepareOptions & {
  args?: readonly string[];
  requestTimeoutMs?: number;
  onAuthRevoked?: () => void;
  onAuthRefreshFailure?: () => void;
  /** Native OAuth coordinator retains its lease until the exact CLI has stopped. */
  processObserver?: { beforeSpawn(): Promise<void>; spawned(pid: number): Promise<void>; closed(): Promise<void> };
};
type PrivateDeviceLoginObserver = (params: unknown) => void;
type AppServerAttemptOptions = CodexAppServerOptions & {
  // Private device-login child must not attach diagnostics or scan/forward arbitrary stdout/stderr.
  onDeviceLoginCompleted?: PrivateDeviceLoginObserver;

};

export function withCodexAppServer<T>(ctx: Pick<AgentAuthContext, 'cli' | 'env'>, run: (server: CodexAppServer) => Promise<T>, options: CodexAppServerOptions = {}): Promise<T> {
  return retryCodexPreparation(() => withCodexAppServerAttempt(ctx, run, options), options);
}

export async function runPrivateCodexDeviceLogin(
  input: Pick<AgentAuthContext, 'cli' | 'env'>,
  events: Parameters<typeof authorizeCodexDevice>[1],
): Promise<{ email: unknown }> {
  const env = { ...input.env };
  const issuer = env.CODEX_APP_SERVER_LOGIN_ISSUER?.trim();
  if (issuer && issuer !== 'https://auth.openai.com') throw new Error('codex_device_sign_in_unavailable');
  // The host's selected Codex, not a bridge executable override or platform token.
  delete env.GUGU_CODEX_BIN;
  // A remote request cannot enable proxy credentials, alternate refresh endpoints, or ask
  // the child to delegate account access to a socket inherited from another provider flow.
  if (env.CODEX_REFRESH_TOKEN_URL_OVERRIDE || env[CODEX_NATIVE_AUTH_ENDPOINT]) throw new Error('codex_device_sign_in_unavailable');
  let observer: PrivateDeviceLoginObserver | undefined;
  return withCodexAppServerAttempt({ ...input, env }, async server => {
    const port: CodexDeviceLoginPort = {
      request: ({ method, params }) => server.request(method, params),
      onLoginCompleted(callback) {
        observer = callback;
        return () => { observer = undefined; };
      },
    };
    return authorizeCodexDevice(port, events);
  }, { signal: events.signal, onDeviceLoginCompleted: params => { observer?.(params); } });
}

async function withCodexAppServerAttempt<T>(ctx: Pick<AgentAuthContext, 'cli' | 'env'>, run: (server: CodexAppServer) => Promise<T>, options: AppServerAttemptOptions): Promise<T> {
  const { signal } = options;
  signal?.throwIfAborted();
  await options.processObserver?.beforeSpawn();
  const env: Partial<AgentAuthContext['env']> = ctx.env;
  const binary = env.GUGU_CODEX_BIN?.trim() || ctx.cli;
  let failure: Error | null = null;
  const owned = spawnOwnedChild(binary, [...options.args ?? [], ...nativeCodexSessionArgs(env), 'app-server'], { env, stdio: 'pipe', onError: error => { failure = error; } });
  const child = owned.child;
  let stderrTail = '';
  child.stderr?.on('data', (chunk: Buffer) => {
    if (options.onDeviceLoginCompleted) return;
    stderrTail = (stderrTail + chunk.toString('utf8')).slice(-8192);
    if (/refresh token.*(?:revoked|reused)|refresh_token_(?:revoked|reused)/i.test(stderrTail)) options.onAuthRevoked?.();
    if (/failed to refresh token/i.test(stderrTail)) options.onAuthRefreshFailure?.();
  });
  const pending = new Map<number, { resolve: (value: unknown) => void; reject: (error: Error) => void }>();
  const lines = createJsonlReader({ input: child.stdout });
  lines.on('line', line => {
    let message: { id?: number; method?: string; params?: unknown; result?: unknown; error?: { message?: unknown } };
    try { message = JSON.parse(line); } catch { return; }
    if (message.id === undefined && message.method === 'account/login/completed') {
      options.onDeviceLoginCompleted?.(message.params);
      return;
    }
    const waiter = typeof message.id === 'number' ? pending.get(message.id) : undefined;
    if (!waiter) return;
    pending.delete(message.id!);
    if (message.error) waiter.reject(new Error(options.onDeviceLoginCompleted
      ? 'Codex device sign-in request failed' : String(message.error.message ?? 'Codex request failed')));
    else waiter.resolve(message.result);
  });
  let nextId = 1;
  const request = (name: string, body: unknown) => new Promise<unknown>((resolve, reject) => {
    const id = nextId++; pending.set(id, { resolve, reject });
    child.stdin.write(JSON.stringify({ id, method: name, params: body }) + '\n');
  });
  const exited = new Promise<never>((_, reject) => {
    child.once('close', code => reject(failure ?? new Error('Codex app-server exited (' + code + ')')));
    child.once('error', reject);
  });
  exited.catch(() => {});
  let abort!: () => void;
  const aborted = new Promise<never>((_, reject) => {
    abort = () => reject(signal?.reason ?? new Error('Codex preparation cancelled'));
    signal?.addEventListener('abort', abort, { once: true });
  });
  const timedRequest = (method: string, params: unknown, phase: 'initialize' | 'request') => {
    const timeout = Promise.withResolvers<never>();
    const timer = setTimeout(() => timeout.reject(new Error(`Codex app-server ${phase} timed out`)), options.requestTimeoutMs ?? APP_SERVER_TIMEOUT_MS);
    const response = Promise.race([request(method, params), exited, aborted, timeout.promise]);
    const clearTimer = () => clearTimeout(timer);
    void response.then(clearTimer, clearTimer);
    return response;
  };
  let result: T;
  let stopFailed = false;
  try {
    if (options.processObserver) await options.processObserver.spawned(child.pid ?? 0);
    const initialized = await timedRequest('initialize', { clientInfo: { name: 'gugu', title: 'Gugu', version: '0' }, capabilities: null }, 'initialize');
    child.stdin.write(JSON.stringify({ method: 'initialized' }) + '\n');
    const server: CodexAppServer = { initialized, request: async (method, params) => {
      signal?.throwIfAborted();
      return await timedRequest(method, params, 'request');
    } };
    for (const expected of options.verifyThreads ?? []) {
      const response = await server.request('thread/read', { threadId: expected.id, includeTurns: false });
      const thread = objectAt(response, 'thread');
      // Native lookup can fall back to source rollouts after backfill; require the managed path.
      const path = typeof thread?.path === 'string' ? resolve(thread.path).replace(/\.zst$/, '') : null;
      if (thread?.id !== expected.id || path !== resolve(expected.path).replace(/\.zst$/, '')) {
        throw new Error('Codex returned a different imported session or rollout path');
      }
    }
    result = await run(server);
  } catch (error) {
    if (options.onDeviceLoginCompleted) throw new Error('Codex device sign-in unavailable');
    if (error instanceof Error) Object.assign(error, { stderrTail });
    throw error;
  } finally {
    signal?.removeEventListener('abort', abort); lines.close();
    if (options.processObserver) {
      await owned.stop({ graceMs: 2_000 });
      await options.processObserver.closed();
    } else if (options.onDeviceLoginCompleted) {
      try { await owned.stop({ graceMs: 2_000 }); }
      catch { stopFailed = true; }
    } else {
      await owned.stop({ graceMs: 2_000 }).catch(() => undefined);
    }
  }
  // A successful authorization is not usable until its private child has stopped.
  if (stopFailed) throw new Error('Codex device sign-in process did not stop');
  return result;
}
