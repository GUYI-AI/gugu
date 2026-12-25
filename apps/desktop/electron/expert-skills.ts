// The skills of the expert an agent carries (`identity.agent_expert_skills_as`): written as SKILL.md files under
// `$GUGU_HOME/expert-skills/<expert>/<skill>/` and handed to the session like an App's or the skill library's
// (`ExtensionSkill`), so each harness mounts them its own way. The cloud rows are the source; the files are a cache,
// rewritten at every session start. Only the carried expert's skills: an agent wearing nothing gets none.
import { mkdirSync, renameSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { resolveGuguHome } from '@gugu/core'
import type { ExtensionSkill } from '@gugu/session-core/agents/plugins'
import { homePath } from '@gugu/core/local/state/localData'

export const EXPERT_SKILL_APP_ID = 'expert'

export type ExpertSkillRow = { expert_id: string; name: string; description: string; body: string }

const NAME = /^[a-z0-9][a-z0-9-]*[a-z0-9]$/
const SAFE_ID = /^[A-Za-z0-9_-]+$/

function expertSkillsRoot(): string {
  return homePath(resolveGuguHome(), 'expert-skills')
}

/** SKILL.md as the harnesses read it: our name and description in front, the stored text (its own front matter dropped). */
export function skillDocument(row: ExpertSkillRow): string {
  const text = row.body.replace(/^---\r?\n[\s\S]*?\r?\n---\r?\n?/, '').replace(/^\s+/, '')
  return `---\nname: ${row.name}\ndescription: ${JSON.stringify(row.description)}\n---\n\n${text}${text.endsWith('\n') ? '' : '\n'}`
}

export function writeExpertSkills(rows: readonly ExpertSkillRow[], root: string): ExtensionSkill[] {
  const skills: ExtensionSkill[] = []
  for (const row of rows) {
    // The database already holds these shapes; a row that is not one never becomes a path.
    if (!NAME.test(row.name) || !SAFE_ID.test(row.expert_id)) throw new Error(`expert skill ${row.expert_id}/${row.name} has an unsafe name`)
    const dir = join(root, row.expert_id, row.name)
    mkdirSync(dir, { recursive: true })
    const file = join(dir, 'SKILL.md')
    writeFileSync(`${file}.tmp`, skillDocument(row))
    renameSync(`${file}.tmp`, file)
    skills.push({ extensionId: EXPERT_SKILL_APP_ID, name: row.name, description: row.description, dir })
  }
  return skills
}

export async function expertSkillsForAgent(input: {
  agentUserId: string
  rows: (agentUserId: string) => Promise<ExpertSkillRow[]>
  root?: string
}): Promise<ExtensionSkill[]> {
  const rows = await input.rows(input.agentUserId)
  return rows.length ? writeExpertSkills(rows, input.root ?? expertSkillsRoot()) : []
}
