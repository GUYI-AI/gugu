// The carried expert's skills reach a session as SKILL.md folders, like an App's or the skill library's.
import { mkdtempSync, readFileSync, rmSync, existsSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import JSZip from 'jszip'
import { unpackBundle } from '../../../../apps/desktop/electron/session/main/core/apps/market-catalog'
import { afterEach, describe, expect, it } from 'vitest'
import { EXPERT_SKILL_APP_ID, expertSkillsForAgent, skillDocument, writeExpertSkills } from '../../../../apps/desktop/electron/expert-skills'
import { sessionExpertSkills, setSessionExpertSkillBridge } from '../../../../apps/desktop/electron/capability-bundle'

const roots: string[] = []
const root = () => { const dir = mkdtempSync(join(tmpdir(), 'gugu-expert-skills-')); roots.push(dir); return dir }
afterEach(() => { for (const dir of roots.splice(0)) rmSync(dir, { recursive: true, force: true }) })

describe('expert skills', () => {
  it('writes each skill as <root>/<expert>/<name>/SKILL.md with its own name and description in front', async () => {
    const dir = root()
    const skills = await writeExpertSkills([{ expert_id: 'e1', name: 'csv-tidy', description: 'Tidy a CSV: "quoted"', body: '# csv-tidy\nsteps' }], dir)
    expect(skills).toEqual([{ extensionId: EXPERT_SKILL_APP_ID, name: 'csv-tidy', description: 'Tidy a CSV: "quoted"', dir: join(dir, 'e1', 'csv-tidy') }])
    expect(readFileSync(join(dir, 'e1', 'csv-tidy', 'SKILL.md'), 'utf8'))
      .toBe('---\nname: csv-tidy\ndescription: "Tidy a CSV: \\"quoted\\""\n---\n\n# csv-tidy\nsteps\n')
  })

  it('drops front matter the stored text already has, so the file has one', () => {
    expect(skillDocument({ expert_id: 'e1', name: 'a-b', description: 'd', body: '---\nname: other\n---\n\nbody\n' }))
      .toBe('---\nname: a-b\ndescription: "d"\n---\n\nbody\n')
  })

  it('an agent carrying no expert (no rows) gets no skills and no folder', async () => {
    const dir = root()
    expect(await expertSkillsForAgent({ agentUserId: 'a1', rows: async () => [], root: join(dir, 'x') })).toEqual([])
    expect(existsSync(join(dir, 'x'))).toBe(false)
  })

  it('asks for the given agent and refuses a row whose names would not be a safe path', async () => {
    const asked: string[] = []
    const rows = async (agent: string) => { asked.push(agent); return [{ expert_id: '../e', name: 'ok-name', description: 'd', body: 'b' }] }
    await expect(expertSkillsForAgent({ agentUserId: 'a1', rows, root: root() })).rejects.toThrow(/unsafe name/)
    expect(asked).toEqual(['a1'])
  })

  it('unpacks a skill folder once per archive, and drops it when the archive cannot be had or is gone', async () => {
    const dir = root()
    const zip = new JSZip()
    zip.file('scripts/run.py', 'print(1)')
    zip.file('SKILL.md', 'the archive copy')
    const bytes = await zip.generateAsync({ type: 'uint8array' })
    const bundle = { path: 'p', sha256: 'a'.repeat(64), bytes: bytes.byteLength }
    const row = { expert_id: 'e1', name: 'deck-make', description: 'd', body: 'the row text' }
    let downloads = 0
    const download = async (_bundle: unknown, into: string) => { downloads += 1; await unpackBundle(bytes, into) }
    const folder = join(dir, 'e1', 'deck-make')
    await writeExpertSkills([{ ...row, bundle }], dir, download)
    await writeExpertSkills([{ ...row, bundle }], dir, download)
    expect(downloads).toBe(1)
    expect(readFileSync(join(folder, 'scripts', 'run.py'), 'utf8')).toBe('print(1)')
    expect(readFileSync(join(folder, 'SKILL.md'), 'utf8')).toContain('the row text')

    await writeExpertSkills([{ ...row, bundle: { ...bundle, sha256: 'b'.repeat(64) } }], dir, async () => { throw new Error('offline') })
    expect(existsSync(join(folder, 'scripts'))).toBe(false)
    expect(readFileSync(join(folder, 'SKILL.md'), 'utf8')).toContain('could not be downloaded')

    await writeExpertSkills([{ ...row, bundle }], dir, download)
    await writeExpertSkills([row], dir, download)
    expect(existsSync(join(folder, 'scripts'))).toBe(false)
  })

  // A client released before its backend: the database has no agent_expert_skills_as yet (PostgREST PGRST202).
  it('a backend without expert skills leaves them out and the session still starts', async () => {
    setSessionExpertSkillBridge(async () => {
      throw new Error('agent_expert_skills_as: Could not find the function identity.agent_expert_skills_as(p_as_user_id) in the schema cache')
    })
    try {
      await expect(sessionExpertSkills('agent-1')).resolves.toEqual([])
    } finally {
      setSessionExpertSkillBridge(null)
    }
    await expect(sessionExpertSkills('agent-1')).resolves.toEqual([])
  })
})
