import { createHash, randomUUID } from 'node:crypto'
import { lstat, mkdir, readdir, readFile, rename, rmdir, unlink, writeFile } from 'node:fs/promises'
import { createServer, type Server } from 'node:net'
import { basename, dirname } from 'node:path'
import { setTimeout as delay } from 'node:timers/promises'

/**
 * @@@stand-ins - Linux can only keep the agent from making a file in its project by mounting something at that name, so what
 * is missing there gets an empty stand-in while a sandbox runs. A name is taken once: whoever makes it owns it, so what the
 * person has by such a name, empty or not, is never ours. What Gugu made is written down in `record`, in Gugu's own folder,
 * and only that goes again, while still as it was made and once no sandbox on this computer, another account's included, is
 * using it: taken away from under one, its guard goes too. Asked when a sandbox ends and when Gugu starts. A stand-in that
 * is not written down stays; an empty folder does no harm.
 */
interface StandIn { path: string; project: string; /** A file with this in it; absent = a folder. */ text?: string }

/** git reads these as files, and `.` in `commondir` as its own default. All else is a folder: git does not see an empty one. */
const FILES: Readonly<Record<string, string>> = { commondir: '.', config: '', 'config.worktree': '' }
const standInFor = (project: string, path: string): StandIn =>
  ({ project, path, ...(basename(dirname(path)) === '.git' && Object.hasOwn(FILES, basename(path)) ? { text: FILES[basename(path)] } : {}) })

/**
 * Names the kernel keeps for as long as this process lives, seen by every process of this user: `lock` is one process's at a
 * time, and `using` is a sandbox of that project, from before it looks what is there until it has ended.
 */
const lock = `gugu-stand-ins-${process.getuid?.()}`
const using = (project: string) => `${lock}-${createHash('sha256').update(project).digest('hex').slice(0, 32)}-`

/** Null when it is taken. */
const take = (name: string): Promise<Server | null> => new Promise((resolve, reject) => {
  const server = createServer().unref()
  server.once('error', (error) => (code(error) === 'EADDRINUSE' ? resolve(null) : reject(error)))
  server.listen(`\0${name}`, () => resolve(server))
})

/** One at a time on this computer: a sandbox that ends must not take away what one that starts has just found there. */
async function inTurn<T>(work: () => Promise<T>): Promise<T> {
  let held = await take(lock)
  for (const until = Date.now() + 20_000; !held; held = await take(lock)) {
    if (Date.now() > until) throw new Error('Another Gugu process has kept the project stand-ins for 20 seconds')
    await delay(20)
  }
  try {
    return await work()
  } finally {
    held.close()
  }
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

/**
 * Where anything is mounted, for any process that runs now: one in a sandbox lists that sandbox's mounts, also when the Gugu
 * that started it is gone. Null when one of them cannot be read.
 */
async function mountPoints(proc: string): Promise<string[] | null> {
  const lists = await Promise.all((await readdir(proc)).filter((name) => /^\d+$/.test(name)).map((pid) =>
    readFile(`${proc}/${pid}/mountinfo`, 'utf8').catch((error) => {
      // It has just ended; EINVAL is one that ended and is still listed.
      return ['ENOENT', 'ESRCH', 'EINVAL'].includes(code(error)!) ? '' : null
    })))
  if (lists.includes(null)) return null
  // The fifth field, with a blank and the like written as `\040`.
  const paths = new Set([...new Set(lists)].flatMap((list) => list!.split('\n').map((line) => line.split(' ')[4] ?? '')))
  return [...paths].map((path) => path.replace(/\\([0-7]{3})/g, (_, octal: string) => String.fromCharCode(parseInt(octal, 8))))
}

async function clear(record: string, proc = '/proc'): Promise<void> {
  const all = await written(record)
  if (!all.length) return
  const [mounted, names] = await Promise.all([mountPoints(proc), readFile('/proc/net/unix', 'utf8')])
  if (!mounted) return
  const stay: StandIn[] = []
  for (const one of all) {
    if (names.includes(`@${using(one.project)}`) || mounted.some((path) => path === one.path || path.startsWith(`${one.path}/`))) stay.push(one)
    else await remove(one)
  }
  await write(record, stay)
}

/**
 * Puts a stand-in for each of `paths` in `project` that is missing. `kept` is what to mount read-only, all of it there now;
 * `release` is called once the sandbox has ended.
 */
export async function holdStandIns(record: string, project: string, paths: readonly string[]): Promise<{ kept: string[]; release: () => Promise<void> }> {
  let inUse: Server | null = null
  const release = () => { inUse?.close(); return inTurn(() => clear(record)) }
  try {
    return await inTurn(async () => {
      inUse = await take(`${using(project)}${randomUUID()}`)
      const kept = new Set<string>()
      let all = await written(record)
      for (const path of paths) {
        // One made for another sandbox on this project serves this one as well.
        const shared = all.find((one) => path === one.path || path.startsWith(`${one.path}/`))?.path
        const missing = shared && await lstat(shared).catch(() => null) ? null : await firstMissing(path)
        if (missing && await make(standInFor(project, missing))) {
          all = [...all.filter((one) => one.path !== missing), standInFor(project, missing)]
          await write(record, all)
        }
        kept.add(missing ?? shared ?? path)
      }
      return { kept: [...kept], release }
    })
  } catch (error) {
    await release()
    throw error
  }
}

/** At a start of Gugu: what one that was killed left, unless a sandbox still runs on it. */
export const clearStandIns = (record: string, proc?: string): Promise<void> => inTurn(() => clear(record, proc))
