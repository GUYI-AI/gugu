/**
 * The TURN relay for computers added over SSH: a small server on this desktop's loopback (turn-relay/main.go). Each SSH
 * link forwards its port to the other computer (`ssh -R`), so video that cannot go directly goes over the SSH connection.
 * One per desktop, with a login made new each time it starts; it ends when this process does (its stdin closes).
 */
import { randomBytes } from 'node:crypto'
import fs from 'node:fs'
import path from 'node:path'
import type { ChildProcessWithoutNullStreams } from 'node:child_process'
import { spawn } from '@gugu/core/local/childProcess'
import type { ProjectionRelay } from '../../src/session/shared/extensions/projection-remote-rpc'

/** `port` is the same on both computers, so one URL means this relay to both ends of the video connection. */
export type TurnRelay = { port: number; server: ProjectionRelay }

/** Where the binary is: the development override, the packaged resources, or `build:turn-relay`'s output. */
export function findTurnRelay(input: {
  env: NodeJS.ProcessEnv
  platform: NodeJS.Platform
  arch: string
  isPackaged: boolean
  resourcesPath: string | undefined
  appPath: string
}, exists: (file: string) => boolean = fs.existsSync): string | null {
  const exe = input.platform === 'win32' ? 'gugu-turn-relay.exe' : 'gugu-turn-relay'
  const os = input.platform === 'darwin' ? 'mac' : input.platform === 'win32' ? 'win' : 'linux'
  return [
    input.env.GUGU_TURN_RELAY_BIN?.trim() || '',
    input.isPackaged && input.resourcesPath ? path.join(input.resourcesPath, 'turn-relay-bundle', exe) : '',
    path.join(input.appPath, 'turn-relay-bundle', `${os}-${input.arch}`, exe),
  ].find((file) => file && exists(file)) ?? null
}

/** The running relay, started on first use and again after it ends. Null: it cannot run here, and only direct connects. */
export function createTurnRelay(options: {
  binary: () => string | null
  log: (message: string, fields?: Record<string, unknown>) => void
  spawnRelay?: (binary: string) => ChildProcessWithoutNullStreams
}): () => Promise<TurnRelay | null> {
  let running: Promise<TurnRelay | null> | null = null
  const start = (): Promise<TurnRelay | null> => {
    const binary = options.binary()
    if (!binary) {
      options.log('turn relay: binary missing')
      return Promise.resolve(null)
    }
    const child = (options.spawnRelay ?? ((file) => spawn(file, [], { stdio: ['pipe', 'pipe', 'pipe'] })))(binary)
    const { promise, resolve } = Promise.withResolvers<TurnRelay | null>()
    const login = { username: 'gugu', credential: randomBytes(24).toString('base64url') }
    let output = ''
    let stderr = ''
    const ended = (detail: string) => {
      options.log('turn relay: ended', { detail })
      if (running === promise) running = null
      resolve(null)
    }
    child.stderr.setEncoding('utf8').on('data', (chunk: string) => { if (stderr.length < 4_096) stderr += chunk })
    child.stdout.setEncoding('utf8').on('data', (chunk: string) => {
      output += chunk
      const line = /^(\d{1,5})\r?\n/.exec(output)
      if (line) resolve({ port: Number(line[1]), server: { urls: `turn:127.0.0.1:${line[1]}?transport=tcp`, ...login } })
    })
    child.on('error', (error) => ended(error.message))
    child.on('close', (code) => ended(stderr.trim() || `exit ${String(code)}`))
    child.stdin.on('error', () => undefined)
    child.stdin.write(`${JSON.stringify({ username: login.username, password: login.credential })}\n`)
    return promise
  }
  return () => (running ??= start())
}
