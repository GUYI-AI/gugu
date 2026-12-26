import { getEmdashIdentityProvisioner } from '@main/core/acp/emdash-mcp-injector';
import { resolveWorkspace } from '@main/core/projects/utils';
import { log } from '@main/lib/logger';
import type { BirthGroup } from '@shared/core/sessions/create-session';
import type { SessionRuntime } from '@shared/core/sessions/sessions';

/**
 * An agent created in a chat exists only if that chat admits it (GUYI-AI/gugu-dev#2550). Every creation that names a
 * chat binds the session's identity through here before it writes its session row (prepareCreateSession).
 * Binding is local and immediate; the mint and the chat's admission run as one server transaction
 * (provision_agent_in_chat) while the creation goes on, so the engine starts in the same time the chat takes to answer.
 *
 * The returned `admitted` is that answer. The creation awaits it at its end: a chat that queues the agent for approval
 * is not a refusal; a chat that refuses (member_limit_reached, not the creator's group ...) rejects it with the chat's
 * reason, by then with this creation's local identity withdrawn. The creation then takes itself back
 * (withdrawRefusedCreation) and fails with that reason.
 */
export async function bindBirthIdentity(input: {
  sessionId: string;
  providerId: string;
  projectId: string;
  workspaceId: string;
  displayName: string;
  runtime: SessionRuntime;
  birthGroup: BirthGroup;
}): Promise<{ agentUserId: string; admitted: Promise<void> }> {
  const cwd = (await resolveWorkspace(input.projectId, input.workspaceId))?.path;
  if (!cwd) throw new Error(`workspace ${input.workspaceId} is unknown`);
  const identity = await getEmdashIdentityProvisioner()({
    sessionId: input.sessionId,
    providerId: input.providerId,
    projectId: input.projectId,
    cwd,
    displayName: input.displayName,
    lifecycle: 'fresh',
    surface: input.runtime === 'acp' ? 'acp' : 'tui',
    birthGroup: input.birthGroup,
  });
  if (!identity) throw new Error(`${input.providerId} sessions have no agent identity, so they cannot be created in a chat`);
  if (!identity.admission) throw new Error(`session ${input.sessionId} is already bound, so it cannot be created in a chat`);
  // Awaited at the creation's end; until then a refusal is not an unhandled rejection.
  identity.admission.catch(() => undefined);
  // Seen full: the chat answers before anything is written, so a refusal fails the bind and leaves nothing to take back.
  if (input.birthGroup.seenFull) await identity.admission;
  return { agentUserId: identity.guguAgentUserId, admitted: identity.admission };
}

/** A creation its chat refused: the session goes the way a permanently deleted one does, as if it was never created. */
export async function withdrawRefusedCreation(projectId: string, sessionId: string): Promise<void> {
  const [{ archiveSession }, { permanentlyDeleteSessions }] = await Promise.all([
    import('./archiveSession'),
    import('./permanently-delete-session'),
  ]);
  await archiveSession(projectId, sessionId, { removeSocialIdentity: false });
  const outcome = await permanentlyDeleteSessions([{ projectId, sessionId }]);
  if (outcome.failed.length) {
    log.error('a creation its chat refused could not be withdrawn', { sessionId, projectId, reason: outcome.failed[0]!.reason });
  }
}
