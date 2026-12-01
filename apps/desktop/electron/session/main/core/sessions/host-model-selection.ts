import { customModelRefFromOption, customModelRuntimeOption, runtimeModelId } from '@gugu/session-core/models/custom-model'
import { peekAcpRuntimeClient } from '@main/core/acp/controller'
import { readSessionOptions, SessionOptionsError } from '@main/core/session-timeline/live-options'
import { db } from '@main/db/client'
import { sessions } from '@main/db/schema'
import { runtimeOptionForPlatformModelId } from '@shared/platform-model-id'
import { eq } from 'drizzle-orm'
import { recordLiveModelSwitch } from './live-model-switch'
import { reloadEmdashSession, type ReloadNativeSession } from './session-reload'

/**
 * 热切下发给 harness 的那个值 —— 与 composer 的 `planModelSwitch.wireValue` 同一条规则、同一个函数:
 * 平台模型取活会话**自报清单**里的寻址形式(pi / opencode 是 `gugu-platform/<id>`,递裸 id 会被当未知模型拒,#6182 review),
 * 报不出就交规范 id,让 provider 的原始拒绝显形;自己的模型清单里那条就是下发值。
 * 会话不在跑时读不到清单 —— 那时 `setModelOption` 本身也不会成,调用方照旧走重开。
 */
async function liveWireValue(sessionId: string, modelId: string, source: 'platform' | 'own'): Promise<string> {
  if (source !== 'platform') return runtimeModelId(modelId) ?? ''
  const options = await readSessionOptions(sessionId).catch((error: unknown) => {
    if (error instanceof SessionOptionsError && error.code === 'session_not_live') return null
    throw error
  })
  const advertised = options?.model?.available.map((choice) => choice.id) ?? []
  return runtimeOptionForPlatformModelId(modelId, advertised) ?? modelId
}

/**
 * #5276 把 Agent 级模型选择应用到它**此刻的活会话**。
 *
 * 判据与会话页 composer 那条路（`planModelSwitch`）同一套，只是这里没有渲染层手里那份 advertised
 * 清单 —— 用运行时自己的回答代替：同一条计费路上先试 `setModelOption`，适配器认就是热切（它认 =
 * 这枚票认 = 下一轮就生效）；不认、或者要换计费路（换进程才换得了端点与票），走 `reloadEmdashSession`。
 * 默认档 = 清掉会话记录里的模型后重开。
 *
 * ⚠️ 热切之后**记录也要跟上**：spawn 读的是每会话那份记录，不是活会话的 config；不写的话这条会话
 * 下次冷启动又回到旧模型 —— 与用户在手机上看到的「已生效」不一致。
 */
export async function applyEmdashSessionModelSelection(input: {
  sessionId: string
  selection:
    | { source: 'default' }
    | { source: 'byok'; modelId: string }
    | { source: 'platform'; modelId: string; protocol: string }
  /** 这条会话此刻跑在哪条计费路上 —— 由宿主按活会话持有的平台记录判，❌ 这里不猜。 */
  runningOn: 'platform' | 'own'
}): Promise<{ applied: 'hot' | 'reload' | 'next-session'; warning?: string; nativeSession?: 'preserved' | 'replaced' | 'route-switched' }> {
  const { sessionId, selection } = input
  const reason = 'model-switch'
  if (selection.source === 'default') {
    return reloadOutcome(await reloadEmdashSession({ sessionId, reason, resetModel: true }))
  }
  const target: 'platform' | 'own' = selection.source === 'platform' ? 'platform' : 'own'
  const row = (await db.select({ config: sessions.config }).from(sessions).where(eq(sessions.id, sessionId)))[0]
  const runningCustom = customModelRefFromOption(row?.config?.model)
  const requestedCustom = customModelRefFromOption(selection.modelId)
  const sameConnection = runningCustom?.connectionId === requestedCustom?.connectionId
  if (target === input.runningOn && sameConnection) {
    const client = await peekAcpRuntimeClient()
    const hot = client
      ? await client.setModelOption({
          sessionId,
          dimension: 'model',
          value: requestedCustom && runningCustom
            ? customModelRuntimeOption(runningCustom, requestedCustom.modelId ?? '', (await readSessionOptions(sessionId)).model?.selected, (await readSessionOptions(sessionId)).model?.available.map((choice) => choice.id) ?? []) ?? runtimeModelId(selection.modelId) ?? ''
            : await liveWireValue(sessionId, selection.modelId, target),
        })
      : null
    // 只有活会话**确认生效**才算热切:`restart_required` / `pending_next_turn` 也是 success,
    // 把它们当成「已换」就是记录说换了、下一轮仍跑旧模型。
    if (hot?.success && hot.data.status === 'applied') {
      await recordLiveModelSwitch({ sessionId, modelId: selection.modelId, source: target })
      return { applied: 'hot' }
    }
  }
  return reloadOutcome(await reloadEmdashSession({
    sessionId,
    reason,
    model: selection.modelId,
    modelSource: target,
  }))
}

/** 从没起来过的会话只记下了选择(#7092),下一次起就用它 —— 对 Agent 级改模型来说就是「下一次会话」。 */
function reloadOutcome(reloaded: { warning?: string; nativeSession: ReloadNativeSession }): {
  applied: 'reload' | 'next-session'
  warning?: string
  nativeSession?: 'preserved' | 'replaced' | 'route-switched'
} {
  const warning = reloaded.warning ? { warning: reloaded.warning } : {}
  if (reloaded.nativeSession === 'not-started') return { applied: 'next-session', ...warning }
  // ACP: issued; its preserved/replaced arrives as the attempt's LifeView fact once the channel is up.
  if (reloaded.nativeSession === 'issued') return { applied: 'reload', ...warning }
  return { applied: 'reload', nativeSession: reloaded.nativeSession, ...warning }
}
