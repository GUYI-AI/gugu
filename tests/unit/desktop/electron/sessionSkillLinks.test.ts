import { mkdir, mkdtemp, readlink, rm, symlink, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

const made = vi.hoisted(() => [] as { target: string; type: string | undefined }[])
vi.mock('node:fs/promises', async (importOriginal) => {
  const actual = await importOriginal<typeof import('node:fs/promises')>()
  return {
    ...actual,
    symlink: async (target: string, path: string, type?: string) => {
      made.push({ target, type })
      return actual.symlink(target, path)
    },
  }
})

const { applySessionMaterialization } = await import('../../../../apps/desktop/electron/session-materialization')

describe('skill links in a session materialization', () => {
  let root: string
  beforeEach(async () => {
    made.length = 0
    root = await mkdtemp(join(tmpdir(), 'gugu-skill-links-'))
  })
  afterEach(async () => {
    vi.restoreAllMocks()
    await rm(root, { recursive: true, force: true })
  })

  // A skill folder that is itself a link (a Windows junction into a skills manager) is a directory: on Windows it gets a
  // junction, never a file symlink that a normal account may not create.
  it('links a source that is itself a link to a directory as a directory', async () => {
    const real = join(root, 'skills-manager', 'a-stock-data')
    await mkdir(real, { recursive: true })
    await writeFile(join(real, 'SKILL.md'), '# a\n')
    const viaLink = join(root, 'copilot-skills', 'a-stock-data')
    await mkdir(join(root, 'copilot-skills'))
    await symlink(real, viaLink)
    const guguHome = join(root, 'gugu')
    const path = join(guguHome, 'capability-packages', 'codex', 'skills', 'f', 'library-a-stock-data')
    vi.spyOn(process, 'platform', 'get').mockReturnValue('win32')
    made.length = 0

    const result = await applySessionMaterialization({
      cwd: root, guguHome, materialization: { symlinks: [{ sourcePath: viaLink, path, optionalSource: false, skill: 'a-stock-data' }] },
    })

    expect(made).toEqual([{ target: viaLink, type: 'junction' }])
    expect(await readlink(path)).toBe(viaLink)
    expect(result.unmountedSkills).toEqual([])
  })

  it('skips one skill that cannot be linked, reports it, and still makes the rest', async () => {
    const good = join(root, 'good')
    await mkdir(good)
    const guguHome = join(root, 'gugu')
    const base = join(guguHome, 'capability-packages', 'codex', 'skills', 'f')

    const result = await applySessionMaterialization({
      cwd: root,
      guguHome,
      materialization: { symlinks: [
        { sourcePath: join(root, 'gone'), path: join(base, 'x-gone'), optionalSource: false, skill: 'gone' },
        { sourcePath: good, path: join(base, 'x-good'), optionalSource: false, skill: 'good' },
      ] },
    })

    expect(result.unmountedSkills).toEqual([
      { skill: 'gone', path: join(base, 'x-gone'), reason: `Session symlink source does not exist: ${join(root, 'gone')}` },
    ])
    expect(await readlink(join(base, 'x-good'))).toBe(good)
  })

  it('still fails the start for a link that is not a skill', async () => {
    const guguHome = join(root, 'gugu')
    await expect(applySessionMaterialization({
      cwd: root,
      guguHome,
      materialization: { symlinks: [{ sourcePath: join(root, 'gone'), path: join(guguHome, 'store'), optionalSource: false }] },
    })).rejects.toThrow('Session symlink source does not exist')
  })
})
