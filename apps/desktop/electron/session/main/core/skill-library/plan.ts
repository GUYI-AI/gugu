import { join } from 'node:path';
import type { LibrarySkill } from '@shared/skill-library';

/**
 * #1800 Which library skills one session gets: the enabled ones, minus every name its harness already reads itself (user
 * level or in this project: its own copy wins, so the same folder is never mounted twice), one per name, first wins.
 */
export function planLibrarySkills(skills: readonly LibrarySkill[], own: ReadonlySet<string>): LibrarySkill[] {
  const names = new Set<string>();
  return skills.filter((skill) => {
    if (!skill.enabled || own.has(skill.name) || names.has(skill.name)) return false;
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
