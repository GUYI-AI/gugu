import { execFile } from '@gugu/core/local/childProcess'
import { createHash, randomBytes, randomUUID } from 'node:crypto'
import { closeSync, constants, fstatSync, fsyncSync, lstatSync, mkdirSync, openSync, readFileSync, renameSync, unlinkSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { z } from 'zod'
import { binding, Refused, type Binding, type Command } from './protocol'

type Vault = { put(slot: string, secret: string): Promise<void>; get(slot: string): Promise<string> }

function keychain(program: string, args: string[], input?: string): Promise<string> {
  return new Promise((resolve, reject) => {
    const refuse = () => reject(new Refused('The system secret store is unavailable'))
    const child = execFile(program, args, { encoding: 'utf8', timeout: 15_000, maxBuffer: 4096 },
      (error, stdout) => error ? refuse() : resolve(stdout.trim()))
    child.stdin?.on('error', refuse)
    child.stdin?.end(input)
  })
}

// A headless Electron shim's safeStorage is a file key in an account directory. This host has no
// account directory. Use the OS store directly, with no secrets in arguments or environment variables.
export function systemVault(): Vault {
  const service = 'gugu-managed-host'
  if (process.platform === 'darwin') {
    return {
      async put(slot, secret) {
        await keychain('/usr/bin/security', ['-i'],
          `add-generic-password -a ${slot} -s ${service} -X ${Buffer.from(secret).toString('hex')}\n`)
      },
      get: slot => keychain('/usr/bin/security', ['find-generic-password', '-s', service, '-a', slot, '-w']),
    }
  }
  if (process.platform === 'linux') {
    const attributes = (slot: string) => ['application', service, 'slot', slot]
    return {
      async put(slot, secret) {
        await keychain('/usr/bin/secret-tool', ['store', '--label=Gugu managed host', ...attributes(slot)], secret)
      },
      get: slot => keychain('/usr/bin/secret-tool', ['lookup', ...attributes(slot)]),
    }
  }
  throw new Refused('Managed hosts require a supported system secret store')
}

const digest = (value: string) => createHash('sha256').update(value).digest('hex')
const profile = binding.omit({ secret: true }).extend({ slot: z.string().regex(/^[0-9a-f]{64}$/) })
const pendingProfile = z.strictObject({ pending: profile.shape.slot, enrollment: profile.shape.slot })
const receipt = z.object({ epoch: z.number().int(), prompt: z.string(), answer: z.string() })

export function privateDirectory(parent: string, name: string): string {
  const path = join(parent, name)
  try { mkdirSync(path, { mode: 0o700 }) }
  catch (error) { if ((error as NodeJS.ErrnoException).code !== 'EEXIST') throw error }
  const info = lstatSync(path)
  if (!info.isDirectory() || info.uid !== process.getuid?.() || (info.mode & 0o077) ||
      info.dev !== lstatSync(parent).dev) throw new Refused('A private host directory is required')
  return path
}

function read(path: string): unknown {
  let fd: number
  try { fd = openSync(path, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK) }
  catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return undefined
    throw new Refused('Cannot open host data')
  }
  try {
    const info = fstatSync(fd)
    if (!info.isFile() || info.nlink !== 1 || info.uid !== process.getuid?.() || (info.mode & 0o077)) {
      throw new Refused('Unsafe host data')
    }
    return JSON.parse(readFileSync(fd, 'utf8'))
  } finally { closeSync(fd) }
}

function write(path: string, value: object): void {
  const tmp = `${path}.${randomUUID()}`
  const fd = openSync(tmp, 'wx', 0o600)
  try {
    try {
      writeFileSync(fd, JSON.stringify(value))
      fsyncSync(fd)
    } finally { closeSync(fd) }
    renameSync(tmp, path)
  } catch (error) {
    unlinkSync(tmp)
    throw error
  }
}

/** Root comes from the installation, never from a command. Partition by installation, enrollment
 * and agent. No path below a person's folder is accepted or traversed. */
export function hostState(root: string, backend: string, machine: string, vault: Vault) {
  const namespace = digest(JSON.stringify([backend, machine]))
  const home = privateDirectory(root, namespace)
  const file = join(home, 'binding.json')
  const vaultSlot = (slot: string) => digest(namespace + slot)
  function save(record: Binding, slot: string) {
    write(file, profile.parse({ ...record, slot }))
  }
  return {
    async prepare(code: string) {
      if (!/^[a-f0-9]{32}$/.test(code)) throw new Refused('Expected a one-time pairing code')
      const current = read(file)
      const pending = pendingProfile.safeParse(current)
      if (current !== undefined && !pending.success) throw new Refused('This machine already has a binding')
      // A lost response might have consumed the old code. A new code (even on this machine)
      // must never reuse a previous device's credential or let a late reply replace it.
      const tag = (slot: string) => digest(namespace + slot + code)
      const retry = pending.success && pending.data.enrollment === tag(pending.data.pending)
      const slot = retry ? pending.data.pending : randomBytes(32).toString('hex')
      const secret = retry ? await vault.get(vaultSlot(slot)) : randomBytes(32).toString('hex')
      if (!retry) await vault.put(vaultSlot(slot), secret)
      if (!binding.shape.secret.safeParse(secret).success || await vault.get(vaultSlot(slot)) !== secret) {
        throw new Refused('System secret could not be verified')
      }
      // A network interruption while pairing must not allocate another credential on every retry.
      if (!retry) write(file, { pending: slot, enrollment: tag(slot) })
      return {
        secret,
        finish(record: Omit<Binding, 'secret'>) {
          const latest = pendingProfile.safeParse(read(file))
          if (!latest.success || latest.data.pending !== slot || latest.data.enrollment !== tag(slot)) {
            throw new Refused('Pairing is no longer current')
          }
          save({ ...record, secret }, slot)
        },
      }
    },
    async open() {
      const stored = profile.safeParse(read(file))
      if (!stored.success) throw new Refused('Pair this machine first')
      const { slot, ...data } = stored.data
      const record = binding.safeParse({ ...data, secret: await vault.get(vaultSlot(slot)) })
      if (!record.success) throw new Refused('The host credential is unavailable')
      const directory = privateDirectory(home, record.data.device_id)
      return {
        record: record.data,
        updateEpoch(epoch: number) {
          save({ ...record.data, epoch }, slot)
          record.data.epoch = epoch
        },
        // A receipt for a lost completion serves only the same workload and authority. Never replay
        // an old confidential result for another agent, a different prompt or a reassigned device.
        turn(task: Command) {
          const folder = privateDirectory(directory, digest(task.agent_id))
          const path = join(folder, `${task.id}.json`)
          const existing = read(path)
          if (existing === undefined) {
            return { answer: null, store: (answer: string) =>
              write(path, { prompt: task.payload.prompt, answer, epoch: record.data.epoch }) }
          }
          const value = receipt.safeParse(existing)
          if (!value.success || value.data.epoch !== record.data.epoch || value.data.prompt !== task.payload.prompt) {
            throw new Refused('Host receipt does not match this lease')
          }
          return { answer: value.data.answer, store: () => {} }
        },
      }
    },
  }
}
export type Host = Awaited<ReturnType<ReturnType<typeof hostState>['open']>>
