import { access, constants, readdir, stat } from 'node:fs/promises'
import { posix, win32 } from 'node:path'

// @@@one-read-per-folder - `where.exe` / `which` is one process per command: on a busy Windows computer looking up forty takes
// twenty seconds. Reading each PATH folder once finds them all, and the cost does not grow with the number of commands.
// The rules are those of `findWindowsCommandPaths` (session-core): only absolute PATH entries count; on Windows a command is a
// file whose extension PATHEXT lists, so the extensionless script npm leaves for POSIX shells is not one.

/** The folders of PATH a command can be started from, each once. */
export function pathFolders(env: NodeJS.ProcessEnv, platform: string): string[] {
  const windows = platform === 'win32'
  const { delimiter, isAbsolute } = windows ? win32 : posix
  return [...new Set((env.PATH ?? '').split(delimiter)
    .map((entry) => (windows ? entry.replaceAll('"', '').trim() : entry))
    .filter((entry) => isAbsolute(entry)))]
}

/** Which of `commands` this folder holds. A folder that is missing or cannot be read holds none, as for `where` and `which`. */
export async function commandsInFolder(
  folder: string, commands: readonly string[], env: NodeJS.ProcessEnv, platform: string,
): Promise<string[]> {
  const files = await readdir(folder).catch((): string[] => [])
  if (platform === 'win32') {
    // Names have no case here. An app alias (WindowsApps) lists like any program but cannot be opened, so the name decides.
    const extensions = (env.PATHEXT || '.COM;.EXE;.BAT;.CMD').toLowerCase().split(';').filter(Boolean)
    const names = new Set(files.map((file) => file.toLowerCase()))
    return commands.filter((command) => extensions.some((extension) => names.has(command.toLowerCase() + extension)))
  }
  const names = new Set(files)
  const found = await Promise.all(commands.filter((command) => names.has(command))
    .map(async (command) => (await isExecutableFile(posix.join(folder, command)) ? [command] : [])))
  return found.flat()
}

async function isExecutableFile(path: string): Promise<boolean> {
  try {
    await access(path, constants.X_OK)
    return (await stat(path)).isFile()
  } catch {
    return false
  }
}
