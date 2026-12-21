// GUYI-AI/gugu-dev#2902: a busy Windows computer needed more than the ten seconds the detection of agents had. Registration
// waited for that detection, so the whole computer stayed offline, and every retry began the detection again.
import { execFileSync } from 'node:child_process'
import { EventEmitter } from 'node:events'
import { closeSync, openSync } from 'node:fs'
import { mkdtemp, open, readFile, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

// Every way the detection looks something up: a program started, or a folder of PATH read.
const lookup = vi.hoisted(() => ({ wait: (_what: string): Promise<void> => Promise.resolve(), asked: [] as string[] }))

vi.mock('electron', () => ({ app: { getVersion: () => '1.2.3' } }))
vi.mock('node:child_process', async (importOriginal) => ({
  ...(await importOriginal<typeof import('node:child_process')>()),
  execFile: (program: string, args: string[], ...rest: unknown[]) => {
    const done = rest.at(-1) as (error: Error | null, stdout: string, stderr: string) => void
    let ended = false
    const end = (error: Error) => {
      if (ended) return
      ended = true
      done(error, '', '')
      child.emit('close')
    }
    const child = Object.assign(new EventEmitter(), { kill: () => end(Object.assign(new Error('killed'), { name: 'AbortError' })) })
    const what = [program, ...args].join(' ')
    lookup.asked.push(what)
    void lookup.wait(what).then(() => end(Object.assign(new Error('not found'), { code: 1 })))
    return child
  },
}))
vi.mock('node:fs/promises', async (importOriginal) => {
  const real = await importOriginal<typeof import('node:fs/promises')>()
  return {
    ...real,
    readdir: async (folder: string) => {
      lookup.asked.push(folder)
      await lookup.wait(folder)
      return real.readdir(folder)
    },
  }
})

const { createDeviceRuntimeHostLoop, createLocalDeviceIdResolver, deterministicDeviceId } = await import('@gugu/core')
const { setCoreLoggerFactory } = await import('@gugu/core/log')
const { createDeviceSelfHost } = await import('../../../../apps/desktop/electron/device-self-host')
const { isolatedGuguEnv, MemoryRuntimeIdentityClient } = await import('../../../support/deviceRuntimeHarness')
const { until } = await import('../../../support/awaitCondition')

const USER_ID = 'user-1'
const MACHINE_ID = 'slow-detection-machine'
const DEVICE_ID = deterministicDeviceId(MACHINE_ID, USER_ID)
const WEZTERM = 'wezterm cli --prefer-mux list --format json'
const isWezterm = (what: string) => what.endsWith(WEZTERM)
const never = () => new Promise<void>(() => undefined)
const soon = () => Promise.resolve()

let withCodex: string
let withNothing: string
let logged: { level: string; fields: Record<string, unknown>; message: string }[]
let restoreLogger: () => void

beforeEach(async () => {
  withCodex = await mkdtemp(join(tmpdir(), 'gugu-2902-codex-'))
  withNothing = await mkdtemp(join(tmpdir(), 'gugu-2902-empty-'))
  for (const program of ['codex', 'wezterm']) await writeFile(join(withCodex, program), '#!/bin/sh\n', { mode: 0o755 })
  vi.stubEnv('PATH', [withNothing, withCodex].join(':'))
  logged = []
  const log = (level: string) => (fields: Record<string, unknown>, message: string) => { logged.push({ level, fields, message }) }
  restoreLogger = setCoreLoggerFactory(() => ({ debug: log('debug'), info: log('info'), warn: log('warn'), error: log('error') }))
})

afterEach(() => {
  lookup.wait = soon
  lookup.asked.length = 0
  restoreLogger()
  vi.useRealTimers()
  vi.unstubAllEnvs()
})

/** This computer as the desktop wires it: the self host's detection, handed to the resolver and to the runtime host. */
async function computer() {
  const env = await isolatedGuguEnv('gugu-2902-')
  const client = new MemoryRuntimeIdentityClient([], { insertError: 'unused', singleError: 'unused' })
  const { localCapabilitiesOnce } = createDeviceSelfHost({ runtimeReady: () => true, localDeviceId: async () => DEVICE_ID })
  const warn = vi.fn()
  const auth = { getAuth: async () => ({ accessToken: 'token', userId: USER_ID }) }
  const resolveDeviceId = createLocalDeviceIdResolver({
    ...auth, deviceKind: 'desktop', heartbeatClient: () => client as never, capabilities: localCapabilitiesOnce,
    machineIdentifier: () => MACHINE_ID, env, warn,
  })
  const host = createDeviceRuntimeHostLoop({
    env, deviceKind: 'desktop', authProvider: auth, capabilities: localCapabilitiesOnce, resolveDeviceId,
    machineIdentifier: () => MACHINE_ID, heartbeatIntervalMs: 20, superviseIntervalMs: 60_000,
    makeIdentityClient: () => client as never,
    runtimeBridge: { create: async () => {}, injectAgentInbox: async () => 'enqueued' as const, stop: async () => {} },
    subscribeCommandWake: ({ onSubscribed }) => { onSubscribed?.(); return () => undefined },
  })
  /** The agents of each registration written, in order. */
  const registered = () => client.upserts.map(({ row }) => (row.capabilities as { runtimes: string[] }).runtimes)
  return { host, localCapabilitiesOnce, resolveDeviceId, registered, warn }
}

describe('this computer registers while its agents are still being looked up', () => {
  it.each<[string, (what: string) => Promise<void>]>([
    ['every lookup takes 500 ms', () => new Promise((resolve) => setTimeout(resolve, 500))],
    ['no lookup ever answers', never],
    ['one program never answers', (what) => (isWezterm(what) ? never() : soon())],
  ])('when %s', async (_name, wait) => {
    lookup.wait = wait
    const { resolveDeviceId, registered, warn } = await computer()

    await expect(resolveDeviceId()).resolves.toBe(DEVICE_ID)

    expect(registered()).toHaveLength(1)
    expect(warn).not.toHaveBeenCalled()
  })

  it.each<[string, () => string]>([
    ['folder of PATH', () => withNothing],
    ['program', () => join(withCodex, WEZTERM)],
  ])('publishes the agents found although one %s never answers', async (_name, stuck) => {
    lookup.wait = (what) => (what === stuck() ? never() : soon())
    const { host, registered } = await computer()
    host.start()
    try {
      await until('the agent the other lookups found is published', () => registered().at(-1)?.includes('codex') === true)
    } finally {
      await host.stop()
    }
  })

  // A folder on a network drive that does not answer keeps the file thread reading it, and Node has four for the whole app.
  // Opening a pipe nobody writes to keeps one in the same way.
  it('leaves the app file threads to go on with when six folders of PATH never answer', async () => {
    const silent = Array.from({ length: 6 }, (_, index) => join(withNothing, `silent-${index}`))
    const pipe = join(withNothing, 'pipe')
    execFileSync('/usr/bin/mkfifo', [pipe])
    vi.stubEnv('PATH', [...silent, withCodex].join(':'))
    lookup.wait = async (what) => { if (silent.includes(what)) await (await open(pipe, 'r')).close() }
    const { localCapabilitiesOnce, resolveDeviceId } = await computer()
    localCapabilitiesOnce()
    let writer: number | undefined
    const answer = () => { writer ??= openSync(pipe, 'r+') }
    const giveUp = setTimeout(answer, 4_000)
    try {
      await readFile(join(withCodex, 'codex'))
      await expect(resolveDeviceId()).resolves.toBe(DEVICE_ID)
      expect(writer).toBeUndefined()

      answer()
      await until('the folders after them are read too', () => localCapabilitiesOnce().runtimes.includes('codex'))
    } finally {
      clearTimeout(giveUp)
      answer()
      await until('the detection is over', () => logged.some(({ message }) => message === 'device capabilities detected'))
      closeSync(writer!)
    }
  })

  it('writes the agents found later with a following heartbeat, and looks them up once', async () => {
    let answer!: () => void
    const answered = new Promise<void>((resolve) => { answer = resolve })
    lookup.wait = () => answered
    const { host, registered } = await computer()
    host.start()
    try {
      await until('registered before any lookup answered', () => registered().length > 0)
      expect(registered().flat()).toEqual([])

      answer()
      await until('the agent found later is published', () => registered().at(-1)?.includes('codex') === true)

      expect(lookup.asked).toHaveLength(new Set(lookup.asked).size)
    } finally {
      await host.stop()
    }
  })
})

describe('a program the detection starts', () => {
  const over = () => until('the detection is over', () => logged.some(({ message }) => message === 'device capabilities detected'))

  // Given a bare name, Windows looks through PATH on the main thread: a drive there that does not answer holds the whole app.
  it('is started by the path its folder was read at', async () => {
    (await computer()).localCapabilitiesOnce()
    await over()
    expect(lookup.asked).toEqual([withNothing, withCodex, join(withCodex, WEZTERM)])
  })

  it('is not started when no folder of PATH holds it', async () => {
    vi.stubEnv('PATH', withNothing)
    ;(await computer()).localCapabilitiesOnce()
    await over()
    expect(lookup.asked).toEqual([withNothing])
  })
})

describe('the log of a detection', () => {
  const entry = (message: string) => logged.find((one) => one.message === message)

  it('names what a slow one is waiting for, and how long the rest took', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
    lookup.wait = (what) => (what === withNothing || isWezterm(what) ? never() : soon())
    const { localCapabilitiesOnce } = await computer()
    localCapabilitiesOnce()
    await until('the other folder was read', () => localCapabilitiesOnce().runtimes.includes('codex'))

    await vi.advanceTimersByTimeAsync(5_000)

    expect(entry('device capability detection is still waiting')).toMatchObject({
      level: 'warn',
      fields: { waitingFor: [withNothing, WEZTERM], tookMs: { [withCodex]: expect.any(Number) } },
    })
  })

  it('says how long each step took once all are done', async () => {
    const { localCapabilitiesOnce } = await computer()
    localCapabilitiesOnce()
    await until('the detection is over', () => entry('device capabilities detected') !== undefined)

    expect(entry('device capabilities detected')?.fields).toMatchObject({
      runtimes: ['codex'],
      tookMs: { [withNothing]: expect.any(Number), [withCodex]: expect.any(Number), [WEZTERM]: expect.any(Number) },
    })
    expect(entry('device capability detection is still waiting')).toBeUndefined()
  })
})
