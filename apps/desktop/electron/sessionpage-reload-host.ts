import { sessionContextChoiceSchema } from '@shared/core/sessions/session-config'
import type { IpcMainInvokeEvent } from 'electron'
import type { GuguPermissionMode } from '@gugu/session-core/acp'
import { codexStartupKind } from '@gugu/core/local/codex-startup-failure.mjs'
import { requiredIpcString } from './ipc-args'

type ReloadBridge = Pick<typeof import('./sessionpage/emdash-main-bridge'), 'reloadEmdashSession'>

/**
 * 会话重开 —— 换了一个这条会话「活着换不了」的东西之后(咕咕的另一个模型 #5160 / MCP 开关 #5157)，
 * 或用户从标题菜单手动发起，确认框确认后才走到这里。
 *
 * ⚠️ 这条通道**不带注入内容**:调用方先把新选择落进会话记录,主进程按记录重算整份。
 * 失败原话原样回给渲染层 —— ❌ 不折成一句「重开失败」:「同工作区还有另一条会话attach在同一个
 * 适配器上」与「恢复原 provider 会话失败」是两种事故,用户的下一步不同。
 */
export function createSessionReloadHandler(loadEmdashBridge: () => ReloadBridge | null) {
  return async (_event: IpcMainInvokeEvent, input: unknown) => {
    const row = (input ?? {}) as {
      sessionId?: unknown
      reason?: unknown
      model?: unknown
      modelSource?: unknown
      effort?: unknown
      mcpDisabledServers?: unknown
      contextChoice?: unknown
      permissionMode?: unknown
    }
    const reason = row.reason === 'mcp-toggle'
      ? 'mcp-toggle'
      : row.reason === 'manual'
        ? 'manual'
        : row.reason === 'permission-switch'
          ? 'permission-switch'
          : 'model-switch'
    const emdash = loadEmdashBridge()
    // 桥没装载 = 会话页模块根本没起来。❌ 不静默返回 ok:那会让确认框显示「重开完成」,
    // 而实际上一个字节都没发生。
    if (!emdash) return { ok: false, error: 'session page module is not loaded; cannot reload the session' }
    try {
      const reloaded = await emdash.reloadEmdashSession({
        sessionId: requiredIpcString(row.sessionId, 'sessionId'),
        reason,
        ...(typeof row.model === 'string' && row.model.trim()
          ? {
              model: row.model.trim(),
              // 计费路与模型同进同出。❌ 不给默认值:猜错的两个方向都是「界面说换了、实际没换」,
              //    而宿主这一侧没有目录,猜不出来。缺就让 reloadEmdashSession 响亮拒。
              modelSource: row.modelSource === 'platform' || row.modelSource === 'own'
                ? row.modelSource
                : undefined,
            }
          : {}),
        // 思考档位三态:`null` = 回默认,与缺席不同,❌ 不归一。
        ...(row.effort === null || typeof row.effort === 'string'
          ? { effort: typeof row.effort === 'string' ? row.effort.trim() || null : null }
          : {}),
        // ⚠️ `Array.isArray` 判在场,❌ 不按长度:`[]` = 用户决定过但一台没关,
        //    它仍要让这条会话独占适配器。按长度判会把那一刻悄悄退回池化。
        ...(Array.isArray(row.mcpDisabledServers)
          ? { mcpDisabledServers: row.mcpDisabledServers.filter((v): v is string => typeof v === 'string') }
          : {}),
        // 档位原样递,认不得的值由 reloadEmdashSession 响亮拒(❌ 在这里猜成某一档)。
        ...(row.permissionMode !== undefined ? { permissionMode: row.permissionMode as GuguPermissionMode } : {}),
        ...(row.contextChoice !== undefined ? { contextChoice: sessionContextChoiceSchema.parse(row.contextChoice) } : {}),
      })
      // 从没起来过的会话只记下了选择(#7092):告诉渲染层接着正常首启,❌ 让它去重挂一条不存在的会话。
      return reloaded.nativeSession === 'not-started' ? { ok: true, notStarted: true } : { ok: true }
    } catch (error) {
      const startupReason = codexStartupKind(error)
      return { ok: false, error: error instanceof Error ? error.message : String(error), ...(startupReason ? { startupReason } : {}) }
    }
  }
}
