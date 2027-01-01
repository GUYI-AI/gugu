import { hostname } from 'node:os'
import { createInterface } from 'node:readline'
import { Writable } from 'node:stream'
import { parseArgs } from 'node:util'
import { getSupabaseAnonKey, getSupabaseUrl } from '@gugu/core/cloud/config'
import { resolveServerMachineId } from '@gugu/core/cloud/deviceRuntime'
import { capabilityOffered } from '@gugu/core/cloud/optionalServices'
import { edition } from '@gugu/edition/main'
import { AccountInstanceLock } from '../server-account-instance-lock'
import { serverCommand } from '@gugu/core/cloud/serverCommand'
import { workUntilStopped } from './loop'
import { backendAddress, hostProtocol, Refused, Unavailable, via } from './protocol'
import { hostState, privateDirectory, systemVault } from './state'

function readCode(signal: AbortSignal): Promise<string> {
  // A pipe for an installer or a terminal for the operator. Never an argument, env var or echoed prompt.
  if (process.stdin.isTTY) process.stderr.write('Pairing shares this computer’s name and platform. Enter the one-time code to confirm (input hidden): ')
  const reader = createInterface({
    input: process.stdin, terminal: Boolean(process.stdin.isTTY),
    output: new Writable({ write(_value, _encoding, done) { done() } }),
    historySize: 0, signal,
  })
  return new Promise((resolve, reject) => {
    reader.once('line', line => {
      const code = line.trim()
      if (/^[a-f0-9]{32}$/i.test(code)) resolve(code.toLowerCase())
      else reject(new Refused('Expected a one-time pairing code'))
      reader.close()
    })
    reader.once('SIGINT', () => reader.close())
    reader.once('close', () => {
      if (process.stdin.isTTY) process.stderr.write('\n')
      reject(new Refused('Pairing was cancelled'))
    })
  })
}

function parse(args: readonly string[]) {
  if (args.length === 1 && args[0] === 'run') return { action: 'run' } as const
  if (args[0] !== 'pair') return null
  try {
    const { values } = parseArgs({
      args: args.slice(1), strict: true, allowPositionals: false,
      options: { label: { type: 'string' }, via: { type: 'string' } },
    })
    const label = values.label?.trim()
    const transport = via.safeParse(values.via)
    if (!label || label.length > 80 || label.includes('\n') || !transport.success) return null
    return { action: 'pair', label, via: transport.data } as const
  } catch { return null }
}

/** Deliberately independent of the personal supervisor, sign-in, account databases and MCP.
 * The sole operation is a server-authorized text turn. No local program or user path is accepted. */
export async function runManagedHost(args: string[], home: string): Promise<number> {
  const command = parse(args)
  if (!command) {
    process.stderr.write(`Usage: ${serverCommand()} managed-host pair --label <name> --via <local|ssh|tunnel|cloud> | run\n`)
    return 2
  }
  const controller = new AbortController()
  const stop = () => controller.abort()
  process.once('SIGTERM', stop)
  process.once('SIGINT', stop)
  const lock = new AccountInstanceLock()
  try {
    const { managedHost } = edition
    const backend = backendAddress(getSupabaseUrl())
    if (!managedHost || !await capabilityOffered('managed_host')) throw new Refused('Managed hosts are not enabled')
    const api = hostProtocol(backend, getSupabaseAnonKey(), managedHost.schema)
    const machine = await resolveServerMachineId()
    const directory = privateDirectory(home, 'managed-host')
    if (!lock.acquire(directory)) throw new Refused('A managed host is already running here')
    const state = hostState(directory, backend, machine, systemVault())
    if (command.action === 'pair') {
      const code = await readCode(controller.signal)
      const pending = await state.prepare(code)
      const binding = await api.pair({
        hostname: hostname().trim().slice(0, 80) || undefined, platform: process.platform,
        label: command.label, via: command.via, machine_id: machine, secret: pending.secret, code,
      }, controller.signal)
      pending.finish(binding)
      process.stdout.write(`Paired device ${binding.device_id}. Run ${serverCommand()} managed-host run to start it.\n`)
    } else {
      await workUntilStopped(api, await state.open(), controller.signal, message => process.stderr.write(message + '\n'))
    }
    return 0
  } catch (error) {
    if (controller.signal.aborted) return 0
    const message = error instanceof Refused ? error.message
      : error instanceof Unavailable ? 'Managed host service unavailable' : 'Cannot open the managed host'
    process.stderr.write(message + '\n')
    return 1
  } finally {
    lock.release()
    process.removeListener('SIGTERM', stop)
    process.removeListener('SIGINT', stop)
  }
}
