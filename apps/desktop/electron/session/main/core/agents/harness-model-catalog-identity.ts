import { createHash } from 'node:crypto';
import type { SessionpageLeg } from '@shared/core/sessions/sessions';

/**
 * 「这一趟会跑哪一份东西」的身份材料 —— 由组合根注入，返回一段可比较的字符串。
 *
 * ## 为什么**不**复用 `AcpSpawnResolver`
 *
 * 算身份**不意味着起进程**。第一版就是拿 `resolveAcpSpawn` 顺手算的，结果 8 条用例当场变红：
 * 那批用例正是靠「解析器被调了几次」来判「第二趟探测跑没跑」「lookup 有没有等 harness」的，
 * 而它们判的是**起了几个进程**。把两件事挂在同一个出口上，就是把「我要知道跑哪一份」和
 * 「我要跑一份」混成一个动词 —— 用例替我把这个混淆抓了出来，这里按它分开。
 *
 * 拿不到（没装 / 运行时不兼容 / 这家不说 ACP）返回 `null`：身份未知就退回 TTL，
 * ❌ 不因为身份算不出来就把目录判成坏的。
 */
type SpawnIdentityResolver = (pluginId: string, leg: SessionpageLeg, connectionId?: string) => Promise<string | null>;

let resolveSpawnIdentity: SpawnIdentityResolver = async () => null;

export function setSpawnIdentityResolver(resolver: SpawnIdentityResolver): void {
  resolveSpawnIdentity = resolver;
}

/**
 * 这一趟探测的输入指纹 = 身份材料 + harness 版本。
 *
 * 严格地**推广**了旧的版本闸：从前是 `hash(版本)`，现在是 `hash(身份, 版本)`。
 * 身份算不出来时退化成前者，逐字保持旧行为（包括「缓存带版本、此刻还不知道版本 ⇒ 作废」那条自愈）。
 */
export async function resolveInputsHash(
  pluginId: string,
  leg: SessionpageLeg,
  harnessVersion: string | null,
  connectionId?: string
): Promise<string | null> {
  const identity = await resolveSpawnIdentity(pluginId, leg, connectionId).catch(() => null);
  // 两样都不知道 ⇒ 没有任何可比的身份，只能靠 TTL。
  if (identity === null && harnessVersion === null) return null;
  // 摘要而不是原文：身份材料里带着 env（含 API key），而指纹只需要回答「变没变」。
  return createHash('sha256')
    .update(JSON.stringify({ identity, harnessVersion }))
    .digest('hex')
    .slice(0, 16);
}
