import { lstat, mkdir, readFile, rename, rmdir, unlink, writeFile } from 'node:fs/promises'
import { basename, dirname } from 'node:path'

/**
 * @@@stand-ins - Linux can only keep the agent from making a file in its project by mounting something at that name, so what
 * is missing there gets an empty stand-in while a sandbox runs. A name is taken once: whoever makes it owns it, so what the
 * person has by such a name, empty or not, is never ours. What Gugu made is written down in `record`, in Gugu's own folder,
 * and only that goes again, while still as it was made: when the last sandbox using it ends, or, if Gugu was killed, at the
 * next start. A stand-in that is not written down stays; an empty folder does no harm.
 */
interface StandIn { path: string; /** A file with this in it; absent = a folder. */ text?: string }

/** git reads these as files, and `.` in `commondir` as its own default. All else is a folder: git does not see an empty one. */
const FILES: Readonly<Record<string, string>> = { commondir: '.', config: '', 'config.worktree': '' }
const standInFor = (path: string): StandIn =>
  (basename(dirname(path)) === '.git' && Object.hasOwn(FILES, basename(path)) ? { path, text: FILES[basename(path)] } : { path })

/** Of those made by this process, how many running sandboxes each keeps something out for. Taken away from under one, its guard goes too. */
const inUse = new Map<string, number>()
let turn: Promise<unknown> = Promise.resolve()
/** One at a time: a sandbox that ends must not take away what one that starts has just found there. */
const inTurn = <T>(work: () => Promise<T>): Promise<T> => {
  const mine = turn.then(work)
  turn = mine.catch(() => {})
  return mine
}

const code = (error: unknown) => (error as NodeJS.ErrnoException).code
const written = async (record: string): Promise<StandIn[]> => JSON.parse(await readFile(record, 'utf8').catch((error) => {
  if (code(error) === 'ENOENT') return '[]'
  throw error
})) as StandIn[]
async function write(record: string, standIns: readonly StandIn[]): Promise<void> {
  await mkdir(dirname(record), { recursive: true, mode: 0o700 })
  await writeFile(`${record}.next`, JSON.stringify(standIns), { mode: 0o600 })
  await rename(`${record}.next`, record)
}

/** The path itself, or the first folder on the way to it that is missing: nothing can be made below that either. */
async function firstMissing(path: string): Promise<string | null> {
  if (await lstat(path).catch(() => null)) return null
  const above = dirname(path)
  return above === path ? path : await firstMissing(above) ?? path
}

/** Makes it unless something is there; whether it was made here. */
const make = ({ path, text }: StandIn): Promise<boolean> =>
  (text === undefined ? mkdir(path) : writeFile(path, text, { flag: 'wx' })).then(() => true, (error) => {
    if (code(error) === 'EEXIST') return false
    throw error
  })

/** Only as it was made: a folder with something in it, or a file that says something else, is the person's by now. */
async function remove({ path, text }: StandIn): Promise<void> {
  if (text === undefined) await rmdir(path).catch(() => {})
  else if (await readFile(path, 'utf8').catch(() => null) === text) await unlink(path).catch(() => {})
}

async function drop(record: string, paths: readonly string[]): Promise<void> {
  const over = new Set(paths.filter((path) => {
    const left = inUse.get(path)! - 1
    if (left) inUse.set(path, left)
    else inUse.delete(path)
    return !left
  }))
  const all = await written(record)
  for (const one of all) if (over.has(one.path)) await remove(one)
  await write(record, all.filter((one) => !over.has(one.path)))
}

/**
 * Puts a stand-in for each of `paths` that is missing. `kept` is what to mount read-only, all of it there now; `release`
 * is called once the sandbox has ended.
 */
export const holdStandIns = (record: string, paths: readonly string[]): Promise<{ kept: string[]; release: () => Promise<void> }> => inTurn(async () => {
  const kept = new Set<string>(), held: string[] = []
  const release = () => inTurn(() => drop(record, held.splice(0)))
  try {
    for (const path of paths) {
      // One that another sandbox on this project uses serves this one as well.
      const shared = [...inUse.keys()].find((one) => path === one || path.startsWith(`${one}/`))
      const missing = shared ? null : await firstMissing(path)
      if (missing && await make(standInFor(missing))) {
        await write(record, [...await written(record), standInFor(missing)])
        inUse.set(missing, 0)
      }
      const at = shared ?? missing ?? path
      if (!kept.has(at) && inUse.has(at)) { held.push(at); inUse.set(at, inUse.get(at)! + 1) }
      kept.add(at)
    }
  } catch (error) {
    await drop(record, held.splice(0))
    throw error
  }
  return { kept: [...kept], release }
})

/** At a start of Gugu, when no sandbox runs: what one that was killed left. */
export const clearStandIns = (record: string): Promise<void> => inTurn(async () => {
  for (const one of await written(record)) await remove(one)
  await unlink(record).catch(() => {})
})
