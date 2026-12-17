import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { AgentAuthContext, AgentAuthStatus } from '@gugu/session-core/agents/plugins';
import { agyProbeProfileEnv, createAgyProbeRoot } from './acp-tier';
import { rememberedAgyAccount } from './account-memory';
import { ANTIGRAVITY_PROBE_LAUNCH_SCRIPT } from './session-bundle';
import { jwtPayload, readJsonObject } from '../../helpers/subscription';

/** 配置根 —— 咕咕托管的 `.gemini`,经 `GEMINI_HOME` 交给启动器与 `--gemini-dir`。 */
const ANTIGRAVITY_HOME_ENV = 'GEMINI_HOME';
/** macOS 钥匙串:`find-generic-password` 不带 `-w` 只问在不在、不弹框(在 = 0,不在 = 44)。 */
const SECURITY = '/usr/bin/security';
const KEYCHAIN_ITEM_NOT_FOUND = 44;

function messageOf(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

/**
 * `agy` 的登录。登录入口:`agy acp --login --gemini-dir <选中账号根>`。官方 CLI ACP 指南说明它与交互式 `agy`
 * 共用缓存凭据(https://antigravity.google/docs/cli/acp)。独立账号在 SSH 文件存储模式下登录,
 * 不把别的账号覆盖到全局钥匙串;登录状态直接读该目录的凭据,原生 macOS 登录只查钥匙串元信息。
 * 它跟终端腿走**同一个启动器**(`ANTIGRAVITY_LAUNCH_SCRIPT`,只换 `agy` 这一个进程的 HOME)、同一份
 * 可执行文件,所以登录落进的就是会话会读的那个托管根与那份钥匙串。
 */
export const ANTIGRAVITY_CLI_LOGIN_METHOD_ID = 'google';

/**
 * `agy` 自己的设置文件(托管根 `.gemini` 下)。API key 模式的开关在这里:
 * `{"modelProvider":"gemini"}` + 环境里的 `GEMINI_API_KEY`(docs/cli/install「Using a Gemini API key」:
 * 「Only setting a `GEMINI_API_KEY` environment variable on its own has no effect」)。
 */
export const ANTIGRAVITY_CLI_SETTINGS_PATH = '.gemini/antigravity-cli/settings.json';

export async function antigravityCliAuthStatus(
  ctx: AgentAuthContext,
  platform: NodeJS.Platform = process.platform
): Promise<AgentAuthStatus> {
  // 手上这把 fs 与 `agy` 会读的那份托管根不是同一处时,API key 模式判不了。
  const relocated = ctx.env[ANTIGRAVITY_HOME_ENV]?.trim();
  if (relocated && !ctx.fsFollowsConfigRoot) {
    return {
      kind: 'unknown',
      message: `${ANTIGRAVITY_HOME_ENV} 指向 ${relocated},咕咕这条 home 相对的读法照不到 agy 的 settings.json。`,
    };
  }

  // 先看它是不是 API key 模式 —— 那时它根本不走账号(「the CLI never establishes an account session」)。
  let content: string | null;
  try {
    content = await ctx.fs.read(ANTIGRAVITY_CLI_SETTINGS_PATH);
  } catch (error) {
    return { kind: 'unknown', message: `无法读取 ${ANTIGRAVITY_CLI_SETTINGS_PATH}:${messageOf(error)}` };
  }
  if (content !== null) {
    let provider: unknown;
    try {
      provider = (JSON.parse(content) as { modelProvider?: unknown } | null)?.modelProvider;
    } catch (error) {
      return { kind: 'unknown', message: `${ANTIGRAVITY_CLI_SETTINGS_PATH} 解析失败:${messageOf(error)}` };
    }
    // 「`gemini` is the only accepted value」(同页 Troubleshooting 表);别的值它当没设、照常走账号。
    if (provider === 'gemini') {
      return ctx.env.GEMINI_API_KEY?.trim()
        ? { kind: 'authenticated' }
        : {
            kind: 'unknown',
            message: 'agy 设成了 Gemini API key 模式,但咕咕交给它的环境里没有 GEMINI_API_KEY(它会起不来)。',
          };
    }
  }

  const keychain = await keychainSignIn(ctx, platform);
  if (keychain) return keychain;

  // Saved file credentials are authoritative about a saved sign-in, just like Codex's auth.json.
  // Reading status must not fetch the entire model catalog each time Settings opens.
  const stored = await readJsonObject(ctx, '.gemini/antigravity-cli/antigravity-oauth-token');
  if (stored) {
    const token = stored.token as Record<string, unknown> | undefined;
    if (token && typeof token.refresh_token === 'string' && token.refresh_token.trim()) {
      const email = stored.id_token_email ?? jwtPayload(token.id_token)?.email;
      return { kind: 'authenticated', credentialKind: 'subscription', ...(typeof email === 'string' ? { account: email } : {}) };
    }
  }
  // agy's SSH mode deliberately bypasses the global keyring. Never fall through to another account.
  if (ctx.env.SSH_CONNECTION?.trim() || platform === 'darwin') return { kind: 'unauthenticated' };
  return agyModelsAuthStatus(ctx, platform);
}

/**
 * A native macOS sign-in: agy uses the login keychain whenever it is unlocked and its token file only as a fallback
 * (agy 1.5.16 changelog: "when your login Keychain is unlocked, `agy` now reuses it and falls back to file-based token
 * storage when locked"). The keychain item's existence is asked, never its secret; the account is the one agy last named
 * for this same sign-in (./account-memory.ts). A saved account (file storage forced) and an SSH session use the file.
 * null: not this case, or no keychain item; the token file decides.
 */
async function keychainSignIn(ctx: AgentAuthContext, platform: NodeJS.Platform): Promise<AgentAuthStatus | null> {
  if (platform !== 'darwin' || ctx.env.SSH_CONNECTION?.trim() || ctx.env.AGY_CLI_FORCE_FILE_TOKEN_STORAGE?.trim()) return null;
  try {
    await ctx.exec(SECURITY, ['find-generic-password', '-s', 'gemini', '-a', 'antigravity'], { timeout: 5_000 });
  } catch (error) {
    if ((error as { code?: unknown })?.code === KEYCHAIN_ITEM_NOT_FOUND) return null;
    return { kind: 'unknown', message: `读钥匙串失败:${messageOf(error)}` };
  }
  const account = await rememberedAgyAccount(ctx);
  return { kind: 'authenticated', credentialKind: 'subscription', ...(account ? { account } : {}) };
}

/**
 * Status reads (`agy models`) for commands that lack --gemini-dir. They see the managed account but an empty
 * MCP configuration, so reading a status never starts the person's MCP servers: POSIX through the probe launcher's
 * shadow home, Windows through a scratch profile (HOME/USERPROFILE) holding copies of the credentials, removed after.
 */
export async function execAntigravityCli(
  ctx: AgentAuthContext, args: string[], timeout: number, platform = process.platform
): Promise<Awaited<ReturnType<AgentAuthContext['exec']>>> {
  const geminiHome = ctx.env[ANTIGRAVITY_HOME_ENV]?.trim();
  if (!geminiHome) throw new Error('Antigravity CLI requires the managed GEMINI_HOME');
  if (platform === 'win32') {
    const scratch = await mkdtemp(join(tmpdir(), 'gugu-agy-status-'));
    try {
      await createAgyProbeRoot(geminiHome, scratch);
      return await ctx.exec(ctx.cli, args, { timeout, env: agyProbeProfileEnv(scratch, platform) });
    } finally {
      await rm(scratch, { recursive: true, force: true });
    }
  }
  return ctx.exec(
    '/usr/bin/env',
    [`${ANTIGRAVITY_HOME_ENV}=${geminiHome}`, '/bin/sh', '-c', ANTIGRAVITY_PROBE_LAUNCH_SCRIPT, ctx.cli, ...args],
    { timeout }
  );
}

/**
 * 问 `agy` 自己登没登(#6335):`agy models` 没登录时退出码 1、stderr
 * 「Error: Please sign in to view available models. Launch the CLI without arguments to sign in.」,
 * 登录了列出模型、退出码 0(agy 1.2.14 实测:Linux 未登录 2.2s;mac1 已登录 4s)。
 * ❌ 咕咕自己去读凭据:同一个 agy 1.2.14 在 mac 上能写钥匙串(service `gemini` / account `antigravity`,
 * 09-24 实测),钥匙串锁着时(经 SSH 登录)就写进 `.gemini/antigravity-cli/antigravity-oauth-token`
 * (10-02 mac1 实测,钥匙串那一项 44);Linux 上是 Secret Service(二进制带 zalando/go-keyring)。
 * 落点由它定、会变,判据交给写凭据的那个程序。
 * 与终端腿同一个启动器(只换 `agy` 这一个进程的 HOME,mac 上顺带接好钥匙串的软链):`agy models` 会在
 * HOME 下建 `.gemini/antigravity-cli/`,用真 HOME 跑就是往用户自己的家里写。启动器靠 `GEMINI_HOME`
 * 找影子 home,宿主的 exec 不带 `ctx.env`,所以经 `env` 交给它。
 * 超时 15 秒:它要联网拉模型列表(不是只读本地),2026-10-13 本机经启动器实测 3.2–4.0 秒、偶尔过 5 秒 ——
 * 原先照 claude `auth status`(纯本地)定的 5 秒会把「登着」偶发读成「判不出」。
 */
const AGY_MODELS_TIMEOUT_MS = 15_000;
const AGY_SIGNED_OUT = /please sign in/i;

async function agyModelsAuthStatus(ctx: AgentAuthContext, platform: NodeJS.Platform): Promise<AgentAuthStatus> {
  const geminiHome = ctx.env[ANTIGRAVITY_HOME_ENV]?.trim();
  if (!geminiHome) return { kind: 'unknown', message: `宿主没给 ${ANTIGRAVITY_HOME_ENV},找不到 agy 的托管根。` };
  try {
    await execAntigravityCli(ctx, ['models'], AGY_MODELS_TIMEOUT_MS, platform);
    return { kind: 'authenticated' };
  } catch (error) {
    const { code, stderr, stdout, killed } = (error ?? {}) as {
      code?: unknown;
      stderr?: unknown;
      stdout?: unknown;
      killed?: unknown;
    };
    if (code === 1 && AGY_SIGNED_OUT.test(`${String(stderr ?? '')}\n${String(stdout ?? '')}`)) {
      return { kind: 'unauthenticated', message: 'agy 报告还没登录。' };
    }
    // 这句会原样摆到设置里给人看:execFile 的 message 开头是整条命令(连启动器脚本),❌ 拿它当原因。
    if (killed === true) {
      return { kind: 'unknown', message: `agy models ${AGY_MODELS_TIMEOUT_MS / 1000} 秒没答完(它要联网拉模型列表)。` };
    }
    const said = lastLine(stderr) ?? lastLine(stdout);
    return said !== undefined && typeof code === 'number'
      ? { kind: 'unknown', message: `agy models 失败(退出码 ${code}):${said}` }
      : { kind: 'unknown', message: `agy models 失败:${messageOf(error)}` };
  }
}

function lastLine(output: unknown): string | undefined {
  if (typeof output !== 'string') return undefined;
  return output.trim().split('\n').at(-1)?.trim() || undefined;
}
