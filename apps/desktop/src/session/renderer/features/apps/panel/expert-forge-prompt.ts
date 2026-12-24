import type { Expert } from '@/lib/experts';
import type { SessionTranslate } from '@renderer/localization/use-session-messages';

export type ForgeAgent = { id: string; name: string };
/** `at`: where its SKILL.md is read, its folder on this computer and, for one from the skill market, its page there. */
export type ForgeSkill = { name: string; at: string };

/**
 * What the forge copies: the work of making an expert, written for whichever agent it is pasted to. One of the account's
 * own experts among them is the one to update; the others are references. Agents are named by the address
 * `session_message` takes, experts by the id `expert_get` takes, skills by where they are: a session already running, or
 * another computer, does not have them by name.
 */
export function forgePrompt(translate: SessionTranslate, { goal, experts, skills, agents }: {
  goal: string; experts: readonly Expert[]; skills: readonly ForgeSkill[]; agents: readonly ForgeAgent[];
}): string {
  const own = experts.find((expert) => expert.mine);
  const references = experts.filter((expert) => expert !== own);
  const list = (title: string, lines: string[]) => lines.length ? [`${title}\n${lines.map((line) => `- ${line}`).join('\n')}`] : [];
  const named = (name: string, address: string) => translate('forge.promptNamed', { name, address });
  return [
    own ? translate('forge.promptUpdate', { name: own.name, id: own.id }) : translate('forge.promptNew'),
    ...(goal.trim() ? [translate('forge.promptGoal', { goal: goal.trim() })] : []),
    ...list(translate('forge.promptExperts'), references.map((expert) => named(expert.name, `expert_id: ${expert.id}`))),
    ...list(translate('forge.promptSkills'), skills.map((skill) => named(skill.name, skill.at))),
    ...list(translate('forge.promptAgents'), agents.map((agent) => named(agent.name, `aid:${agent.id}`))),
    ...(own?.avatar ? [] : [translate('forge.promptFace')]),
    translate('forge.promptSave'),
  ].join('\n\n');
}
