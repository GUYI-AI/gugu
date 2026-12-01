import type { EmdashSessionStartInfo } from '../session/main/core/acp/emdash-mcp-injector'
import type { SessionTuiStartInfo } from './session-tui-host-start'

/**
 * 会话页那条会话的咕咕格子号。
 *
 * 一条 conversation 一个格子（不是一个 agent 一个）：同一个会话页会话可能先后走 claude TUI、
 * codex app-server 与 GUI ACP 三条腿，它们说的是同一条会话，工具面也该是同一个。
 *
 * 前缀故意还叫 `taskpage:`(PR-2 没改):这个 key 是 `<name>-grants.json` 里每一行的主键。tmux 里跑着的 agent 手上的卡
 * 只有地址(slot)和 capability,宿主重启后靠 capability 找回盘上那一行(gugu-mcp-host.ts dormantFor),再从这个 key
 * 认出是哪条会话(stable-mcp-persistence.ts)。改前缀就得迁 grants 文件,不迁的话跑着的卡就认不回来。
 */
export function sessionpageSurfaceKey(sessionId: string): string {
  return `taskpage:${sessionId}`
}

// @@@session-graph PTY caller coordinates — the session coordinates a session-page TUI's gugu tools bind to.
// Same five ids the ACP path binds; the PTY start info now CARRIES workspaceId rather than the host
// filling in '' (which every workspace check downstream then read as "workspace not ready", refusing
// spawn/open_in_tab on a session that had a perfectly good workspace). A projection, not a defaults site:
// a missing id must fail where it is missing, not be papered over here.
export function ptySessionCallerContext(info: SessionTuiStartInfo): Omit<EmdashSessionStartInfo, 'lifecycle'> {
  return {
    sessionId: info.sessionId,
    projectId: info.projectId,
    workspaceId: info.workspaceId,
    providerId: info.providerId,
    cwd: info.cwd,
  }
}
