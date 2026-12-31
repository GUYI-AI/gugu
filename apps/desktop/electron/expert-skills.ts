// The skills of the expert an agent carries (`identity.agent_expert_skills_as`): written as SKILL.md files under
// `$GUGU_HOME/expert-skills/<expert>/<skill>/` and handed to the session like an App's or the skill library's
// (`ExtensionSkill`), so each harness mounts them its own way. The cloud rows are the source; the files are a cache,
// rewritten at every session start. Only the carried expert's skills: an agent wearing nothing gets none. A skill whose
// folder holds more than SKILL.md has an archive on the market: unpacked once per version of it, then reused.
import { randomUUID } from 'node:crypto'
import { existsSync, mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { resolveGuguHome } from '@gugu/core'
import type { ExtensionSkill } from '@gugu/session-core/agents/plugins'
import { unpackBundle } from '@main/core/apps/market-catalog'
import { MAX_SKILL_BUNDLE_ENTRIES } from '../src/session/shared/extensions/market'
import type { SkillBundle } from '../src/session/shared/extensions/market-experts'
import { createLogger } from './lib/logger'
import { homePath } from '@gugu/core/local/state/localData'

export const EXPERT_SKILL_APP_ID = 'expert'

export type ExpertSkillRow = { expert_id: string; name: string; description: string; body: string; bundle?: SkillBundle | null }

/** Which archive the folder was unpacked from, beside the skill's own files. */
const BUNDLE_MARK = '.gugu-bundle'
const MISSING_FILES = '\n> The other files of this skill (scripts, references, assets) could not be downloaded for this session.\n'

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

function markOf(dir: string): string {
  const mark = join(dir, BUNDLE_MARK)
  return existsSync(mark) ? readFileSync(mark, 'utf8') : ''
}

/** The folder as its archive holds it, swapped in whole: a session reading it never sees half of one. */
async function unpackSkill(dir: string, bytes: Uint8Array, sha256: string): Promise<void> {
  const next = `${dir}.${randomUUID()}.tmp`
  try {
    mkdirSync(next, { recursive: true })
    await unpackBundle(bytes, next, MAX_SKILL_BUNDLE_ENTRIES)
    writeFileSync(join(next, BUNDLE_MARK), sha256)
    // Another session starting now may have put the same one there first.
    if (markOf(dir) === sha256) return
    rmSync(dir, { recursive: true, force: true })
    renameSync(next, dir)
  } finally {
    rmSync(next, { recursive: true, force: true })
  }
}

export async function writeExpertSkills(
  rows: readonly ExpertSkillRow[],
  root: string,
  download?: (bundle: SkillBundle) => Promise<Uint8Array>,
): Promise<ExtensionSkill[]> {
  const skills: ExtensionSkill[] = []
  for (const row of rows) {
    // The database already holds these shapes; a row that is not one never becomes a path.
    if (!NAME.test(row.name) || !SAFE_ID.test(row.expert_id)) throw new Error(`expert skill ${row.expert_id}/${row.name} has an unsafe name`)
    const dir = join(root, row.expert_id, row.name)
    let missing = false
    const wanted = row.bundle?.sha256 ?? ''
    if (markOf(dir) !== wanted) {
      if (!row.bundle) rmSync(dir, { recursive: true, force: true })
      else {
        try {
          if (!download) throw new Error('this computer does not read the expert market')
          await unpackSkill(dir, await download(row.bundle), wanted)
        } catch (error) {
          createLogger('expert-skills').warn({ skill: row.name, error: (error as Error).message }, 'skill files left out of the session')
          // Files of another version of the skill would be run with this version's instructions.
          rmSync(dir, { recursive: true, force: true })
          missing = true
        }
      }
    }
    mkdirSync(dir, { recursive: true })
    const file = join(dir, 'SKILL.md')
    writeFileSync(`${file}.tmp`, skillDocument(row) + (missing ? MISSING_FILES : ''))
    renameSync(`${file}.tmp`, file)
    skills.push({ extensionId: EXPERT_SKILL_APP_ID, name: row.name, description: row.description, dir })
  }
  return skills
}

export async function expertSkillsForAgent(input: {
  agentUserId: string
  rows: (agentUserId: string) => Promise<ExpertSkillRow[]>
  download?: (bundle: SkillBundle) => Promise<Uint8Array>
  root?: string
}): Promise<ExtensionSkill[]> {
  const rows = await input.rows(input.agentUserId)
  return rows.length ? writeExpertSkills(rows, input.root ?? expertSkillsRoot(), input.download) : []
}
