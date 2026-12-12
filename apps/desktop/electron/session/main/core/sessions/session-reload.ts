// The session reload (`reloadEmdashSession`): stop a live session and start it again with a changed
// session-level injection, keeping its history. Split out of embedded-boot.ts so that session modules can reach
// it without importing the composition root.
import { legacySubscriptionModelId } from '@gugu/core/shared/agentModelSelection'
import type { SessionContextChoice } from '@shared/core/sessions/session-config'
import { db } from '@main/db/client'
import { sessions } from '@main/db/schema'
import { eq } from 'drizzle-orm'
import { announceSessionModel, recordLiveModelSwitch } from '@main/core/sessions/live-model-switch'
import { armSwitchedModelMemory } from '@main/core/sessions/switched-model-memory'
import { readSessionOptions } from '@main/core/session-timeline/live-options'
import { platformModelIdFromRuntimeOption } from '@shared/platform-model-id'
import { resolveWorkspace } from '@main/core/projects/utils'
import { getSessions } from '@main/core/sessions/getSessions'
import { recordedSessionModelOption } from '@main/core/sessions/utils'
import { clearProviderSessionId, setProviderSessionId } from '@main/core/sessions/set-session-id'
import {
  type SessionPlatformModel,
  sessionPlatformModel,
  forgetSessionPlatformModel,
  recordSessionPlatformModel,
} from '@main/core/sessions/platform-model-selection'
import { effortAfterModelChoice, recordedModelOf } from '@main/core/sessions/effort-after-model-choice'
import { recordUnstartedSessionChoice } from '@main/core/sessions/record-unstarted-session-choice'
import { sessionService } from '@main/core/sessions/session-service'
import {
  isGuguPermissionMode,
  resolveSessionPermissionMode,
  type GuguPermissionMode,
} from '@gugu/session-core/acp'
import { resolveSessionpageCredentialLifecycle } from '@gugu/session-plugins/agents'
import { getAcpRuntimeClient } from '@main/core/acp/controller'
import { endRunningReply } from '@main/core/acp/session-summary-reader'
import { events } from '@main/lib/events'
import { sessionLife } from '@main/core/sessions/session-life'
import { sessionChangedChannel } from '@shared/core/sessions/sessionEvents'
import { lastModelSource } from '@main/core/usage/model-source-recorder'
import { codexChannelSwitchNeedsNewThread } from '@main/core/agents/codex-channel-switch'

/**
 * 重载后 harness 自己那条原生会话的去向,读的是重载**实际**拿回来的 session id,❌ 按意图推断。
 * `preserved` = 同一条原生会话接回来了(harness 自己的历史在);`replaced` = 按插件的
 * `sourceChangeSession=replace` 起了一条新的原生会话(咕咕这边的对话记录仍在,harness 自己的上下文从零开始)。
 * `route-switched` = 按 `sourceChangeSession=fork` 换了计费路:新的原生会话带着这段对话过去,带过去多少由会话里那一行说
 * (压缩摘要可能带不过去),所以这里只说「换了计费路」,❌ 说成「接着原来的」(ACP 腿由 LifeView 报)。
 * `not-started` = 这条会话从没起来过(#7092):只把新选择落进了记录,没停也没起 —— 调用方按正常首启起它。
 */
export type ReloadNativeSession = 'issued' | 'preserved' | 'replaced' | 'route-switched' | 'not-started'

/**
 * 重载一条活着的 ACP 会话 —— **换掉会话级注入,但保住这条会话的历史**。
 *
 * ## 为什么需要它(不是「重启一下」的同义词)
 *
 * 三家 harness 在 spawn 之后都**学不到新的端点/凭据/模型清单**(本机实测:claude 一个进程一个
 * `ANTHROPIC_BASE_URL`;codex 的 `thread/resume` 带 `modelProvider` 会被接受但不生效;opencode
 * 只认 spawn 时那份配置文档里已声明的 provider)。所以凡是改了**会话级注入**的操作 —— 换咕咕网关的
 * 模型、切一个 MCP 开关(#5157)—— 都只能重开进程,再用同一个 provider 会话 id 续上。
 *
 * ## 它做的就是两件事,顺序不能反
 *
 * 1. `stopSession`:先停。凭据与配置文档是在 spawn 那一刻写进进程的,活着的进程换不了值。
 * 2. `startSession(sessionId=…)`:注入**在这一步的 spawn 钩子里自动重算**(`platformModelForSession`
 *    与整份 capability bundle 都挂在那条路上)⇒ 调用方**不传 diff**,只要先把新的选择落进会话记录,
 *    这里重跑一遍整份即可。这也是两条车道商定的语义:重算整份、幂等,❌ 不开「只改一格」的后门。
 *
 * ## ❌ 失败必须响亮
 *
 * runtime 的 `session/load` 失败不会回落到 `session/new`。恢复失败保留原 conversation、provider
 * session 引用和持久化 transcript，并以 `restart_failed` 停住；这条入口只返回成功的原会话恢复。
 *
 * 没有 provider 会话 id 的会话(从没起来过)没有历史可续、也没有进程可停:带着新模型 / 档位来的,只把选择落进记录
 * 并答 `not-started`,由调用方走正常首启(#7092:会员模型首启被拒,换个模型再起);其余(MCP 开关、手动重开)直接拒。
 */
export async function reloadEmdashSession(input: Parameters<typeof reloadEmdashSessionNow>[0]): ReturnType<typeof reloadEmdashSessionNow> {
  const reloaded = await reloadEmdashSessionNow(input)
  // #3293 A model switched to by a reload: its first successful reply makes it the new-session memory's last-used one.
  if (typeof input.model === 'string' && input.model.trim()) armSwitchedModelMemory(input.sessionId)
  return reloaded
}

async function reloadEmdashSessionNow(input: {
  sessionId: string
  /** 为什么重载(换模型 / 改 MCP 开关 …)。进日志,也是 UI 上那句「正在重连」的由来。 */
  reason: string
  /**
   * 这次要换成的模型 —— **由宿主自己落进会话记录**,而不是让调用方先写一遍再来叫重开。
   *
   * ⚠️ 这一条是被真机打回来的(owner 2026-09-07 实测「Failed to change model」):
   * 渲染层原本先调 `store.setModel()` 再请求重开,而那是**活 ACP 会话**的 `set_config_option` ——
   * 换不成正是重开的**前提**(新模型不在适配器已 advertise 的清单里),所以它必然失败、
   * 当场弹「Failed to change model」,而且新模型根本没被持久化 ⇒ 重开之后跑的还是旧模型。
   * 一次点击里两个失败:一个响亮但误导,一个静默且致命。
   *
   * ⇒ 顺序由宿主保证:**先写记录、再停、再起**。写不进去就当场抛,❌ 不带着旧模型重开 ——
   * 那会让用户看到「重开成功」而模型没变,比报错更坏。
   */
  model?: string | null
  /**
   * 新模型走**哪条计费路** —— `platform` = 咕咕代付,`own` = 用户自己的凭据。**给了 `model` 就必须给它**。
   *
   * ⚠️ 这不是冗余信息:spawn 侧读的是每会话那份 `sessionpage-platform-model` 记录
   * (`sessionPlatformModel`),**不是** `config.model`。只改 `config.model` 就重开,
   * 会带着**旧的**那条计费路重来:
   * · 换到自己的模型 ⇒ 进程仍连咕咕的端点、带咕咕的票,下一轮 403;
   * · 换到咕咕的模型 ⇒ 一个平台变量都不注入,拿用户自己的 key 去调一个他没有的模型。
   * 只有 platform→platform 那一种碰巧还成立,而那正是「看起来能用」最危险的形状。
   *
   * ⇒ 它就是 composer 建会话时做的同一个决定,只是这次发生在会话中途。
   * ❌ 宿主不猜:这一侧没有目录,猜出来的与用户点的会漂。缺了就抛。
   */
  modelSource?: 'platform' | 'own'
  /**
   * 这条会话**关掉**了哪几台 MCP server(#5157)。宿主写进会话记录,再重开 —— 与 `model` 同一条纪律:
   * 顺序只有宿主保证得了,渲染层先写一遍的话,两次往返之间被打断就会留下「记录改了但没重开」
   * 或反过来,两种都是「用户看到的与实际跑的不一致」且不报错。
   *
   * ⚠️ 记的是**关掉的**那几台,❌ 不是启用集合(0df72f96 定):记启用集合的话,用户之后在自己配置里
   * 新加一台 server 就**默认变成关的** —— 一个他从没做过的决定。记「关掉的」天然满足
   * 「没碰过的都开着」。
   *
   * ⚠️ **空数组不等于缺席,❌ 不许归一**:`[]` = 用户显式决定过、一台都没关;
   * `undefined` = 从没碰过。宿主仍按在场性保存用户的决定，adapter 进程归属则始终按 conversation id 固定。
   */
  mcpDisabledServers?: readonly string[]
  /**
   * #5276 把这条会话的模型选择**清掉**（回到 harness 自家默认 + 用户自己的凭据）后重开。
   * 与 `model` 互斥：给了 `model` 就是「换成它」，`resetModel` 是「不再指定」。
   * 两半一起清：`config.model` 删键、`sessionpage-platform-model` 记录删掉（❌ 不写 null 冒充「用户选过自己的模型」）。
   */
  resetModel?: boolean
  /**
   * 思考档位,三态:字符串 = 换成这一档;`null` = 删键、回 harness 默认;缺席 = 不碰。
   * ACP accepts an effort when changing the model on reload. Effort-only changes still use the live setting.
   * Terminal sessions apply either change through their launch configuration.
   */
  effort?: string | null
  /**
   * 换成这一档权限(咕咕四档)再重开 —— 只给权限一维声明 `reload-session` 的家(dsh:档位在 spawn 那刻由会话包
   * 写进进程,活进程经 ACP 改不了)。与 `model` 同一条纪律:宿主先写进会话记录、再停、再起,起不来就写回原样。
   */
  permissionMode?: GuguPermissionMode
  contextChoice?: SessionContextChoice
}): Promise<{ warning?: string; nativeSession: ReloadNativeSession }> {
  const { sessionId, reason } = input
  if (input.resetModel && typeof input.model === 'string' && input.model.trim()) {
    throw new Error(`session ${sessionId} reload asked to both reset and set a model (${reason})`)
  }
  const session = (await getSessions()).find((candidate) => candidate.id === sessionId)
  if (!session) throw new Error(`session ${sessionId} was not found`)
  if (session.providerId === 'codex') {
    const model = input.modelSource === 'own' && input.model && legacySubscriptionModelId(input.model.trim())
    if (model) input = { ...input, model }
    const context = input.contextChoice
    const contextModel = context && legacySubscriptionModelId(context.model)
    if (context && contextModel) input = { ...input, contextChoice: { ...context, model: contextModel } }
  }
  const providerSessionId = session.providerSessionId?.trim()
  // 只收模型 / 档位:MCP 开关仍按原样拒 —— 那一维有正在起的会话要跟上,只落记录会变成「记了没生效」。
  const carriesModelChoice = (typeof input.model === 'string' && !!input.model.trim())
    || !!input.resetModel
    || input.effort !== undefined
    || input.contextChoice !== undefined
  if (!providerSessionId && carriesModelChoice && !Array.isArray(input.mcpDisabledServers)) {
    await recordUnstartedSessionChoice({
      sessionId,
      reason,
      model: input.model,
      modelSource: input.modelSource,
      resetModel: input.resetModel,
      effort: input.effort,
      contextChoice: input.contextChoice,
    })
    return { nativeSession: 'not-started' }
  }
  if (!providerSessionId) {
    throw new Error(
      `session ${sessionId} has no provider session to resume; `
      + 'start it normally instead of reloading',
    )
  }
  if (!session.workspaceId) throw new Error(`session ${sessionId} workspace is not ready`)
  const mounted = await sessionService.ensureSessionMounted(sessionId)
  const workspace = await resolveWorkspace(session.projectId, mounted.workspaceId)
  if (!workspace) throw new Error(`session ${sessionId} workspace is not mounted`)
  const reloadSurface = session.runtime === 'acp' ? 'acp' : 'tui'
  // The leg's declaration as the registry resolves it: a terminal leg carried by a native surface (Codex's TUI rides
  // its app-server) answers with that surface's declaration.
  const sourceChangeSession = resolveSessionpageCredentialLifecycle(session.providerId, reloadSurface)
    ?.sourceChangeSession ?? 'preserve'

  const nextModel = typeof input.model === 'string' && input.model.trim() ? input.model.trim() : null
  if (nextModel && input.modelSource !== 'platform' && input.modelSource !== 'own') {
    throw new Error(`session ${sessionId} asked to switch to ${nextModel} without a billing path (modelSource)`)
  }
  const targetSource = nextModel ? input.modelSource : input.resetModel ? 'own' : undefined
  const platformBefore = targetSource ? await sessionPlatformModel(sessionId) : undefined
  const before = targetSource ? lastModelSource(sessionId) : undefined
  const sourceChanged = !!targetSource && !!before && (before === 'gugu') !== (targetSource === 'platform')
  const needsNewThread = sourceChangeSession === 'fork' && !!targetSource && (session.providerId === 'codex'
    ? await codexChannelSwitchNeedsNewThread({
        previousPlatform: before ? before === 'gugu' : Boolean(platformBefore),
        previousCustom: session.customModel,
        target: targetSource,
        targetModel: nextModel,
        customEndpoint: async (ref) => {
          const { selectedCustomModelEndpoint } = await import('@main/core/agents/custom-models')
          return selectedCustomModelEndpoint(session.providerId, ref)
        },
      })
    : sourceChanged)

  // Both session-page legs use this host-owned stop/start boundary. PTY has no ACP store to
  // reattach, so the renderer reconnects its existing terminal resource after this returns.
  // Keep the runtime recorded on the conversation; changing it here would silently turn a
  // credential repair into a view switch.
  if (session.runtime !== 'acp') {
    if (Array.isArray(input.mcpDisabledServers)) {
      throw new Error(`session ${sessionId} PTY reload does not accept MCP changes`)
    }
    if (input.permissionMode !== undefined) {
      throw new Error(`session ${sessionId} PTY reload does not take a permission change`)
    }
    const effortChanged = input.effort !== undefined
    let configBeforePatch: typeof sessions.$inferSelect.config | null = null
    const replaceProviderSession = sourceChanged && sourceChangeSession === 'replace'
    const forkProviderSession = needsNewThread
    let platformWritten = false
    if (input.resetModel) {
      // 与 ACP 腿同一个决定:两半一起清。
      configBeforePatch = await dropRecordedModel(sessionId, reason)
      await forgetSessionPlatformModel(sessionId)
      platformWritten = true
    } else if (nextModel || effortChanged || input.contextChoice) {
      const rows = await db.select({ config: sessions.config })
        .from(sessions).where(eq(sessions.id, sessionId))
      const current = rows[0]?.config
      if (!current || typeof current !== 'object') {
        throw new Error(`session ${sessionId} has no config to update (${reason})`)
      }
      configBeforePatch = current
      const nextConfig = { ...current }
      if (input.contextChoice) nextConfig.contextChoice = input.contextChoice
      const keptEffort = effortAfterModelChoice({
        current: current.effort,
        effort: input.effort,
        before: await recordedModelOf(sessionId, current),
        after: nextModel ? { source: input.modelSource === 'platform' ? 'platform' : 'own', modelId: nextModel } : null,
      })
      if (keptEffort) nextConfig.effort = keptEffort
      else delete nextConfig.effort
      if (!nextModel) {
        // 只换档位:模型与计费路都不动。
      } else if (input.modelSource === 'platform') {
        // Platform models are selected by the spawn-time capability bundle. Keeping the
        // provider-native id in config.model makes ACP call set_config_option on a live
        // session with `gugu-platform/<id>` and OpenCode rejects that as an unknown model.
        delete nextConfig.model
      } else {
        nextConfig.model = nextModel
      }
      await db.update(sessions)
        .set({ config: nextConfig })
        .where(eq(sessions.id, sessionId))
      if (nextModel) {
        await recordSessionPlatformModel(
          sessionId,
          input.modelSource === 'platform' ? { modelId: nextModel } : null,
        )
        platformWritten = true
      }
    }
    if (forkProviderSession) {
      // 与 ACP 腿同一格待办:原生会话 id 不动,这次起在新路上把它分叉出来(同一个 agent)。起不来时下面的回滚
      // 把记录整份写回重开前那一份(没有这一格),与模型选择、计费路一起回到旧路 —— 旧路上续接原线程仍然成立。
      const rows = await db.select({ config: sessions.config })
        .from(sessions).where(eq(sessions.id, sessionId))
      const current = rows[0]?.config
      if (!current || typeof current !== 'object') {
        throw new Error(`session ${sessionId} has no config to record its fork in (${reason})`)
      }
      await db.update(sessions)
        .set({ config: { ...current, forkOnStartProviderSessionId: providerSessionId } })
        .where(eq(sessions.id, sessionId))
    }
    let replacedProviderSession = false
    try {
      // Life rests the run and starts it again on the new settings; a replaced provider session is forgotten first.
      await sessionLife().interrupt(sessionId, { k: 'interrupt', reason: 'reconfigure' })
      if (replaceProviderSession && providerSessionId) {
        await clearProviderSessionId(sessionId, providerSessionId)
        replacedProviderSession = true
      }
      await sessionLife().startAndAwait(sessionId, 'reconfigure')
      const resumed = (await getSessions()).find((candidate) => candidate.id === sessionId)
      // 分叉换掉 id 是本意(新 id 带着全部上下文);换掉 / 分叉之外,id 变了就是续错了。
      if (!resumed || (!replaceProviderSession && !forkProviderSession && resumed.providerSessionId !== providerSessionId)) {
        if (resumed?.providerSessionId && resumed.providerSessionId !== providerSessionId) {
          await setProviderSessionId(sessionId, providerSessionId)
        }
        throw new Error(
          `provider resume returned a different session (${resumed?.providerSessionId ?? 'none'}; expected ${providerSessionId})`,
        )
      }
      const currentRows = await db.select({ config: sessions.config })
        .from(sessions).where(eq(sessions.id, sessionId))
      const currentConfig = currentRows[0]?.config
      if (currentConfig && typeof currentConfig === 'object') {
        const { pendingRestart: _pendingRestart, providerSessionState: _providerSessionState, ...cleanConfig } = currentConfig
        await db.update(sessions).set({ config: cleanConfig }).where(eq(sessions.id, sessionId))
      }
      return { nativeSession: forkProviderSession ? 'route-switched' : resumed.providerSessionId === providerSessionId ? 'preserved' : 'replaced' }
    } catch (error) {
      if (replacedProviderSession && providerSessionId) await setProviderSessionId(sessionId, providerSessionId)
      if (configBeforePatch) {
        const message = error instanceof Error ? error.message : String(error)
        await db.update(sessions).set({
          config: {
            ...configBeforePatch,
            providerSessionState: 'restart_failed',
            pendingRestart: {
              status: 'restart_failed',
              dimension: nextModel ? 'model' : 'effort',
              ...(nextModel ? { targetModel: nextModel } : {}),
              ...(input.modelSource ? { targetModelSource: input.modelSource } : {}),
              error: message,
            },
          },
        }).where(eq(sessions.id, sessionId))
      }
      if (platformWritten) {
        if (platformBefore === undefined) await forgetSessionPlatformModel(sessionId)
        else await recordSessionPlatformModel(sessionId, platformBefore)
      }
      throw new Error(
        `session ${sessionId} failed to reload (${reason}); `
        + '历史未丢失，当前仍未应用新设置: '
        + `${error instanceof Error ? error.message : String(error)}`,
      )
    }
  }

  if (input.effort !== undefined && !nextModel) {
    throw new Error(`session ${sessionId} ACP effort must accompany a model change on reload`)
  }
  // ① 先把新选择落进会话记录 —— 重开时宿主按记录重算整份注入,记录没变就等于白重开。
  //    ❌ 不由渲染层代劳:那条路要么走活 ACP(必然失败,见 `model` 字段的注释),要么多一次
  //    可能与重开之间被打断的往返。
  const configPatch: Record<string, unknown> = {}
  if (input.contextChoice) configPatch.contextChoice = input.contextChoice
  if (nextModel && input.modelSource === 'own') configPatch.model = nextModel
  if (Array.isArray(input.mcpDisabledServers)) {
    // 参数**在场**就是「这条会话被显式决定过」——`[]` 也算,所以判的是 `Array.isArray` 而不是长度。
    configPatch.mcpDisabledServers = [...input.mcpDisabledServers]
    configPatch.mcpToggleDecided = true
  }
  if (input.permissionMode !== undefined) {
    if (!isGuguPermissionMode(input.permissionMode)) {
      throw new Error(`session ${sessionId} reload asked for an unknown permission mode ${JSON.stringify(input.permissionMode)}`)
    }
    configPatch.permissionMode = input.permissionMode
  }
  /**
   * 写之前那一份 —— 起不来时原样写回去,见下面 `restoreConfig`。
   * ⚠️ 类型取自列本身:摊平成 `Record<string, unknown>` 写不回去(TS2322),
   *    而那正说明摊平之后我们已经不知道自己在写什么了。
   */
  let configBeforePatch: typeof sessions.$inferSelect.config | null = null
  let configAfterPatch: typeof sessions.$inferSelect.config | null = null
  const providerSessionIdBeforeReload = session.providerSessionId
  if (Object.keys(configPatch).length > 0 || (nextModel && input.modelSource === 'platform')) {
    // ⚠️ 模型**不是 conversations 的列**,它住在 `config` 那份 JSON 里(见 build-session-row:121)。
    //    ⇒ 读-改-写,而且只动 `model` 一个键:整份覆盖会把 permissionMode /
    //    firstUtterance 这些同住一份 JSON 的事实一起抹掉,而症状要等下一次重开才显形。
    const rows = await db.select({ config: sessions.config })
      .from(sessions).where(eq(sessions.id, sessionId))
    const current = rows[0]?.config
    if (!current || typeof current !== 'object') {
      throw new Error(`session ${sessionId} has no config to update (${reason})`)
    }
    configBeforePatch = current
    const nextConfig = { ...current, ...configPatch }
    const keptEffort = effortAfterModelChoice({
      current: current.effort,
      effort: input.effort,
      before: await recordedModelOf(sessionId, current),
      after: nextModel ? { source: input.modelSource === 'platform' ? 'platform' : 'own', modelId: nextModel } : null,
    })
    if (keptEffort) nextConfig.effort = keptEffort
    else delete nextConfig.effort
    if (nextModel && input.modelSource === 'platform') {
      // `config.model` is the harness-native half of the record; the platform model lives only in
      // the per-conversation platform KV below. The host hands that KV to the runtime as
      // `platformModel`, and the runtime asserts it on the resumed session in the provider's own
      // addressing (#6196) — a platform id left here would be sent un-addressed as a native id.
      delete nextConfig.model
    }
    configAfterPatch = nextConfig
    await db.update(sessions)
      .set({ config: nextConfig })
      .where(eq(sessions.id, sessionId))
    // 权限档是渲染层从会话记录读的(这一维没有活会话报档),记录改了就得播出去,与 `recordLiveSessionSetting` 同一条广播。
    if (input.permissionMode !== undefined || input.contextChoice) {
      events.emit(sessionChangedChannel, { sessionId, projectId: session.projectId, changes: {
        ...(input.permissionMode !== undefined ? { permissionMode: input.permissionMode } : {}),
        ...(input.contextChoice ? { contextChoice: input.contextChoice } : {}),
      } })
    }
  } else if (input.resetModel) {
    configBeforePatch = await dropRecordedModel(sessionId, reason)
  }

  /**
   * 计费路那份记录 —— 与 `config.model` **同一次决定的两半**,所以一起写、一起回滚。
   *
   * ⚠️ 它住在另一个 KV(`sessionpage-platform-model`),而 spawn 读的是它。两半不同步的后果不是
   * 「配置不整齐」,是**跑错端点**:见 `modelSource` 字段的注释。
   */
  let platformWritten = false
  if (nextModel) {
    await recordSessionPlatformModel(
      sessionId,
      input.modelSource === 'platform' ? { modelId: nextModel } : null,
    )
    platformWritten = true
  } else if (input.resetModel) {
    await forgetSessionPlatformModel(sessionId)
    platformWritten = true
  }

  /**
   * 把记录写回重开之前那一份。
   *
   * ⚠️ 只在**起不来**时用。`写记录 → 停 → 起` 的代价是:起失败时记录里留着一个起不来的选择,
   * 于是这条会话之后每次启动都会撞同一堵墙 —— 用户看到的是一条**再也打不开的会话**,
   * 而他只是点了一下换模型。报错响亮 ≠ 可恢复:两件事都要有(mac1 2026-09-07 实撞,
   * 服务端半边还是旧版 ⇒ 适配器没拿到那个模型 ⇒ `set_config_failed`,会话卡死在 gpt-6-astra)。
   *
   * ❌ 不在「起来了但不是自己那条会话」「起来了但复用了同一个进程」那两支回滚:
   * 那两支里进程**已经带着新选择跑起来了**,把记录改回旧的只会让记录与实际再次不一致。
   */
  const restoreConfig = async (failure?: string): Promise<string> => {
    if (!configBeforePatch) return ''
    try {
      const restoredConfig = failure
        ? {
            ...configBeforePatch,
            providerSessionState: 'restart_failed' as const,
            pendingRestart: {
              status: 'restart_failed' as const,
              dimension: reason === 'mcp-toggle'
                ? 'mcp' as const
                : input.permissionMode !== undefined ? 'permission' as const : 'model' as const,
              ...(nextModel ? { targetModel: nextModel } : {}),
              ...(input.modelSource ? { targetModelSource: input.modelSource } : {}),
              error: failure,
            },
          }
        : configBeforePatch
      await db.update(sessions)
        .set({ config: restoredConfig })
        .where(eq(sessions.id, sessionId))
      if (input.permissionMode !== undefined) {
        // 回滚也播:否则界面停在没生效的那一档。播的是 spawn 按回滚后的记录会用的那一档(缺键 = 默认档)。
        const before = resolveSessionPermissionMode(configBeforePatch as { permissionMode?: GuguPermissionMode })
        events.emit(sessionChangedChannel, { sessionId, projectId: session.projectId, changes: { permissionMode: before } })
      }
      if (input.contextChoice) {
        events.emit(sessionChangedChannel, { sessionId, projectId: session.projectId, changes: { contextChoice: configBeforePatch.contextChoice ?? null } })
      }
      // provider 会话 id 的回滚也经 `setSessionId` —— 它会广播(#5869)。
      // ⚠️ 这一步**不能省**:换计费路那一支上面已经 `clearSessionId` 过一次,渲染端此刻以为
      // 这条会话没有可续的 provider 会话;回滚只改库不说话的话,它就一直停在那句作废的话上。
      // 回滚失败由外层 catch 统一报(它本来就会把「回滚也失败了」单独说一句)。
      if ((sourceChanged || needsNewThread) && providerSessionIdBeforeReload) {
        const restored = await setProviderSessionId(sessionId, providerSessionIdBeforeReload)
        if (!restored.success) throw new Error(`session id rollback failed: ${restored.error.type}`)
      }
      // 两半一起回滚。`undefined` = 这条会话本来就没有记录(存量会话),那就把记录删掉还原成
      // 「没有记录」,❌ 不要写一个 null 冒充「用户选过自己的模型」——那是另一个决定。
      if (platformWritten) {
        if (platformBefore === undefined) await forgetSessionPlatformModel(sessionId)
        else await recordSessionPlatformModel(sessionId, platformBefore)
      }
      return failure
        ? ' 重启未完成，历史未丢失，当前仍未应用新设置；可以重试或新建会话。'
        : ' 会话记录已回滚到重开前那一份 —— 下次启动会按重开前那个模型起。'
    } catch (error) {
      // 回滚也失败 = 两件事故,分开报,❌ 不要只报后一件盖掉前一件。
      return ' ⚠️ 而且回滚会话记录也失败了,这条会话会停在一个起不来的选择上:'
        + `${error instanceof Error ? error.message : String(error)}`
    }
  }

  try {
    await endRunningReply(sessionId, async () => (await getAcpRuntimeClient()).cancelTurn({ sessionId }))
  } catch (error) {
    const message = `could not stop its running reply for reload (${reason}): ${error instanceof Error ? error.message : String(error)}`
    throw new Error(`session ${sessionId} ${message}` + await restoreConfig(message))
  }
  // session-life reconfigures (contract v3.1 #13): stop without a barrier, patch the record, start again. The
  // attempt's channel reports preserved/replaced in the LifeView; this call returns once the reload is issued.
  const life = sessionLife()
  await life.interrupt(sessionId, { k: 'interrupt', reason: 'reconfigure' })
  if (life.read(sessionId).kind === 'failed') {
    const message = `could not be stopped for reload (${reason})`
    throw new Error(`session ${sessionId} ${message}` + await restoreConfig(message))
  }
  if (sourceChanged || needsNewThread) {
    // Clear transient provider state before the source-change reload. The descriptor decides
    // whether the provider session id is retained or replaced by the new billing route.
    const currentConfig = configAfterPatch ?? configBeforePatch
    if (currentConfig) {
      const { providerSessionState: _cleared, ...configWithoutProviderState } = currentConfig
      if (input.resetModel || (nextModel && input.modelSource === 'platform')) delete configWithoutProviderState.model
      // `fork`:原生会话 id 不动,只记下「下一次起要把它分叉到新路上」。起不来也留着 —— 重试仍得分叉。
      // 起不来时的 `restoreConfig` 写回的是重开前那一份(没有这一格),与把模型选择写回原样同一个回滚。
      if (needsNewThread && providerSessionIdBeforeReload) {
        if (configWithoutProviderState.type !== 'acp') {
          const message = `has no ACP record to fork its provider session from (${reason})`
          throw new Error(`session ${sessionId} ${message}` + await restoreConfig(message))
        }
        configWithoutProviderState.forkOnStartProviderSessionId = providerSessionIdBeforeReload
      }
      await db.update(sessions)
        .set({ config: configWithoutProviderState })
        .where(eq(sessions.id, sessionId))
      // ⚠️ provider 会话 id **单独经 `clearSessionId` 写**,不跟着上面那次 config 一起落
      // (#5869):这一格渲染进程手里也留着一份,而全仓只有 `set-session-id.ts` 那两个写口会把
      // 改动广播出去。跟着 config 一起裸写的话,记录里已经没有可续的会话,渲染端却还以为有 ——
      // 两边都不报错,只是下一次它会拿一个作废的 id 去续。
      // `preserve` 与 `fork` 都留着原值,所以只有「换掉」这一支要动。
      if (sourceChangeSession === 'replace' && providerSessionIdBeforeReload) {
        await clearProviderSessionId(sessionId, providerSessionIdBeforeReload)
      }
    }
  }
  // ⚠️ **重读**会话记录:上面那次写之后,函数开头读到的那份就是旧的了。
  //    拿旧的去 start = 带着旧模型重开,而界面会显示「重开成功」—— 白重开比报错更坏。
  const fresh = (await getSessions()).find((candidate) => candidate.id === sessionId)
  if (!fresh) {
    const message = `session vanished during reload (${reason})`
    throw new Error(
      `session ${sessionId} ${message}`
      + await restoreConfig(message),
    )
  }
  const recordedModel = recordedSessionModelOption(fresh)
  if (input.resetModel && recordedModel) {
    // #5276 清模型:写了删键却读回来还有 = 记录层没生效。响亮停,❌ 带着旧模型重开。
    const message = `did not drop its model (${reason}): record still says ${recordedModel}`
    throw new Error(
      `session ${sessionId} ${message}`
      + await restoreConfig(message),
    )
  }
  const modelRecordMatches = input.modelSource === 'platform'
    ? !recordedModel
    : recordedModel === nextModel
  if (nextModel && !modelRecordMatches) {
    // 写进去了却读不回来 = 记录层没生效。响亮停,❌ 不带着旧模型重开。
    // getSessions splits a custom option into model + customModel; compare the complete choice,
    // not its native model ID, or every successful custom switch is rolled back before start.
    const message = `did not take the new model (${reason}): asked ${nextModel} via ${input.modelSource}, record still says ${String(recordedModel)}`
    throw new Error(
      `session ${sessionId} ${message}`
      + await restoreConfig(message),
    )
  }
  if (nextModel || input.resetModel) announceSessionModel(sessionId, session.projectId, recordedModel)
  life.start(sessionId, 'reconfigure')
  const currentConfigRows = await db.select({ config: sessions.config })
    .from(sessions).where(eq(sessions.id, sessionId))
  const currentConfig = currentConfigRows[0]?.config
  if (currentConfig && typeof currentConfig === 'object') {
    const { pendingRestart: _pendingRestart, providerSessionState: _providerSessionState, ...cleanConfig } = currentConfig
    await db.update(sessions).set({ config: cleanConfig }).where(eq(sessions.id, sessionId))
  }
  if (input.resetModel) await recordReportedDefaultModel(sessionId, platformBefore ?? null)
  return { nativeSession: 'issued' }
}

/**
 * 清掉会话记录里的 `config.model`,返回写之前那一份(起不来时回滚用)。
 * 删键，❌ 不写 `model: undefined`/`null`：spawn 侧按「有没有这个键」读，留一个空值会被当成「选过」。
 */
async function dropRecordedModel(
  sessionId: string,
  reason: string,
): Promise<typeof sessions.$inferSelect.config> {
  const rows = await db.select({ config: sessions.config })
    .from(sessions).where(eq(sessions.id, sessionId))
  const current = rows[0]?.config
  if (!current || typeof current !== 'object') {
    throw new Error(`session ${sessionId} has no config to reset (${reason})`)
  }
  const { model: _dropped, ...rest } = current as Record<string, unknown> & { model?: unknown }
  void _dropped
  await db.update(sessions)
    .set({ config: rest as typeof current })
    .where(eq(sessions.id, sessionId))
  return current
}

/**
 * 清回「你自己的模型(默认)」并重开之后,把会话**自报**的模型写进会话记录(#6210)。
 *
 * 默认 = harness 自己取的那个,咕咕不替它挑;它报出来了就是这条会话此刻的事实,记录跟上
 * (与热切同一个写者),下次启动按它断言。不报当前模型的 harness(copilot 走自定义 provider)
 * 没有可写的,记录保持「默认」—— 它的原生会话按 descriptor 已换新,没有平台模型的记忆。
 *
 * 报出来的仍是刚离开的那个平台模型 = 原生会话把平台模型带到了用户自己的凭据上 —— 响亮失败,
 * ❌ 不把它当成「自己的模型」写进记录。
 */
async function recordReportedDefaultModel(
  sessionId: string,
  platformBefore: SessionPlatformModel | null,
): Promise<void> {
  const reported = (await readSessionOptions(sessionId)).model?.selected ?? null
  if (!reported) return
  const left = platformBefore?.modelId
  // 只认平台寻址形式(`gugu-platform/<id>`):裸 id 相等说明不了什么 —— 用户自己的默认完全可能与平台同名
  // (两条不同的凭据路径,见 `runtimeOptionForPlatformModelId` 抬头)。
  if (left && reported !== left && platformModelIdFromRuntimeOption(reported, [left]) === left) {
    throw new Error(
      `session ${sessionId} was reset to its own default model, but the reopened `
      + `session still runs the platform model ${reported} on the user's own credentials`,
    )
  }
  await recordLiveModelSwitch({ sessionId, modelId: reported, source: 'own' })
}
