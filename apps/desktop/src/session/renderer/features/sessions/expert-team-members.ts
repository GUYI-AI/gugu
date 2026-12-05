import type { CreateSessionParams } from '@shared/core/sessions/create-session';
import type { Expert } from '@/lib/experts';

/**
 * An expert team is created in one go (owner 05:21): the lead carries the person's first words (the ordinary creation),
 * and each member is one more agent born in the same group, carrying its own expert as a member of the team. A session
 * is never created without a first turn, so a member's first turn asks it to introduce itself in the group and wait.
 */
export function teamMemberCreation(lead: CreateSessionParams, team: Expert, member: Expert, sessionId: string, firstTurn: string): CreateSessionParams {
  const opening = lead.sessionConfig.initialSession;
  if (!opening) throw new Error('an expert team needs its lead\'s session to copy');
  if (!lead.birthGroup) throw new Error('an expert team is created in a group');
  const { initialQueue: _queue, initialPrompt: _prompt, initialMessageId: _message, taskChatId: _task, ...rest } = opening as typeof opening & {
    initialQueue?: unknown; initialPrompt?: unknown; initialMessageId?: unknown; taskChatId?: unknown;
  };
  // The member is called by its expert's name: `title` is what names the agent (session-name.ts).
  const session = rest.type === 'acp'
    ? { ...rest, id: sessionId, title: member.name, initialQueue: [{ text: firstTurn, origin: 'manual' as const }] }
    : { ...rest, id: sessionId, title: member.name, initialPrompt: firstTurn };
  return {
    ...lead,
    sessionConfig: { ...lead.sessionConfig, initialSession: session as typeof opening },
    // A member takes an ordinary seat (joins with the notice), in the same group and folder as its lead.
    birthGroup: { ...lead.birthGroup, asTask: false },
    birthExpert: { expertId: member.id, teamId: team.id },
  };
}
