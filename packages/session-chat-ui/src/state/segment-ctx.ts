import type { ChatContext } from '@session-chat/chat-context';
import type { ChatCaches } from '@session-chat/core/caches';
import { isDoubleColumnLayout } from '@session-chat/core/layout/preset';
import type { SegmentCtx } from '@session-chat/core/units';
import type { ChatState } from './chat-state';
import { backgroundTasksView, turnDiscardedId } from './flatten';
import { latestVisibleTurnId } from './pending-prompt';

/**
 * The one SegmentCtx the transcript is flattened with. The engine renders with it and find searches with it,
 * so what find reaches and what the transcript paints cannot drift apart.
 */
export function segmentCtxFor(context: ChatContext, state: ChatState, caches: ChatCaches, active: boolean,
  latestTurnId = latestVisibleTurnId(state.transcript.state.activeTurnSnapshot, state.transcript.state.committedTurns,
    state.session.state.pendingPrompt, state.session.state.pendingMessages)): SegmentCtx {
  return {
    actor: context.actor,
    chatName: context.chatName,
    chatKind: context.chatKind,
    viewerId: context.selfIdentity()?.userId,
    caches,
    nativePublicationFailures: state.session.state.nativePublicationFailures,
    deliveredMessage: (id) => state.session.state.deliveredMessages?.get(id),
    folderFileSize: state.transcript.folderFileSize,
    agentConversation: context.theme.layout?.agentConversation,
    expanded: (_id: string) => false,
    active,
    latestTurnId,
    // #4874 双栏视图把一轮的过程行折起来；读 theme() 让布局切换重建 committed tier。
    // ⚠️ 不再有 `!active`：正在跑的那一轮同样折（#4981 #12），只是头上换成会微光的
    // 「工作中」标签 —— 与上游 tool-timeline 的 activeLabel / restingLabel 一致。
    foldTurnProcess: isDoubleColumnLayout(context.theme.layout),
    isTurnProcessExpanded: (id: string) => state.viewState.isCollapsed(id),
    isBubbleExpanded: (key: string) => state.viewState.isCollapsed(key),
    // 「丢弃」与折叠共用同一套 per-id 开关，只是换一个 id 命名空间 —— 收尾行那颗按钮身上挂的是
    // `data-collapse-id`，于是它走的就是 ChatRoot 既有的那条点击委派，❌ 不新开一条通路。
    isTurnDiscarded: (id: string) => state.viewState.isCollapsed(turnDiscardedId(id)),
    plan: () => state.session.state.plan,
    translate: context.translate,
    pendingToolCallIds: () => state.session.state.pendingToolCallIds,
    liveSubagent: (toolCallId: string) =>
      state.session.state.backgroundTasks.subagents.find((entry) => entry.launchToolCallId === toolCallId),
    permissionFor: (toolCallId: string) =>
      state.session.state.permissions.find((request) => request.toolCall?.toolCallId === toolCallId),
    terminalSnapshot: (terminalId: string) => state.session.state.terminalSnapshot(terminalId),
    // 这条会话此刻的状态 —— 只有 active 档会读它(flatten 在那一档的末尾发出这一行)。
    condition: () => state.session.state.condition,
    // Whichever copy draws the next turn (the sender's, or its host row once the host holds it) carries the start phase;
    // once the turn holds it, the host's own word for the next turn says it (`setTurnStarting`).
    pendingStarting: () => state.session.state.pendingPrompt?.starting ?? state.session.state.pendingMessages.find(input => input.starting)?.starting
      ?? state.session.state.turnStarting ?? undefined,
    backgroundTasks: () => {
      const sessions = state.session.state.backgroundTasks;
      if (sessions.commands.length === 0 && sessions.subagents.length === 0) return null;
      return backgroundTasksView(sessions, (id) => state.viewState.isCollapsed(id));
    },
  };
}
