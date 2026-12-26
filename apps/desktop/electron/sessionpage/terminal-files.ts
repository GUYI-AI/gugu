import { resolveGuguHome } from '@gugu/core'
import { createHash, randomUUID } from 'node:crypto'
import { lstat, readFile, readdir, rmdir, unlink } from 'node:fs/promises'
import { basename, dirname, join } from 'node:path'
import { oneWriterAtATime } from '../session-materialization'
import { liveTmuxSessionIds } from './detached-runtime'
import { homePath } from '@gugu/core/local/state/localData'
import { atomicWriteText } from '@gugu/core/local/state/paths'

// A reattach can have a different bundle (e.g. no MCP). Persist what was actually
// written, not what today's argv would use. Never accept a pathname from disk.
const root = () => homePath(resolveGuguHome(), 'runtime-sessions', 'codebuddy-capability-runs')
const key = (id: string) => 'tui-' + createHash('sha256').update(id).digest('hex')
const host = randomUUID()
const socket = () => JSON.stringify([process.env.TMUX_TMPDIR || '/tmp', process.env.GUGU_TMUX_SOCKET_LABEL?.trim() ?? ''])
const names = ['gugu-session-settings.json', 'gugu-session-mcp.json']
const marker = (dir: string) => join(dir, '.terminal-owner.json')

type Owner = { generation: string; host: string; pid: number; socket: string; tmux: boolean; files: Record<string, string> }

function missing(error: NodeJS.ErrnoException) {
  if (error.code !== 'ENOENT') throw error
}

async function identity(file: string) {
  const stat = await lstat(file, { bigint: true }).catch(missing)
  return stat?.isFile() ? [stat.dev, stat.ino, stat.birthtimeNs, stat.ctimeNs].join(':') : undefined
}

async function readOwner(dir: string): Promise<Owner | undefined> {
  if (!(await lstat(dir).catch(missing))?.isDirectory() || !await identity(marker(dir))) return
  const raw = await readFile(marker(dir), 'utf8').catch(missing)
  if (!raw) return
  let row: Owner
  try { row = JSON.parse(raw) } catch { return }
  if (row?.socket === socket() && !!row.host && typeof row.host === 'string' && typeof row.tmux === 'boolean' && Number.isSafeInteger(row.pid) && row.pid > 0
    && typeof row.generation === 'string' && row.generation && row.files && typeof row.files === 'object') return row
}

// Serialize revalidation + unlink against fresh materialization of the same stable paths.
async function removeOwned(dir: string, owner: Owner) {
  if ((await readOwner(dir))?.generation !== owner.generation) return
  for (const name of names) {
    const path = join(dir, name)
    if (owner.files[name] && await identity(path) === owner.files[name]) await unlink(path)
  }
  await unlink(marker(dir))
  await rmdir(dir).catch((error: NodeJS.ErrnoException) => {
    if (error.code !== 'ENOTEMPTY' && error.code !== 'EEXIST') missing(error)
  })
}

function release(dir: string, owner: Owner) {
  return oneWriterAtATime(basename(dir), () => removeOwned(dir, owner))
}

function exited(pid: number) {
  try { process.kill(pid, 0); return false } catch (error) {
    return (error as NodeJS.ErrnoException).code === 'ESRCH'
  }
}

// Snapshot ownership BEFORE asking tmux. A listing must never authorize cleanup
// of a generation created while the query was in flight.
export async function terminalFileSweep(shutdown = false) {
  if (!(await lstat(root()).catch(missing))?.isDirectory()) return
  const pending = new Map<string, Owner>()
  for (const entry of await readdir(root(), { withFileTypes: true }).catch(missing) ?? []) {
    if (!entry.isDirectory() || !/^tui-[a-f0-9]{64}$/.test(entry.name)) continue
    const dir = join(root(), entry.name)
    const owner = await readOwner(dir)
    if (owner && ((shutdown && owner.tmux && owner.host === host) || exited(owner.pid))) pending.set(dir, owner)
  }
  if (!pending.size) return
  return async (live: ReadonlySet<string> | null) => {
    if (!live) return
    const kept = new Set(Array.from(live, key))
    for (const [dir, owner] of pending) if (!kept.has(basename(dir))) await release(dir, owner)
  }
}

export async function sweepStoppedTerminalFiles(): Promise<void> {
  const sweep = await terminalFileSweep()
  if (sweep) await sweep(await liveTmuxSessionIds())
}

export async function trackTerminalFiles(
  { sessionId, start, tmuxSessionName, assertCurrentStart }: { assertCurrentStart?: () => void; sessionId: string; start: 'fresh' | 'reattach'; tmuxSessionName?: string },
  write: (terminal: { start: 'fresh' | 'reattach'; record(file: string): Promise<void> }) => Promise<void>,
): Promise<(() => Promise<void>) | undefined> {
  let cleanup: (() => Promise<void>) | undefined
  await oneWriterAtATime(key(sessionId), async () => {
    // A cancelled bundle can finish after its replacement and enter the writer queue last.
    assertCurrentStart?.()
    let dir: string | undefined
    let owner: Owner | undefined
    async function record(file: string) {
      dir ??= dirname(file)
      const name = basename(file)
      if (dirname(file) !== dir || basename(dir) !== key(sessionId) || !names.includes(name)) throw new Error('Invalid terminal artifact')
      if (start === 'reattach') {
        owner ??= await readOwner(dir)
        return
      }
      const stamp = await identity(file)
      if (!stamp) throw new Error('Missing terminal artifact')
      owner ??= { generation: randomUUID(), host, pid: process.pid, socket: socket(), tmux: !!tmuxSessionName, files: {} }
      owner.files[name] = stamp
      await atomicWriteText(marker(dir), JSON.stringify(owner))
    }
    try {
      await write({ start, record })
      if (dir && owner) cleanup = release.bind(null, dir, owner)
    } catch (error) {
      if (start === 'fresh' && dir && owner) await removeOwned(dir, owner)
      throw error
    }
  })
  return cleanup
}
