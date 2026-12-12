import { stat } from 'node:fs/promises';
import { join } from 'node:path';
import type {
  AgentAuthContext,
  AgentAuthStatus,
  ISubscriptionBehavior,
  SubscriptionPlanReading,
  SubscriptionUsageReading,
} from '@gugu/session-core/agents/plugins';
import {
  readJsonObject,
  usageUnavailable,
} from '../../helpers/subscription';
import { ANTIGRAVITY_CLI_SETTINGS_PATH, antigravityCliAuthStatus } from './auth';
import { readAgyAcpTier, readCachedAgyTier } from './acp-tier';
import { readAntigravityStatusLineQuota } from './status-line-quota';

/**
 * Antigravity 的「订阅」读数(product spec)。读的是 `agy` 自己那条登录。
 *
 * 用量:交互式 agy 交给 statusLine 的那份 JSON(见 ./status-line-quota.ts),账号与额度出自同一份快照;
 * ❌ 打印模式(`agy usage` / `-p /usage`)—— 它先过自己的资格闸，被判地区不符的号直接退出，哪怕聊天照常能用。
 *
 * 套餐:优先读同一登录的 `agy acp` 的 `session/new._meta.antigravity.tier.name`(ACP 1.4+官方扩展),
 * 只握手、不开推理、不触发登录。旧 CLI 不提供此字段时，Antigravity 桌面版(IDE)的旧缓存仍作后备:
 * `User/globalStorage/state.vscdb` 的 `antigravityUnifiedStateSync.userStatus`(两层 base64 包着 protobuf,
 * 里面是 `g1-pro-tier` + 「Google AI Pro」,本机实测)。它只和 IDE 上一次运行一样新 ⇒ 随读数给 `planAsOf`。
 * 没装 IDE / 读不出 ⇒ 档位读不出。Ultra 的 5x / 20x 只能按内部编号分，对应关系没验证 ⇒ Ultra 一律 `tierUnknown`。
 */

const SQLITE_TIMEOUT_MS = 5_000;
const USER_STATUS_KEY = 'antigravityUnifiedStateSync.userStatus';

export function antigravitySubscriptionBehavior(): ISubscriptionBehavior {
  return { readPlan: readAntigravityPlan, readUsage: readAntigravityUsage };
}

export async function readAntigravityPlan(ctx: AgentAuthContext): Promise<SubscriptionPlanReading> {
  const settings = await readJsonObject(ctx, ANTIGRAVITY_CLI_SETTINGS_PATH);
  if (settings?.modelProvider === 'gemini') return { payer: 'api-key' };

  const cachedTier = await readCachedAgyTier(ctx);
  if (cachedTier?.kind === 'tier') return { payer: 'subscription', plan: cachedTier.name, planAsOf: cachedTier.asOf };

  const auth = await antigravityCliAuthStatus(ctx);
  if (auth.kind === 'unauthenticated') return { payer: 'not-signed-in' };
  if (auth.kind === 'unknown') return { payer: 'unknown', ...(auth.message ? { message: auth.message } : {}) };

  const tier = await readAgyAcpTier(ctx);
  if (tier?.kind === 'not-signed-in') return { payer: 'not-signed-in' };
  if (tier?.kind === 'tier') return { payer: 'subscription', plan: tier.name, ...(tier.asOf !== undefined ? { planAsOf: tier.asOf } : {}) };

  // On Linux the IDE cache cannot establish identity with the CLI's current keyring account either.
  const cached = process.platform === 'darwin' && !ctx.env.SSH_CONNECTION?.trim() ? await readIdeTier(ctx) : null;
  if (!cached) return { payer: 'subscription', plan: 'Google AI', tierUnknown: true };
  return {
    payer: 'subscription',
    plan: cached.name,
    ...(cached.tierUnknown ? { tierUnknown: true } : {}),
    ...(cached.asOf !== undefined ? { planAsOf: cached.asOf } : {}),
  };
}

type IdeTier = { id: string; name: string; tierUnknown: boolean; asOf?: number };

/** IDE 的状态库在**真** home 下(ctx.fs 锚在咕咕的托管 home 上，所以这里按 `HOME` 拼绝对路径)。 */
async function readIdeTier(ctx: AgentAuthContext): Promise<IdeTier | null> {
  const home = ctx.env.HOME?.trim();
  if (!home) return null;
  const db = join(home, 'Library/Application Support/Antigravity IDE/User/globalStorage/state.vscdb');
  const modified = await stat(db).then((info) => info.mtimeMs, () => null);
  if (modified === null) return null;
  try {
    const { stdout } = await ctx.exec(
      'sqlite3',
      ['-readonly', db, `select value from ItemTable where key='${USER_STATUS_KEY}'`],
      { timeout: SQLITE_TIMEOUT_MS }
    );
    const tier = tierFromUserStatus(stdout.trim());
    return tier ? { ...tier, asOf: modified } : null;
  } catch {
    return null;
  }
}

/**
 * 缓存值 → 档位。外层 base64 解开后里面还有一段 base64 包着的 protobuf;在里面找档位编号，
 * 紧跟着的那个字符串字段(protobuf tag 0x12 + 长度)就是 Google 自己给的名字。
 */
function tierFromUserStatus(value: string): { id: string; name: string; tierUnknown: boolean } | null {
  if (!value) return null;
  const outer = Buffer.from(value, 'base64').toString('latin1');
  const candidates = [outer, ...(outer.match(/[A-Za-z0-9+/=]{200,}/g) ?? []).map((run) => Buffer.from(run, 'base64').toString('latin1'))];
  for (const text of candidates) {
    const match = /(g1-[a-z-]+-tier|free-tier|standard-tier|legacy-tier)\x12([\s\S])/.exec(text);
    if (!match) continue;
    const id = match[1]!;
    const length = match[2]!.charCodeAt(0);
    const start = match.index + id.length + 2;
    const name = text.slice(start, start + length);
    if (name.length !== length || !/^[\x20-\x7e]+$/.test(name)) continue;
    return { id, name, tierUnknown: id.startsWith('g1-ultra') };
  }
  return null;
}

export async function readAntigravityUsage(
  ctx: AgentAuthContext,
  plan: SubscriptionPlanReading,
  signIn: AgentAuthStatus
): Promise<SubscriptionUsageReading> {
  if (plan.payer === 'not-signed-in') return usageUnavailable('not-signed-in');
  if (plan.payer !== 'subscription') return usageUnavailable('not-reported');
  return readAntigravityStatusLineQuota(ctx, signIn);
}
