import { chmod, mkdir, mkdtemp, symlink, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { describe, expect, it, vi } from 'vitest'

/** Windows folders cannot be read here; any other folder is read from disk. */
const windowsFolder = vi.hoisted(() => ({ files: [] as string[] }))
vi.mock('node:fs/promises', async (importOriginal) => {
  const real = await importOriginal<typeof import('node:fs/promises')>()
  return { ...real, readdir: async (folder: string) => (folder === 'C:\\npm' ? windowsFolder.files : real.readdir(folder)) }
})

const { commandsInFolder, pathFolders } = await import('../../../../packages/core/src/local/commandsOnPath')

describe('the folders of PATH', () => {
  it('are its absolute entries, each once', () => {
    expect(pathFolders({ PATH: '"C:\\Program Files\\a";C:\\npm;relative;;.;C:\\npm;\\\\server\\tools' }, 'win32'))
      .toEqual(['C:\\Program Files\\a', 'C:\\npm', '\\\\server\\tools'])
    expect(pathFolders({ PATH: '/usr/bin:relative::/opt/x y/bin:/usr/bin' }, 'linux')).toEqual(['/usr/bin', '/opt/x y/bin'])
    expect(pathFolders({}, 'linux')).toEqual([])
  })
})

describe('the commands a folder holds', () => {
  it('on Windows are the files PATHEXT can start, whatever the case, and not npm\'s script for POSIX shells', async () => {
    windowsFolder.files = ['codex', 'codex.cmd', 'claude', 'opencode.ps1', 'Kilo.EXE', 'README.md']

    expect(await commandsInFolder('C:\\npm', ['codex', 'claude', 'opencode', 'kilo', 'pi'], { PATHEXT: '.COM;.EXE;.BAT;.CMD;' }, 'win32'))
      .toEqual(new Map([['codex', 'C:\\npm\\codex.cmd'], ['kilo', 'C:\\npm\\Kilo.EXE']]))
    expect(await commandsInFolder('C:\\npm', ['codex', 'claude'], {}, 'win32')).toEqual(new Map([['codex', 'C:\\npm\\codex.cmd']]))
  })

  it('on macOS and Linux are executable files and links to them', async () => {
    const folder = await mkdtemp(join(tmpdir(), 'gugu-path-'))
    await writeFile(join(folder, 'codex'), '')
    await chmod(join(folder, 'codex'), 0o755)
    await symlink(join(folder, 'codex'), join(folder, 'claude'))
    await writeFile(join(folder, 'pi'), '', { mode: 0o644 })
    await mkdir(join(folder, 'hermes'))
    await symlink(join(folder, 'gone'), join(folder, 'kilo'))

    expect(await commandsInFolder(folder, ['codex', 'claude', 'pi', 'hermes', 'kilo'], {}, 'linux'))
      .toEqual(new Map([['codex', join(folder, 'codex')], ['claude', join(folder, 'claude')]]))
  })

  it('are none when the folder is missing', async () => {
    expect(await commandsInFolder(join(tmpdir(), 'gugu-no-such-folder'), ['codex'], {}, 'linux')).toEqual(new Map())
  })
})
