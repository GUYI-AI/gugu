import { getEmdashIdentityProvisioner } from '@main/core/acp/emdash-mcp-injector';
import { resolveWorkspace } from '@main/core/projects/utils';
import type { BirthGroup } from '@shared/core/sessions/create-session';
import type { SessionRuntime } from '@shared/core/sessions/sessions';

/**
 * An agent created in a chat exists only if that chat admits it (GUYI-AI/gugu-dev#2550). Every creation that names a
 * chat runs this before it writes its session row (attachAgentToSession, prepareCreateSession): the session's identity
 * is bound, and minted and admitted to the chat in one server transaction (provision_agent_in_chat). A chat that refuses
 * (member_limit_reached, not the creator's group ...) makes this throw the chat's reason, and the creation writes nothing:
 * no row, no runtime, no identity. A chat that queues the agent for approval is not a refusal.
 */
export async function admitBirthIdentity(input: {
  sessionId: string;
  providerId: string;
  projectId: string;
  workspaceId: string;
  displayName: string;
  runtime: SessionRuntime;
  birthGroup: BirthGroup;
}): Promise<void> {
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
}
