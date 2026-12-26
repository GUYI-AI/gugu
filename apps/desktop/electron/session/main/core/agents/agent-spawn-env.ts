import { composeAgentSpawnEnv } from '@gugu/session-core/agents/agent-run-context';
import { harnessPinnedEnv } from '@gugu/session-core/agents/plugins';
import { getPlugin } from '@main/core/agents/plugin-registry';
import { resolveAgentHomeEnv } from '@main/core/agents/agent-home';
import { buildAgentEnv } from '@main/core/pty/pty-env';

/**
 * 只要「这一家跑起来带什么环境」的那一半,**不解析跑哪一份**(#5702)。
 *
 * 给依赖体检用:它的活就是问某一个绝对路径上的二进制「你是哪个版本」,路径由它自己定。
 * ⚠️ 这里不能改成调 `resolveLocalAgentRunContext` —— 那会去解析可执行文件,而解析器要问
 * 依赖管理器,于是体检 → 算环境 → 解析 → 体检,自己咬自己。
 */
export async function resolveLocalAgentSpawnEnv(
  providerId: string,
  purpose?: 'version-probe',
): Promise<Record<string, string>> {
  const [settings, configRootEnv] = await Promise.all([
    readProviderSettings(providerId),
    resolveAgentHomeEnv(providerId, purpose),
  ]);
  return composeAgentSpawnEnv(
    {
      cli: { kind: 'unresolved', message: 'env-only' },
      env: buildAgentEnv({
        agentApiVars: true,
        includeShellVar: true,
        providerVars: settings?.env ?? {},
      }),
      configRootEnv,
      // 体检问的是「会话里跑起来的是哪一版」—— copilot 关了自更新就不再挑缓存里更新的那份,
      // 探针不带同一格就会报出一个会话根本不跑的版本。
      pinnedEnv: pinnedEnv(providerId),
      extraArgs: [],
    },
    {}
  );
}

/**
 * ⚠️ 动态 import。设置那条链在加载时就会把整个 settings / plugin-registry 栈拽进来,
 *    而这个模块被 ACP transport 静态引用 —— 静态引会让一批只测路由的单测崩在 registry 的
 *    部分 mock 上(与 `harness-model-catalog.ts` 抬头记的是同一个坑)。
 */
export async function readProviderSettings(
  providerId: string
): Promise<{ env?: Record<string, string>; extraArgs?: string; sandbox?: boolean } | undefined> {
  const { providerOverrideSettings } = await import(
    '@main/core/settings/provider-settings-service'
  );
  return providerOverrideSettings.getItem(providerId);
}

/** Env the descriptor pins for this harness: self-update off (#6186), vendor data off. argv-only channels reach the terminal leg from the same declaration. */
export function pinnedEnv(providerId: string): Record<string, string> {
  return { ...harnessPinnedEnv(getPlugin(providerId).capabilities.sessionBundle) };
}
