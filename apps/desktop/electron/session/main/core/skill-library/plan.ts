import { join } from 'node:path';
import { SHARED_SKILLS_GROUP, type LibrarySkill, type LibrarySkillSource } from '@shared/skill-library';

/**
 * #1800 Which Imported group a library skill sits in (owner msg:2eed1d6f): one harness's own folder is that harness, a home
 * folder several harnesses read is the shared group, a Data import copy is its source. The ChatGPT import reads Codex's
 * home (its import source is `codex`), so its copies are Codex's. A folder the person added is the main list: no group.
 */
export function importGroupOf(source: LibrarySkillSource): string | undefined {
  switch (source.kind) {
    case 'folder': return undefined;
    case 'harness': return source.shared ? SHARED_SKILLS_GROUP : source.readers[0];
    case 'imported': return source.from === 'chatgpt' ? 'codex' : source.from;
  }
}

/** A group nobody switched yet: a harness (or a folder harnesses read themselves) keeps its skills to itself; any other source is for every agent. */
export function sharedByDefault(group: string, harnesses: ReadonlySet<string>): boolean {
  return group !== SHARED_SKILLS_GROUP && !harnesses.has(group);
}

/**
 * #1800 Which library skills one session of `providerId` gets: main-list skills that are on; Imported skills whose source is
 * shared with every agent, or that are this harness's own source. Minus every name this harness already reads itself (user
 * level or in this project: its own copy wins, so the same folder is never mounted twice), one per name, first wins.
 */
export function planLibrarySkills(skills: readonly LibrarySkill[], own: ReadonlySet<string>, providerId: string): LibrarySkill[] {
  const names = new Set<string>();
  return skills.filter((skill) => {
    const reaches = skill.enabled || (skill.group !== undefined && skill.group === providerId);
    if (!reaches || own.has(skill.name) || names.has(skill.name)) return false;
    names.add(skill.name);
    return true;
  });
}

/** #1800 Where copies from outside sources live (Data import → ChatGPT and the like): the skill library lists them. */
export function importedSkillsRoot(): string {
  const home = process.env.GUGU_HOME?.trim();
  if (!home) throw new Error('GUGU_HOME is not set, so the skill library has no folder');
  return join(home, 'skill-library', 'imported');
}

/** Agent exports carry skill text. Keeping each source's copies together preserves provenance even after a restart. */
export const agentSkillSources = ['workbuddy', 'grok-bot'] as const;
export type AgentSkillSource = typeof agentSkillSources[number];
export function agentSkillsRoot(source: AgentSkillSource): string {
  return join(importedSkillsRoot(), '.sources', source);
}
