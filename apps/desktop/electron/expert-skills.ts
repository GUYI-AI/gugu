// The skills of the expert an agent carries (`identity.agent_expert_skills_as`): written as SKILL.md files under
// `$GUGU_HOME/expert-skills/<expert>/<skill>/` and handed to the session like an App's or the skill library's
// (`ExtensionSkill`), so each harness mounts them its own way. Only the carried expert's skills: an agent wearing nothing
// gets none. A skill whose folder holds more than SKILL.md has an archive on the market.
//
// The cloud rows are the source; the files are a cache addressed by content: `<root>/<expert>/<key>/<skill>/`, where the
// key covers the SKILL.md text and the archive. A folder appears whole (one rename) and is never written again, because
// running sessions link to it and read from it. A new version is a new folder beside the old one; a folder no session
// start has asked for in `KEEP_MS` is removed.
import { createHash, randomUUID } from 'node:crypto'
import { existsSync } from 'node:fs'
import { mkdir, readdir, rename, rm, stat, utimes, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { resolveGuguHome } from '@gugu/core'
import type { ExtensionSkill } from '@gugu/session-core/agents/plugins'
import type { SkillBundle } from '../src/session/shared/extensions/market-experts'
import { createLogger } from './lib/logger'
import { homePath } from '@gugu/core/local/state/localData'

export const EXPERT_SKILL_APP_ID = 'expert'

export type ExpertSkillRow = { expert_id: string; name: string; description: string; body: string; bundle?: SkillBundle | null }

const MISSING_FILES = '\n> The other files of this skill (scripts, references, assets) could not be downloaded for this session.\n'
const STAGING = '.staging'
export const KEEP_MS = 30 * 24 * 60 * 60 * 1000
const STAGING_KEEP_MS = 24 * 60 * 60 * 1000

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

/** Writes the archive's files into `dir`, from the market and checked against the row's fingerprint. */
export type UnpackSkill = (bundle: SkillBundle, dir: string) => Promise<void>

/** Folders being written by this process, so two sessions starting together download one archive once. */
const writing = new Map<string, Promise<void>>()

function folderOf(root: string, row: ExpertSkillRow, document: string, bundleSha: string): string {
  const key = createHash('sha256').update(JSON.stringify([document, bundleSha])).digest('hex').slice(0, 16)
  return join(root, row.expert_id, key, row.name)
}

/** Another process may put the same folder there first; the same key holds the same content, so theirs will do. */
async function moveIntoPlace(staged: string, dir: string): Promise<void> {
  for (let attempt = 1; ; attempt++) {
    try {
      await rename(staged, dir)
      return
    } catch (error) {
      if (existsSync(join(dir, 'SKILL.md'))) return
      // Windows refuses to rename a folder while a scanner holds one of its new files open.
      const code = (error as NodeJS.ErrnoException).code
      if (attempt >= 5 || (code !== 'EPERM' && code !== 'EACCES')) throw error
      await new Promise((resolve) => setTimeout(resolve, attempt * 200))
    }
  }
}

async function writeFolder(root: string, dir: string, document: string, fill?: (staged: string) => Promise<void>): Promise<void> {
  if (existsSync(join(dir, 'SKILL.md'))) return
  let pending = writing.get(dir)
  if (!pending) {
    pending = (async () => {
      const staged = join(root, STAGING, randomUUID())
      try {
        await mkdir(staged, { recursive: true })
        await fill?.(staged)
        await writeFile(join(staged, 'SKILL.md'), document)
        await mkdir(join(dir, '..'), { recursive: true })
        await moveIntoPlace(staged, dir)
      } finally {
        await rm(staged, { recursive: true, force: true })
      }
    })().finally(() => writing.delete(dir))
    writing.set(dir, pending)
  }
  await pending
}

/** Removes the folders no session start has asked for in a long while, and what an interrupted write left. */
export async function sweepExpertSkills(root: string, now = Date.now()): Promise<void> {
  const list = (dir: string) => readdir(dir).catch(() => [] as string[])
  for (const group of await list(root)) {
    const keep = group === STAGING ? STAGING_KEEP_MS : KEEP_MS
    for (const entry of await list(join(root, group))) {
      const path = join(root, group, entry)
      const used = await stat(path).then((info) => info.mtimeMs, () => now)
      if (now - used > keep) await rm(path, { recursive: true, force: true })
    }
  }
}

export async function writeExpertSkills(
  rows: readonly ExpertSkillRow[],
  root: string,
  unpack?: UnpackSkill,
): Promise<ExtensionSkill[]> {
  const skills: ExtensionSkill[] = []
  for (const row of rows) {
    // The database already holds these shapes; a row that is not one never becomes a path.
    if (!NAME.test(row.name) || !SAFE_ID.test(row.expert_id)) throw new Error(`expert skill ${row.expert_id}/${row.name} has an unsafe name`)
    const document = skillDocument(row)
    const bundle = row.bundle
    let dir = folderOf(root, row, document, bundle?.sha256 ?? '')
    try {
      await writeFolder(root, dir, document, bundle
        ? async (staged) => {
            if (!unpack) throw new Error('this computer does not read the expert market')
            await unpack(bundle, staged)
          }
        : undefined)
    } catch (error) {
      if (!bundle) throw error
      createLogger('expert-skills').warn({ skill: row.name, error: (error as Error).message }, 'skill files left out of the session')
      // Its own folder (the text differs), so the next session start tries the archive again.
      dir = folderOf(root, row, document + MISSING_FILES, '')
      await writeFolder(root, dir, document + MISSING_FILES)
    }
    const now = new Date()
    await utimes(join(dir, '..'), now, now)
    skills.push({ extensionId: EXPERT_SKILL_APP_ID, name: row.name, description: row.description, dir })
  }
  void sweepExpertSkills(root).catch((error: Error) => createLogger('expert-skills').warn({ error: error.message }, 'old skill folders kept'))
  return skills
}

export async function expertSkillsForAgent(input: {
  agentUserId: string
  rows: (agentUserId: string) => Promise<ExpertSkillRow[]>
  unpack?: UnpackSkill
  root?: string
}): Promise<ExtensionSkill[]> {
  const rows = await input.rows(input.agentUserId)
  return rows.length ? writeExpertSkills(rows, input.root ?? expertSkillsRoot(), input.unpack) : []
}
