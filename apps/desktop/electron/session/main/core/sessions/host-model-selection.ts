import { customModelRefFromOption, customModelRuntimeOption, runtimeModelId, type CustomModelRef } from '@gugu/session-core/models/custom-model'
import { peekAcpRuntimeClient } from '@main/core/acp/controller'
import { readSessionOptions, SessionOptionsError } from '@main/core/session-timeline/live-options'
import { db } from '@main/db/client'
import { sessions } from '@main/db/schema'
import { runtimeOptionForPlatformModelId } from '@shared/platform-model-id'
import { eq } from 'drizzle-orm'
import { recordLiveModelSwitch } from './live-model-switch'
import { reloadEmdashSession, type ReloadNativeSession } from './session-reload'

// Use the provider's advertised platform id, as the composer does. Let the provider report unknown ids.
async function liveWireValue(sessionId: string, modelId: string, source: 'platform' | 'own'): Promise<string> {
  if (source !== 'platform') return runtimeModelId(modelId) ?? ''
  const options = await readSessionOptions(sessionId).catch((error: unknown) => {
    if (error instanceof SessionOptionsError && error.code === 'session_not_live') return null
    throw error
  })
  const advertised = options?.model?.available.map((choice) => choice.id) ?? []
  return runtimeOptionForPlatformModelId(modelId, advertised) ?? modelId
}

// @@@listed-models - An engine on a saved connection lists the models of the route it was started on. One it does not list
// may be served on another path, so it is not handed over live: the reload below starts the engine for it, as the composer does.
async function listedCustomValue(sessionId: string, running: CustomModelRef, modelId: string): Promise<string | undefined> {
  const { model } = await readSessionOptions(sessionId)
  return customModelRuntimeOption(running, modelId, model?.selected, model?.available.map((choice) => choice.id) ?? [])
}

type ModelSelectionOutcome = {
  applied: 'hot' | 'reload' | 'next-session'
  warning?: string
  nativeSession?: Exclude<ReloadNativeSession, 'not-started' | 'issued'>
}

// #5276 Follow the composer’s model switch rules using the live engine’s answer in place
// of the advertised menu. Reload across billing routes or connections; persist a hot switch for restart.
export async function applyEmdashSessionModelSelection(input: {
  sessionId: string
  selection:
    | { source: 'default' }
    | { source: 'byok'; modelId: string }
    | { source: 'platform'; modelId: string; protocol: string }
  /** 这条会话此刻跑在哪条计费路上 —— 由宿主按活会话持有的平台记录判，❌ 这里不猜。 */
  runningOn: 'platform' | 'own'
}): Promise<ModelSelectionOutcome> {
  const { sessionId, selection } = input
  const reason = 'model-switch'
  if (selection.source === 'default') {
    return reloadOutcome(await reloadEmdashSession({ sessionId, reason, resetModel: true }))
  }
  const target = selection.source === 'platform' ? 'platform' : 'own'
  const row = (await db.select({ config: sessions.config }).from(sessions).where(eq(sessions.id, sessionId))).at(0)
  const { modelId } = selection
  const runningCustom = customModelRefFromOption(row?.config?.model)
  const requestedCustom = customModelRefFromOption(modelId)
  if (target === input.runningOn && runningCustom?.connectionId === requestedCustom?.connectionId) {
    const client = await peekAcpRuntimeClient()
    const value = !client ? undefined
      : requestedCustom && runningCustom
        ? await listedCustomValue(sessionId, runningCustom, requestedCustom.modelId ?? '')
        : await liveWireValue(sessionId, modelId, target)
    const hot = client && value !== undefined
      ? await client.setModelOption({ sessionId, dimension: 'model', value })
      : null
    // Only applied is confirmed; a successful provider response can also request a restart or defer.
    // Recording a pending change as applied would say the model switched while the next turn may still use the old one.
    if (hot?.success && hot.data.status === 'applied') {
      await recordLiveModelSwitch({ sessionId, modelId, source: target })
      return { applied: 'hot' }
    }
  }
  return reloadOutcome(await reloadEmdashSession({
    sessionId,
    reason,
    model: modelId,
    modelSource: target,
  }))
}

// #7092 If this session has never started, save the selection for first startup. There is no running provider to change yet.
function reloadOutcome(reloaded: { warning?: string; nativeSession: ReloadNativeSession }): ModelSelectionOutcome {
  const warning = reloaded.warning ? { warning: reloaded.warning } : {}
  if (reloaded.nativeSession === 'not-started') return { applied: 'next-session', ...warning }
  // ACP: issued; its preserved/replaced arrives as the attempt's LifeView fact once the channel is up.
  if (reloaded.nativeSession === 'issued') return { applied: 'reload', ...warning }
  return { applied: 'reload', nativeSession: reloaded.nativeSession, ...warning }
}
