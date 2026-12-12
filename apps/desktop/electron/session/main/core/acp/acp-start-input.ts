import type { getSessions } from '@main/core/sessions/getSessions'
import { resolveSessionPermissionMode } from '@gugu/session-core/acp'

/**
 * 一条 ACP 会话的启动入参 —— 唤醒与**重载**共用同一份。
 *
 * 抽出来不是为了少写几行:两条路只要有一处字段不一致,重载就会悄悄换掉某个会话级事实
 * (权限档、推理档),而用户以为自己只是换了个模型。
 */
export function acpStartInputFor(
  // ⚠️ 用**会话记录的真类型**,❌ 不手写一个结构类型:手写那版把 `permissionMode` 的联合压成了
  // `string`,于是启动入参的四档权限被悄悄放宽 —— typecheck 当场红,而它红得对。
  session: Awaited<ReturnType<typeof getSessions>>[number],
  workspaceId: string,
  cwd: string,
) {
  return {
    sessionId: session.id,
    projectId: session.projectId,
    providerId: session.providerId,
    workspaceId,
    cwd,
    providerSessionId: session.providerSessionId ?? null,
    // 首轮的来路与会话页那份启动入参(acp-chat-store)同一组:不经会话页起的(launchCreatedSession)也要带上,
    // 否则注入器认不出这一轮该落成一条咕咕消息 / Agent 卡(gugu-dev#181 建完不打开的派任务正是走这里)。
    ...(session.startupOrigin ? { startupOrigin: session.startupOrigin } : {}),
    ...(session.initialMessageId ? { initialMessageId: session.initialMessageId } : {}),
    ...(session.taskChatId ? { taskChatId: session.taskChatId } : {}),
    model: session.model ?? null,
    effort: session.effort ?? null,
    permissionMode: resolveSessionPermissionMode(session),
  }
}
