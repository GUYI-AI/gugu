import { sessionWorkspaceManager } from '../sessions/session-workspace-manager';

/** 这条会话挂载出来的运行时;没挂着就是 null。 */
export function resolveSession(_projectId: string, sessionId: string) {
  return sessionWorkspaceManager.getSession(sessionId) ?? null;
}
