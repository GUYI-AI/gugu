import type { Expert } from '@/lib/experts';
import type { SessionTranslate } from '@renderer/localization/use-session-messages';

export type ForgeAgent = { id: string; name: string };

/**
 * What the forge copies: the work of making an expert, written for whichever agent it is pasted to. One of the account's
 * own experts among them is the one to update; the others are references. Agents are named by the address
 * `session_message` takes, experts by the id `expert_get` takes.
 */
export function forgePrompt(translate: SessionTranslate, { goal, experts, skills, agents }: {
  goal: string; experts: readonly Expert[]; skills: readonly string[]; agents: readonly ForgeAgent[];
}): string {
  const own = experts.find((expert) => expert.mine);
  const references = experts.filter((expert) => expert !== own);
  const list = (title: string, lines: string[]) => lines.length ? [`${title}\n${lines.map((line) => `- ${line}`).join('\n')}`] : [];
  const named = (name: string, address: string) => translate('forge.promptNamed', { name, address });
  return [
    own ? translate('forge.promptUpdate', { name: own.name, id: own.id }) : translate('forge.promptNew'),
    ...(goal.trim() ? [translate('forge.promptGoal', { goal: goal.trim() })] : []),
    ...list(translate('forge.promptExperts'), references.map((expert) => named(expert.name, `expert_id: ${expert.id}`))),
    ...list(translate('forge.promptSkills'), [...skills]),
    ...list(translate('forge.promptAgents'), agents.map((agent) => named(agent.name, `aid:${agent.id}`))),
    translate('forge.promptSave'),
  ].join('\n\n');
}
