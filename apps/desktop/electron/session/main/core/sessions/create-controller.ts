import type { CreateSessionParams } from '@shared/core/sessions/create-session';
import { createRPCController } from '@shared/lib/ipc/rpc';
import { generateSessionName } from './name-generation/generateSessionName';
import { getProjectWorkspaces } from './operations/getProjectWorkspaces';
import { sessionService } from './session-service';
import { admitFirstMessages } from './session-life-creation';
import { withdrawRefusedCreation } from './session-birth-identity';

/** Prepares the workspace, then admits the creation turns: the first message is queued now. */
async function provisionWorkspace(sessionId: string) {
  const result = await sessionService.provisionWorkspace(sessionId);
  if (result.success) await admitFirstMessages(sessionId);
  return result;
}

/** One device crossing for creation, workspace preparation and admission of the first turn. */
export async function createAndProvision(params: CreateSessionParams) {
  const created = await sessionService.createSessionStartingNow(params);
  if (!created.success) return { stage: 'create' as const, result: created };
  const sessionId = params.sessionConfig.initialSession!.id;
  // Created in a chat: the workspace and the first turn go ahead while the chat answers; a refusal takes it back whole.
  const [provisioned, admitted] = await Promise.all([
    provisionWorkspace(sessionId).then(
      (result) => ({ stage: 'provision' as const, result }),
      // The row exists. A retry prepares that row, rather than creating another task.
      (error: unknown) => ({ stage: 'provision-error' as const, message: error instanceof Error ? error.message : String(error) }),
    ),
    created.data.admitted,
  ]);
  if (!admitted.success) {
    await withdrawRefusedCreation(params.projectId, sessionId);
    return { stage: 'create' as const, result: admitted };
  }
  return provisioned;
}

export const sessionCreateController = createRPCController({
  async createSession(params: CreateSessionParams) {
    return sessionService.createSession(params);
  },
  createAndProvisionSession: (params: CreateSessionParams) => createAndProvision(params),
  async getProjectWorkspaces(projectId: string) {
    return getProjectWorkspaces(projectId);
  },
  // The desktop task page's launch of the session it just created: workspace first, then its creation turns.
  provisionWorkspace: (sessionId: string) => provisionWorkspace(sessionId),
  generateSessionName,
});
