import type { QueuedPrompt, SessionState } from '@gugu/session-core/acp';
import type { SessionCell } from '../session/cell';
import type { SessionRecordBase } from './session-manager-record';

/** 这条会话在运行时里不存在(从没起过,或已被停掉 / 关掉)时的状态。 */
export function closedSessionState(): SessionState {
  return {
    lifecycle: 'closed',
    activeTurnId: null,
    pendingPermissions: [],
    lastStopReason: null,
    lastTurnOutcome: 'none',
    queuedPrompts: [],
    backgroundAgentCount: 0,
    backgroundCommandCount: 0,
    backgroundCommandTaskIds: [],
    isGenerating: false,
    canSubmit: false,
    canCancel: false,
    failure: null,
  };
}

export function sameQueuedPrompts(
  previous: readonly QueuedPrompt[] | undefined,
  next: readonly QueuedPrompt[],
): boolean {
  if (!previous || previous.length !== next.length) return false;
  return previous.every((prompt, index) => {
    const current = next[index];
    return current
      && prompt.id === current.id
      && prompt.updatedAt === current.updatedAt
      && prompt.text === current.text
      && prompt.origin === current.origin
      && prompt.queueEdit?.draftText === current.queueEdit?.draftText
      && prompt.queueEdit?.originalDraftText === current.queueEdit?.originalDraftText;
  });
}

/** 刚建好的活模型里各格的初值;「上一次推过什么」从这里起算。 */
export function initialLastSynced(cell: Pick<SessionCell, 'sessionState' | 'config' | 'usage'>): SessionRecordBase['lastSynced'] {
  return {
    sessionState: cell.sessionState,
    config: cell.config,
    usage: cell.usage,
    plan: null,
    agents: [],
    activeTurn: null,
    draft: null,
    terminals: [],
  };
}
