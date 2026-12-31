// The carried expert's skills reach a session as SKILL.md folders, like an App's or the skill library's.
import { execFileSync } from 'node:child_process'
import { mkdtempSync, mkdirSync, readFileSync, readdirSync, rmSync, existsSync, utimesSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { EXPERT_SKILL_APP_ID, KEEP_MS, expertSkillsForAgent, skillDocument, sweepExpertSkills, writeExpertSkills } from '../../../../apps/desktop/electron/expert-skills'
import { fetchPinnedFolder, folderFingerprint } from '../../../../apps/desktop/electron/session/main/core/skill-library/pinned-folder'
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

  /** A pinned folder whose one script says `text`, and the download that writes it. */
  const version = (text: string) => ({
    source: { repo: 'o/r', commit: 'c'.repeat(40), path: 'skills/deck', sha256: text.padEnd(64, '0') },
    fetch: async (_source: unknown, into: string) => {
      mkdirSync(join(into, 'scripts'), { recursive: true })
      writeFileSync(join(into, 'scripts', 'run.py'), text)
      writeFileSync(join(into, 'SKILL.md'), 'the upstream copy')
    },
  })
  const row = { expert_id: 'e1', name: 'deck-make', description: 'd', body: 'the row text' }
  const script = (dir: string) => readFileSync(join(dir, 'scripts', 'run.py'), 'utf8')

  it('fetches once, and a new version leaves the old folder readable for the sessions linking it', async () => {
    const dir = root()
    const one = version('v1')
    const two = version('v2')
    let downloads = 0
    const counted = (of: typeof one) => async (source: unknown, into: string) => { downloads += 1; await of.fetch(source, into) }
    const [first] = await writeExpertSkills([{ ...row, source: one.source }], dir, counted(one))
    await writeExpertSkills([{ ...row, source: one.source }], dir, counted(one))
    expect(downloads).toBe(1)
    const [second] = await writeExpertSkills([{ ...row, source: two.source }], dir, counted(two))
    expect(second!.dir).not.toBe(first!.dir)
    expect(script(first!.dir)).toBe('v1')
    expect(script(second!.dir)).toBe('v2')
    expect(readFileSync(join(second!.dir, 'SKILL.md'), 'utf8')).toContain('the row text')
  })

  it('two sessions starting together get the same whole folder from one download', async () => {
    const dir = root()
    const one = version('v1')
    let downloads = 0
    const slow = async (source: unknown, into: string) => {
      downloads += 1
      await new Promise((resolve) => setTimeout(resolve, 20))
      await one.fetch(source, into)
    }
    const rows = [{ ...row, source: one.source }]
    const [[a], [b]] = await Promise.all([writeExpertSkills(rows, dir, slow), writeExpertSkills(rows, dir, slow)])
    expect(downloads).toBe(1)
    expect(a!.dir).toBe(b!.dir)
    expect(script(a!.dir)).toBe('v1')
    expect(readdirSync(join(dir, '.staging'))).toEqual([])
  })

  it('keeps the folder another process finished first', async () => {
    const dir = root()
    const one = version('v1')
    const rows = [{ ...row, source: one.source }]
    const [where] = await writeExpertSkills(rows, root(), one.fetch)
    const theirs = join(dir, 'e1', where!.dir.split(/[\\/]/).at(-2)!, 'deck-make')
    const [mine] = await writeExpertSkills(rows, dir, async (source, into) => {
      await one.fetch(source, into)
      mkdirSync(theirs, { recursive: true })
      writeFileSync(join(theirs, 'SKILL.md'), 'theirs')
    })
    expect(mine!.dir).toBe(theirs)
    expect(readFileSync(join(theirs, 'SKILL.md'), 'utf8')).toBe('theirs')
    expect(readdirSync(join(dir, '.staging'))).toEqual([])
  })

  it('says so when the files cannot be had, and tries again at the next start', async () => {
    const dir = root()
    const one = version('v1')
    const rows = [{ ...row, source: one.source }]
    const [offline] = await writeExpertSkills(rows, dir, async () => { throw new Error('offline') })
    expect(existsSync(join(offline!.dir, 'scripts'))).toBe(false)
    expect(readFileSync(join(offline!.dir, 'SKILL.md'), 'utf8')).toContain('could not be downloaded')
    const [online] = await writeExpertSkills(rows, dir, one.fetch)
    expect(script(online!.dir)).toBe('v1')
  })

  it('does not hold a session start for a slow download, which serves the next one', async () => {
    const dir = root()
    const one = version('v1')
    let release = () => {}
    const gate = new Promise<void>((resolve) => { release = resolve })
    const rows = [{ ...row, source: one.source }]
    const slow = async (source: unknown, into: string) => { await gate; await one.fetch(source, into) }
    const [early] = await writeExpertSkills(rows, dir, slow, 10)
    expect(readFileSync(join(early!.dir, 'SKILL.md'), 'utf8')).toContain('could not be downloaded')
    release()
    await expect.poll(async () => readdirSync((await writeExpertSkills(rows, dir, slow))[0]!.dir)).toContain('scripts')
  })

  it('waits once for all skills together, and not again for one it waited for in vain', async () => {
    const dir = root()
    const one = version('v1')
    const rows = ['a-a', 'b-b', 'c-c'].map((name) => ({ ...row, name, source: one.source }))
    let started = 0
    const never = () => { started += 1; return new Promise<void>(() => {}) }
    let from = Date.now()
    const skills = await writeExpertSkills(rows, dir, never, 300)
    expect(Date.now() - from).toBeLessThan(800)
    expect(started).toBe(3)
    expect(skills.map((skill) => skill.name)).toEqual(['a-a', 'b-b', 'c-c'])
    from = Date.now()
    await writeExpertSkills(rows, dir, never, 5_000)
    expect(Date.now() - from).toBeLessThan(800)
    expect(started).toBe(3)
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

  it('fetches only the pinned folder of a repository, with its LICENSE, and refuses other bytes', async () => {
    const upstream = root()
    const git = (...args: string[]) => execFileSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@example.com', ...args], { cwd: upstream }).toString().trim()
    mkdirSync(join(upstream, 'skills', 'deck', 'scripts'), { recursive: true })
    mkdirSync(join(upstream, 'examples'))
    writeFileSync(join(upstream, 'LICENSE'), 'MIT')
    writeFileSync(join(upstream, 'examples', 'big.txt'), 'not wanted')
    writeFileSync(join(upstream, 'skills', 'deck', 'scripts', 'run.py'), 'v1\n')
    git('init', '-q')
    git('config', 'uploadpack.allowFilter', 'true')
    git('config', 'uploadpack.allowAnySHA1InWant', 'true')
    git('add', '-A')
    git('commit', '-qm', 'one')
    const commit = git('rev-parse', 'HEAD')
    const expected = root()
    mkdirSync(join(expected, 'scripts'))
    writeFileSync(join(expected, 'LICENSE'), 'MIT')
    writeFileSync(join(expected, 'scripts', 'run.py'), 'v1\n')
    const source = { repo: 'o/r', commit, path: 'skills/deck', sha256: await folderFingerprint(expected) }

    const into = join(root(), 'skill')
    mkdirSync(into)
    await fetchPinnedFolder(source, into, () => `file://${upstream}`)
    expect(readdirSync(into).sort()).toEqual(['LICENSE', 'scripts'])
    expect(script(into)).toBe('v1\n')
    expect(existsSync(`${into}.git-checkout`)).toBe(false)

    const other = join(root(), 'skill')
    mkdirSync(other)
    await expect(fetchPinnedFolder({ ...source, sha256: '0'.repeat(64) }, other, () => `file://${upstream}`)).rejects.toThrow(/does not hold the files/)
    expect(readdirSync(other)).toEqual([])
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
