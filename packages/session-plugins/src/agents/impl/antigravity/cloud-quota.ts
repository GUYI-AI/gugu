import { createReadStream } from 'node:fs';
import { open, stat } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import type { AgentAuthContext, SubscriptionUsageReading, SubscriptionUsageWindow } from '@gugu/session-core/agents/plugins';
import { fetchWithEnv } from '@gugu/core/shared/egress';
import { clampPercent, errorMessage, finiteNumber, objectAt, readJsonObject, usageUnavailable, usageWindows } from '../../helpers/subscription';

/**
 * Antigravity 的余量:直接问 agy 自己 `/usage` 问的那个接口,不起 agy 的打印模式。
 *
 * ## 为什么不跑 `agy usage` / `agy -p /usage`
 *
 * 两条都先过 agy 客户端里的资格闸(`printmode.waitForEligibility`),判「not currently available in your location」
 * 的号直接退出，哪怕这个号聊天照常(#4640)。资格闸只在客户端：同一个号拿同一份登录直接问接口，照样给数
 * (2026-12-06 在这样一个 Google AI Pro 号上实测：两组额度、各有 5 小时和每周两格)。
 *
 * ## 读法(全部出自 agy 1.5.24/1.5.25 二进制里的 proto 描述符，以及上面那次实测)
 *
 *  1. 登录：agy 存在托管根里的 `.gemini/jetski-standalone-oauth-token`(1.5.x;更早是 `antigravity-cli/antigravity-oauth-token`),
 *     `{token:{access_token, refresh_token, expiry}}`。只读，❌ 写回:Google 的 refresh token 不轮换，自己续一次
 *     不影响 agy 手上那份。
 *  2. 续期用 agy 自己的 OAuth client。它编在 agy 二进制里(有好几对),❌ 抄进仓库：运行时从本机那份 agy 里读出来，
 *     逐对试，哪一对接受这个 refresh token 就用哪一对，按二进制缓存。
 *  3. `POST daily-cloudcode-pa…/v1internal:loadCodeAssist` 拿 project,再 `retrieveUserQuotaSummary {project}`,
 *     返回 `groups[].buckets[]{window:'5h'|'weekly', remainingFraction, resetTime}`。
 *     ⚠️ 两个请求都要带 agy 的 User-Agent `antigravity/<版本> <os>/<arch>`:不带时 loadCodeAssist 把它当成已停用的
 *        「Gemini Code Assist for individuals」客户端(`UNSUPPORTED_CLIENT`),不给 project,额度那一问随之 403。
 *        版本取本机 agy 自己报的(托管目录名会落后于它的自动更新)。
 */

const CODE_ASSIST = 'https://daily-cloudcode-pa.googleapis.com/v1internal';
const TOKEN_URL = 'https://oauth2.googleapis.com/token';
const TOKEN_FILES = ['.gemini/jetski-standalone-oauth-token', '.gemini/antigravity-cli/antigravity-oauth-token'];
const WINDOW_MINUTES: Record<string, number> = { '5h': 300, weekly: 10_080 };
const VERSION_TIMEOUT_MS = 10_000;

type AgyBinary = { path: string; version: string; clients: Array<[string, string]> };
type OAuthClient = [id: string, secret: string];

const binaries = new Map<string, Promise<AgyBinary>>();
const acceptedClient = new Map<string, OAuthClient>();
const accessTokens = new Map<string, { token: string; expiresAt: number }>();

export async function readAntigravityCloudQuota(ctx: AgentAuthContext): Promise<SubscriptionUsageReading> {
  try {
    const stored = await storedToken(ctx);
    if (!stored) return usageUnavailable('not-reported', { message: `托管根里没有 agy 的登录凭据(${TOKEN_FILES.join('、')})。` });
    const agy = await agyBinary(ctx);
    const token = await accessToken(ctx, stored, agy);
    const headers = { authorization: `Bearer ${token}`, 'user-agent': `antigravity/${agy.version} ${goPlatform()}` };
    const load = await postJson(ctx, `${CODE_ASSIST}:loadCodeAssist`, headers,
      { metadata: { ideType: 'ANTIGRAVITY', platform: codeAssistPlatform(), pluginType: 'GEMINI' } });
    const project = projectOf(load);
    if (!project) {
      const reasons = ((load as { ineligibleTiers?: Array<{ reasonCode?: unknown }> }).ineligibleTiers ?? []).map(tier => tier?.reasonCode);
      return usageUnavailable('not-reported', { message: `loadCodeAssist 没给 project(${reasons.join(', ') || '无原因'})。` });
    }
    const windows = windowsFromQuotaSummary(await postJson(ctx, `${CODE_ASSIST}:retrieveUserQuotaSummary`, headers, { project }));
    return windows.length > 0 ? usageWindows(windows) : usageUnavailable('not-reported', { message: '额度接口答了，但没有额度窗口。' });
  } catch (error) {
    // Settings shows nothing for a usage Antigravity cannot report (#4676); the reason stays in the usage log.
    return usageUnavailable('not-reported', { message: errorMessage(error) });
  }
}

/** `retrieveUserQuotaSummary` → windows in the vendor's group order; every group keeps its name, a bucket without a fraction is skipped. */
export function windowsFromQuotaSummary(response: unknown): SubscriptionUsageWindow[] {
  const groups = (response as { groups?: unknown } | null)?.groups;
  if (!Array.isArray(groups)) return [];
  return groups.flatMap((group: { displayName?: unknown; buckets?: unknown }) => (Array.isArray(group?.buckets) ? group.buckets : [])
    .flatMap((bucket: Record<string, unknown>) => {
      const remaining = finiteNumber(bucket?.remainingFraction);
      if (remaining === undefined || bucket.disabled === true) return [];
      const minutes = typeof bucket.window === 'string' ? WINDOW_MINUTES[bucket.window] : undefined;
      const resetsAt = typeof bucket.resetTime === 'string' ? Date.parse(bucket.resetTime) : NaN;
      return [{
        ...(typeof group.displayName === 'string' ? { group: group.displayName } : {}),
        ...(minutes !== undefined ? { windowMinutes: minutes } : {}),
        usedPercent: clampPercent(Math.round((1 - remaining) * 1000) / 10),
        ...(Number.isFinite(resetsAt) ? { resetsAt } : {}),
      }];
    })
    // Within a group, 5 hours before weekly, the order of the row's bars and the other providers' cards.
    .sort((a: SubscriptionUsageWindow, b: SubscriptionUsageWindow) => (a.windowMinutes ?? Infinity) - (b.windowMinutes ?? Infinity)));
}

async function storedToken(ctx: AgentAuthContext): Promise<{ refresh: string; access?: string; expiresAt?: number } | null> {
  for (const path of TOKEN_FILES) {
    const token = objectAt(await readJsonObject(ctx, path), 'token');
    if (typeof token?.refresh_token !== 'string' || !token.refresh_token) continue;
    const expiresAt = typeof token.expiry === 'string' ? Date.parse(token.expiry) : NaN;
    return {
      refresh: token.refresh_token,
      ...(typeof token.access_token === 'string' && token.access_token ? { access: token.access_token } : {}),
      ...(Number.isFinite(expiresAt) ? { expiresAt } : {}),
    };
  }
  return null;
}

async function accessToken(ctx: AgentAuthContext, stored: { refresh: string; access?: string; expiresAt?: number }, agy: AgyBinary) {
  const soon = Date.now() + 60_000;
  if (stored.access && stored.expiresAt !== undefined && stored.expiresAt > soon) return stored.access;
  const cached = accessTokens.get(stored.refresh);
  if (cached && cached.expiresAt > soon) return cached.token;
  const known = acceptedClient.get(agy.path);
  for (const [id, secret] of known ? [known] : agy.clients) {
    const response = await fetchWithEnv(ctx.env, TOKEN_URL, {
      method: 'POST',
      headers: { 'content-type': 'application/x-www-form-urlencoded', accept: 'application/json' },
      body: new URLSearchParams({ grant_type: 'refresh_token', client_id: id, client_secret: secret, refresh_token: stored.refresh }).toString(),
      timeoutMs: 20_000,
      redirect: 'error',
    });
    const body = (await response.json().catch(() => null)) as { access_token?: unknown; expires_in?: unknown } | null;
    if (response.ok && typeof body?.access_token === 'string') {
      acceptedClient.set(agy.path, [id, secret]);
      accessTokens.set(stored.refresh, { token: body.access_token, expiresAt: Date.now() + (finiteNumber(body.expires_in) ?? 3600) * 1000 });
      return body.access_token;
    }
  }
  throw new Error('agy 自带的 OAuth client 都不接受这份登录。');
}

/** `ctx.cli` is Gugu's launcher (`exec '<executable>' "$@"`, or `"%~dp0<relative>" %*` on Windows) or the executable itself. */
async function agyBinary(ctx: AgentAuthContext): Promise<AgyBinary> {
  const path = await launcherTarget(ctx.cli);
  const { size, mtimeMs } = await stat(path);
  const key = `${path}:${size}:${mtimeMs}`;
  let binary = binaries.get(key);
  if (!binary) {
    binary = (async () => {
      const { stdout } = await ctx.exec(path, ['--version'], { timeout: VERSION_TIMEOUT_MS, env: { AGY_CLI_DISABLE_AUTO_UPDATE: 'true' } });
      const version = stdout.match(/\d+\.\d+\.\d+/)?.[0];
      if (!version) throw new Error(`agy --version 没报版本号:${stdout.slice(0, 80)}`);
      const clients = await oauthClientsIn(path);
      if (clients.length === 0) throw new Error(`agy 二进制里没有 OAuth client:${path}`);
      return { path, version, clients };
    })();
    binaries.set(key, binary);
    binary.catch(() => binaries.delete(key));
  }
  return binary;
}

async function launcherTarget(file: string): Promise<string> {
  const handle = await open(file, 'r');
  try {
    const head = Buffer.alloc(4096);
    const { bytesRead } = await handle.read(head, 0, head.length, 0);
    const text = head.subarray(0, bytesRead).toString('utf8');
    const windows = /^@echo off/i.test(text) ? text.match(/^"%~dp0([^"]+)"/m)?.[1] : undefined;
    if (!text.startsWith('#!') && !windows) return file;
    const target = windows ? join(dirname(file), windows) : text.match(/^exec '([^']+)'/m)?.[1];
    if (!target) throw new Error(`认不出 agy 启动器指向的程序:${file}`);
    return launcherTarget(target);
  } finally {
    await handle.close();
  }
}

/** Every client id × secret in the binary, streamed (the binary is ~300 MB) with an overlap for matches across chunks. */
async function oauthClientsIn(path: string): Promise<OAuthClient[]> {
  const ids = new Set<string>();
  const secrets = new Set<string>();
  let tail = '';
  for await (const chunk of createReadStream(path, { encoding: 'latin1', highWaterMark: 8 << 20 })) {
    const text = tail + (chunk as string);
    for (const match of text.matchAll(/\d{6,}-[a-z0-9]{20,}\.apps\.googleusercontent\.com/g)) ids.add(match[0]);
    for (const match of text.matchAll(/GOCSPX-[\w-]{28}/g)) secrets.add(match[0]);
    tail = text.slice(-128);
  }
  return [...ids].flatMap(id => [...secrets].map((secret): OAuthClient => [id, secret]));
}

async function postJson(ctx: AgentAuthContext, url: string, headers: Record<string, string>, body: unknown): Promise<unknown> {
  const response = await fetchWithEnv(ctx.env, url, {
    method: 'POST',
    headers: { accept: 'application/json', 'content-type': 'application/json', ...headers },
    body: JSON.stringify(body),
    timeoutMs: 20_000,
    redirect: 'error',
  });
  // Vendor bodies can echo the account; only the status and Google's reason code leave this function.
  if (!response.ok) {
    const reason = ((await response.json().catch(() => null)) as { error?: { status?: unknown; details?: Array<{ reason?: unknown }> } } | null)?.error;
    throw new Error(`${url.split(':').pop()} HTTP ${response.status} ${[reason?.status, reason?.details?.[0]?.reason].filter(v => typeof v === 'string').join(' ')}`.trim());
  }
  return response.json();
}

function projectOf(load: unknown): string | undefined {
  const project = (load as { cloudaicompanionProject?: unknown } | null)?.cloudaicompanionProject;
  if (typeof project === 'string' && project) return project;
  const id = objectAt(load, 'cloudaicompanionProject')?.id;
  return typeof id === 'string' && id ? id : undefined;
}

/** Go's GOOS/GOARCH, the form agy's own User-Agent carries (`darwin/arm64`). */
function goPlatform(): string {
  const os = process.platform === 'win32' ? 'windows' : process.platform;
  const arch = process.arch === 'x64' ? 'amd64' : process.arch;
  return `${os}/${arch}`;
}

function codeAssistPlatform(): string {
  const os = { darwin: 'DARWIN', linux: 'LINUX', win32: 'WINDOWS' }[process.platform as string];
  const arch = { arm64: 'ARM64', x64: 'AMD64' }[process.arch as string];
  return os && arch ? `${os}_${arch}` : 'PLATFORM_UNSPECIFIED';
}
