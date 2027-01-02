import type { CreateSessionParams } from '@shared/core/sessions/create-session';
import { resourceLimitMessage } from '@gugu/core/cloud/resourceLimit';
import { createRPCController } from '@shared/lib/ipc/rpc';
import { getProjectWorkspaces } from './operations/getProjectWorkspaces';
import { sessionService } from './session-service';
import { admitFirstMessages, bindAtCreation, startAfterWorkspace } from './session-life-creation';
import { withdrawRefusedCreation } from './session-birth-identity';

/**
 * Admits the creation turns, then mounts the workspace for the page. The first message is queued before any wait, as a
 * spawn's is: session-life starts it and mounts the workspace in its own stage, and a stop pressed meanwhile holds it.
 */
async function provisionWorkspace(sessionId: string, start = false) {
  await admitFirstMessages(sessionId, start);
  const result = await sessionService.provisionWorkspace(sessionId);
  if (result.success) startAfterWorkspace(sessionId);
  return result;
}

/** One device crossing for creation, admission of the first turn and workspace preparation. */
export async function createAndProvision(params: CreateSessionParams) {
  const created = await sessionService.createSessionStartingNow(params);
  if (!created.success) return { stage: 'create' as const, result: created };
  const sessionId = params.sessionConfig.initialSession!.id;
  const bound = bindAtCreation(sessionId);
  // Created in a chat: the workspace and the first turn go ahead while the chat answers; a refusal takes it back whole.
  const [provisioned, admitted] = await Promise.all([
    provisionWorkspace(sessionId, true).then(
      (result) => ({ stage: 'provision' as const, result }),
      // The row exists. A retry prepares that row, rather than creating another task.
      (error: unknown) => ({ stage: 'provision-error' as const, message: error instanceof Error ? error.message : String(error) }),
    ),
    created.data.admitted,
  ]);
  const unbound = await bound(admitted.success && provisioned.stage === 'provision' && provisioned.result.success);
  if (!admitted.success) {
    await withdrawRefusedCreation(params.projectId, sessionId);
    return { stage: 'create' as const, result: admitted };
  }
  // Outside a chat the first start itself mints the identity. Only this new row is provisional.
  const message = resourceLimitMessage(unbound);
  if (message) {
    await withdrawRefusedCreation(params.projectId, sessionId);
    return { stage: 'create', result: { success: false, error: { type: 'provision-failed', message } } } as const;
  }
  return unbound ? { stage: 'provision-error' as const, message: unbound } : provisioned;
}

export const sessionCreateController = createRPCController({
  async createSession(params: CreateSessionParams) {
    return sessionService.createSession(params);
  },
  createAndProvisionSession: (params: CreateSessionParams) => createAndProvision(params),
  async getProjectWorkspaces(projectId: string) {
    return getProjectWorkspaces(projectId);
  },
  // The desktop task page's launch of the session it just created: its creation turns first, then the workspace.
  provisionWorkspace: (sessionId: string) => provisionWorkspace(sessionId),
});
