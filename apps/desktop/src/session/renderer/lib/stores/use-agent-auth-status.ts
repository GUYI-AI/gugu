import {
  type AgentConfigAuthError,
  type AuthStatusModelState,
} from '@gugu/session-core/workspace-server/agent-config';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { refreshFailure, useReplica } from '@/lib/replica';
import { agentConfigList } from './live/agent-config-list';
import { getAgentConfigRuntimeClient } from '@renderer/lib/agent-config/runtime-client';
import { log } from '@renderer/utils/logger';
import { expiredProviderIds } from './harness-auth-expiry';

function authErrorMessage(error: AgentConfigAuthError): string {
  return 'message' in error ? error.message : error.type;
}

/**
 * 「这一家登没登」—— 读的是**已有**那条判据通道,❌ 没有第二条探测路。
 *
 * 状态由 agent-config worker 的 `AgentAuthManager` 探出来并发布进 `agents.list` 这份 live state
 * (`packages/session-runtime/src/agent-config/runtime/auth.ts`);登录终端(`AgentSignInModal` 经
 * `AcpAuthLoginBinding`)读的就是这同一个 `agentConfigList`。所以这里只做两件事:
 *
 *  1. 订阅那份 state,取这一家的 `auth` 格 —— 登录终端跑完把新读数发布进来时,这一行**自己**就翻。
 *  2. 挂载时请 worker 探一次(`refreshAuthStatus`,在途按「这一家 × 这一份 CLI」去重)。
 *     ⚠️ 不探就只能读到进程开起来至今**碰巧**被别人触发过的那次读数 —— 多数时候是从来没探过,
 *        即 `{kind:'unknown'}`。那不是「判不出」,是「没问过」。
 *
 * ❌ 不把登录态塞进 `agents.listManagement` 那份 payload:那是 5 分钟 staleTime 的快照,而登录态
 *    要在登录终端关掉的那一刻就变。两者形状一样、时效完全不同,混在一格里必然漂。
 */
/**
 * `probe: false` = 只订阅那份 live state,❌ 挂载时去跑一次 CLI 的 status(#6264)。
 * 给只关心「登录已失效」的面用(模型清单、会话页、图标角标):那一格由 worker 发布,不用探就在;
 * 而每开一次模型清单就起一个 `codex login status` 进程是白付的代价。
 */
type AuthStatusOptions = {
  probe?: boolean;
  /** #6264 问哪台机器上的登录态(会话 / 新建框在别的机器上时);缺席 / null = 本机。 */
  machine?: string | null;
};

export function useAgentAuthStatus(
  providerId: string | null | undefined,
  options: AuthStatusOptions = {}
) {
  const probeOnMount = options.probe !== false;
  const machine = options.machine ?? null;
  const list = useReplica(agentConfigList, [machine]);
  /** 探不出来:落一个终局的「判不出」(只在还没有任何真读数时用)。 */
  const [probeFailure, setProbeFailure] = useState<{ key: string; message: string } | null>(null);
  const subject = `${machine ?? ''}\u0001${providerId ?? ''}`;
  const failed = probeFailure?.key === subject ? probeFailure.message : undefined;
  const probeRef = useRef<(() => Promise<void>) | null>(null);

  useEffect(() => {
    probeRef.current = null;
    if (!providerId) return;
    let disposed = false;
    const probe = async () => {
      const client = await getAgentConfigRuntimeClient(machine);
      const result = await client.refreshAuthStatus({ providerId });
      if (result.success || disposed) return;
      log.warn('Agent auth status probe failed', { providerId, error: result.error });
      // 探不出也要落一个**终局**读数。❌ 不让「正在检查」转到天荒地老 —— 那是把「问不出来」画成「还在问」。
      setProbeFailure({ key: subject, message: authErrorMessage(result.error) });
    };
    probeRef.current = probe;
    if (probeOnMount) void probe().catch((error: unknown) => log.warn('Agent auth status probe failed', { providerId, error }));
    return () => { disposed = true; };
  }, [providerId, probeOnMount, machine, subject]);

  const auth = useMemo((): AuthStatusModelState | null => {
    // 通道根本没建起来(wire 不在 / runtime 掉线)同样落终局读数;读到过、重读没成也一样(❌ 上次的登录态当成现在的)。
    const listFailure = refreshFailure(list);
    if (listFailure) return providerId ? { status: { kind: 'unknown', message: listFailure.message }, login: null } : null;
    const entry = list.state === 'value' && providerId ? list.value[providerId] : undefined;
    return entry?.auth ?? (failed !== undefined ? { status: { kind: 'unknown', message: failed }, login: null } : null);
  }, [list, providerId, failed]);

  /** 登录终端关掉之后再问一次 —— 关窗那一刻的旧读数 ❌ 不是本次的结果(见 `login-success.ts`)。 */
  const refresh = useCallback(async () => {
    await probeRef.current?.();
  }, []);

  const connectionAuth = list.state === 'value' && providerId ? list.value[providerId]?.connectionAuth : undefined;
  return { auth, connectionAuth, refresh };
}

/**
 * #6264 这台机器上此刻「登录已失效」的那几家 —— 只订阅,❌ 探。null:不画失效标记。
 */
export function useExpiredAgentIds(enabled = true): ReadonlySet<string> | null {
  const list = useReplica(agentConfigList, enabled ? [null] : null);
  // Its re-read failed: no marks, as when unreadable (❌ the expired set read before drawn as current).
  const key = list.state === 'value' && !list.error ? [...expiredProviderIds(list.value)].sort().join('\u0000') : null;
  return useMemo(() => (key === null ? null : new Set(key ? key.split('\u0000') : [])), [key]);
}
