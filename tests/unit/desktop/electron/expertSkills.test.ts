// The carried expert's skills reach a session as SKILL.md folders, like an App's or the skill library's.
import { mkdtempSync, mkdirSync, readFileSync, readdirSync, rmSync, existsSync, utimesSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import JSZip from 'jszip'
import { unpackBundle } from '../../../../apps/desktop/electron/session/main/core/apps/market-catalog'
import { afterEach, describe, expect, it } from 'vitest'
import { EXPERT_SKILL_APP_ID, KEEP_MS, expertSkillsForAgent, skillDocument, sweepExpertSkills, writeExpertSkills } from '../../../../apps/desktop/electron/expert-skills'
import { sessionExpertSkills, setSessionExpertSkillBridge } from '../../../../apps/desktop/electron/capability-bundle'

const roots: string[] = []
const root = () => { const dir = mkdtempSync(join(tmpdir(), 'gugu-expert-skills-')); roots.push(dir); return dir }
afterEach(() => { for (const dir of roots.splice(0)) rmSync(dir, { recursive: true, force: true }) })

describe('expert skills', () => {
  it('writes each skill as <root>/<expert>/<key>/<name>/SKILL.md with its own name and description in front', async () => {
    const dir = root()
    const skills = await writeExpertSkills([{ expert_id: 'e1', name: 'csv-tidy', description: 'Tidy a CSV: "quoted"', body: '# csv-tidy\nsteps' }], dir)
    const [key] = readdirSync(join(dir, 'e1'))
    expect(skills).toEqual([{ extensionId: EXPERT_SKILL_APP_ID, name: 'csv-tidy', description: 'Tidy a CSV: "quoted"', dir: join(dir, 'e1', key!, 'csv-tidy') }])
    expect(readFileSync(join(skills[0]!.dir, 'SKILL.md'), 'utf8'))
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

  const archive = async (script: string) => {
    const zip = new JSZip()
    zip.file('scripts/run.py', script)
    zip.file('SKILL.md', 'the archive copy')
    const bytes = await zip.generateAsync({ type: 'uint8array' })
    return { bytes, bundle: { path: 'p', sha256: script.padEnd(64, '0'), bytes: bytes.byteLength } }
  }
  const row = { expert_id: 'e1', name: 'deck-make', description: 'd', body: 'the row text' }
  const script = (dir: string) => readFileSync(join(dir, 'scripts', 'run.py'), 'utf8')

  it('unpacks an archive once, and a new version leaves the old folder readable for the sessions linking it', async () => {
    const dir = root()
    const one = await archive('v1')
    const two = await archive('v2')
    let downloads = 0
    const from = (bytes: Uint8Array) => async (_bundle: unknown, into: string) => { downloads += 1; await unpackBundle(bytes, into) }
    const [first] = await writeExpertSkills([{ ...row, bundle: one.bundle }], dir, from(one.bytes))
    await writeExpertSkills([{ ...row, bundle: one.bundle }], dir, from(one.bytes))
    expect(downloads).toBe(1)
    const [second] = await writeExpertSkills([{ ...row, bundle: two.bundle }], dir, from(two.bytes))
    expect(second!.dir).not.toBe(first!.dir)
    expect(script(first!.dir)).toBe('v1')
    expect(script(second!.dir)).toBe('v2')
    expect(readFileSync(join(second!.dir, 'SKILL.md'), 'utf8')).toContain('the row text')
  })

  it('two sessions starting together get the same whole folder from one download', async () => {
    const dir = root()
    const one = await archive('v1')
    let downloads = 0
    const slow = async (_bundle: unknown, into: string) => {
      downloads += 1
      await new Promise((resolve) => setTimeout(resolve, 20))
      await unpackBundle(one.bytes, into)
    }
    const rows = [{ ...row, bundle: one.bundle }]
    const [[a], [b]] = await Promise.all([writeExpertSkills(rows, dir, slow), writeExpertSkills(rows, dir, slow)])
    expect(downloads).toBe(1)
    expect(a!.dir).toBe(b!.dir)
    expect(script(a!.dir)).toBe('v1')
    expect(readdirSync(join(dir, '.staging'))).toEqual([])
  })

  it('keeps the folder another process finished first', async () => {
    const dir = root()
    const one = await archive('v1')
    const rows = [{ ...row, bundle: one.bundle }]
    const [where] = await writeExpertSkills(rows, root(), async (_bundle, into) => unpackBundle(one.bytes, into))
    const theirs = join(dir, 'e1', where!.dir.split(/[\\/]/).at(-2)!, 'deck-make')
    const [mine] = await writeExpertSkills(rows, dir, async (_bundle, into) => {
      await unpackBundle(one.bytes, into)
      mkdirSync(theirs, { recursive: true })
      writeFileSync(join(theirs, 'SKILL.md'), 'theirs')
    })
    expect(mine!.dir).toBe(theirs)
    expect(readFileSync(join(theirs, 'SKILL.md'), 'utf8')).toBe('theirs')
    expect(readdirSync(join(dir, '.staging'))).toEqual([])
  })

  it('says so when the archive cannot be had, and tries again at the next start', async () => {
    const dir = root()
    const one = await archive('v1')
    const rows = [{ ...row, bundle: one.bundle }]
    const [offline] = await writeExpertSkills(rows, dir, async () => { throw new Error('offline') })
    expect(existsSync(join(offline!.dir, 'scripts'))).toBe(false)
    expect(readFileSync(join(offline!.dir, 'SKILL.md'), 'utf8')).toContain('could not be downloaded')
    const [online] = await writeExpertSkills(rows, dir, async (_bundle, into) => unpackBundle(one.bytes, into))
    expect(script(online!.dir)).toBe('v1')
  })

  it('removes only the folders no session start has asked for in a long while', async () => {
    const dir = root()
    const [old] = await writeExpertSkills([{ ...row, body: 'old' }], dir)
    const [current] = await writeExpertSkills([{ ...row, body: 'new' }], dir)
    const past = new Date(Date.now() - KEEP_MS - 60_000)
    utimesSync(join(old!.dir, '..'), past, past)
    await sweepExpertSkills(dir)
    expect(existsSync(old!.dir)).toBe(false)
    expect(existsSync(current!.dir)).toBe(true)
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
