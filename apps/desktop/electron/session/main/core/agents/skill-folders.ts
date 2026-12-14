import { existsSync, readdirSync, readFileSync, statSync } from 'node:fs'
import { join } from 'node:path'
import { parse as parseYaml } from 'yaml'
import { SKILL_FRONTMATTER } from '@shared/skill-library'

export type SkillFolder = { name: string; description: string; dir: string }

/**
 * A frontmatter field read as YAML: a skill's description is often a folded block (`description: >-` and the lines
 * under it), and line by line it read as the two characters `>-` (抽卡台's skill, #6387 A/B 10-10).
 */
function frontmatterField(front: Record<string, unknown>, key: string): string | undefined {
  const value = front[key]
  return typeof value === 'string' && value.trim() ? value.trim() : undefined
}

/**
 * The one reader of a skills folder (#1800: an App's, and every harness's own): every `<folder>/SKILL.md` directly
 * under it, folders and links to folders alike, with the `name` (the folder's, when the frontmatter has none) and
 * `description` from its frontmatter — the two things an agent reads before deciding to open the rest. A skill
 * without a description fails loudly: listed without one, it is a title nobody can judge.
 *
 * Each skill is read on its own: one that cannot be read is left out and said, with its SKILL.md, and its siblings
 * are kept (skill 注入核查 10-14: a frontmatter YAML could not parse, the whole App's skills went with it — the good
 * one too — and the log named no App). A folder that cannot be read is said once — except a missing one when
 * `missing: 'empty'` (a harness's folders exist only once something is put there). Nothing here throws.
 */
export function readSkillFolders(
  skillsDir: string,
  onProblem: (message: string) => void,
  options: { missing?: 'said' | 'empty'; skip?: (dir: string, folder: string) => boolean } = {},
): SkillFolder[] {
  const said = (error: unknown) => (error instanceof Error ? error.message : String(error)).trimEnd()
  let names: string[]
  try {
    names = readdirSync(skillsDir)
  } catch (error) {
    if (!(options.missing === 'empty' && (error as NodeJS.ErrnoException).code === 'ENOENT')) {
      onProblem(`skills folder cannot be read (${skillsDir}): ${said(error)}`)
    }
    return []
  }
  const skills: SkillFolder[] = []
  for (const folder of names) {
    const dir = join(skillsDir, folder)
    if (options.skip?.(dir, folder)) continue
    const file = join(dir, 'SKILL.md')
    try { if (!statSync(dir).isDirectory() || !existsSync(file)) continue } catch { continue }
    try {
      const parsed: unknown = parseYaml(SKILL_FRONTMATTER.exec(readFileSync(file, 'utf8'))?.[1] ?? '')
      const front = parsed && typeof parsed === 'object' ? parsed as Record<string, unknown> : {}
      const description = frontmatterField(front, 'description')
      if (!description) throw new Error('its frontmatter has no description')
      skills.push({ name: frontmatterField(front, 'name') ?? folder, description, dir })
    } catch (error) {
      onProblem(`skill ${folder} left out of the session (${file}): ${said(error)}`)
    }
  }
  return skills
}
