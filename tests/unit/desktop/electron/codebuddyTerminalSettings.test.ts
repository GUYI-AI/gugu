import { mkdtemp, readFile, readdir, rename, rm, stat, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { writeCapabilityLoadReport } from '../../../../apps/desktop/electron/capability-report-store'
import { runDesktopOwnedShutdown } from '../../../../apps/desktop/electron/desktop-owned-shutdown'
import { createEmdashPtySessionpageTeardown, createSessionpagePtyHook } from '../../../../apps/desktop/electron/sessionpage-pty-start'
import { liveTmuxSessionIds } from '../../../../apps/desktop/electron/sessionpage/detached-runtime'

// Exercise the actual provider, materializer, exit registry and desktop shutdown. No account or engine.
vi.mock('../../../../apps/desktop/electron/sessionpage/emdash-agent-provisioning', () => ({
  provisionSessionpageAgentForSession: async () => null, assertSessionpageIdentityForReattach: vi.fn(),
}))
vi.mock('../../../../apps/desktop/electron/foundation/mise-process', () => ({ killAllMiseProcessesSync: vi.fn() }))
vi.mock('../../../../apps/desktop/electron/sessionpage/detached-runtime', () => ({ liveTmuxSessionIds: vi.fn() }))
vi.mock('../../../../apps/desktop/electron/capability-report-store', () => ({ writeCapabilityLoadReport: vi.fn() }))

let home: string
const sessionpagePlatformHooks = {
  ptyPlatform: async () => ({ platform: { env: {}, spawnEnv: {}, clientArgs: [], model: null, platformProvider: null } }),
  release: vi.fn(),
} as never
const teardown = createEmdashPtySessionpageTeardown({ sessionpagePlatformHooks })
const exits = new Map<string, () => Promise<void>>()
async function ended(id: string) {
  await exits.get(id)?.()
  await teardown(id)
}
beforeEach(async () => {
  home = await mkdtemp(join(tmpdir(), 'codebuddy-terminal-'))
  vi.stubEnv('GUGU_HOME', home)
})
afterEach(async () => {
  exits.clear()
  vi.unstubAllEnvs()
  await rm(home, { recursive: true, force: true })
})

async function start(sessionId: string, start: 'fresh' | 'reattach' = 'fresh') {
  const launch = createSessionpagePtyHook({
    sessionpagePlatformHooks, autonomyDebugLogger: {} as never,
    sessionTuiHostContext: { runtime: () => ({ env: { GUGU_HOME: home } }) } as never,
  })
  const result = await launch({
    sessionId, start, providerId: 'codebuddy', cwd: home, projectId: 'project', workspaceId: 'workspace',
    baseCommand: 'codebuddy', baseArgs: [], tmuxSessionName: 'fixture-' + sessionId,
  })
  if (result?.releaseTerminalFiles) exits.set(sessionId, result.releaseTerminalFiles)
  const args = result!.args
  expect(args.filter(arg => arg === '--settings')).toHaveLength(1)
  return args[args.indexOf('--settings') + 1]!
}

async function quit(live: string[], shutdown = runDesktopOwnedShutdown) {
  vi.mocked(liveTmuxSessionIds).mockResolvedValue(new Set(live))
  await shutdown({
    projectionDeviceRuntime: { dispose: vi.fn() } as never, reportShutdownPhase: vi.fn(),
    setLocalSessionActionDispatcher: vi.fn(), deviceActionsRuntimeInstance: () => null, tunnelEndpoint: () => null,
    state: { primaryGuguMcpHost: null, sessionpageLocalSessionSource: null, emdashBridge: null, closeTunnelMachines: null },
  })
}

it('keeps the running CodeBuddy settings through four detach/attach cycles, then removes them', async () => {
  const original = await start('live')
  const before = await stat(original)
  const counts: number[] = [], paths: string[] = [], inodes: number[] = []
  for (let i = 0; i < 4; i++) {
    await quit(['live'])
    const file = await start('live', 'reattach')
    counts.push((await readdir(home, { recursive: true })).filter(name => name.endsWith('gugu-session-settings.json')).length)
    paths.push(file)
    inodes.push((await stat(file)).ino)
  }
  await ended('live')
  expect(counts).toEqual([1, 1, 1, 1])
  expect(new Set(paths)).toEqual(new Set([original]))
  expect(new Set(inodes)).toEqual(new Set([before.ino]))
  await expect(stat(original)).rejects.toMatchObject({ code: 'ENOENT' })
})

it('only releases the ended terminal, never its neighbour or unrelated files', async () => {
  const first = await start('first')
  const other = await start('other')
  const unrelated = join(dirname(first), 'keep')
  await writeFile(unrelated, 'unrelated')
  vi.mocked(liveTmuxSessionIds).mockRejectedValueOnce(new Error('fixture-offline'))
  await quit([])
  expect((await stat(first)).isFile()).toBe(true)
  expect((await stat(other)).isFile()).toBe(true)
  await ended('first')
  await expect(stat(first)).rejects.toMatchObject({ code: 'ENOENT' })
  expect((await stat(other)).isFile()).toBe(true)
  await quit([])
  await expect(stat(other)).rejects.toMatchObject({ code: 'ENOENT' })
  expect((await stat(unrelated)).isFile()).toBe(true)
})

it('cleans up at host shutdown if the engine ended without a PTY exit notification', async () => {
  const file = await start('stopped')
  await quit([])
  await expect(stat(file)).rejects.toMatchObject({ code: 'ENOENT' })
})

it('cleans a failed fresh launch but keeps a surviving terminal on failed reattach', async () => {
  const original = await start('surviving')
  for (const state of ['fresh', 'reattach'] as const) {
    vi.mocked(writeCapabilityLoadReport).mockRejectedValueOnce(new Error('fixture-report'))
    await expect(start(state === 'fresh' ? 'failed' : 'surviving', state)).rejects.toThrow('fixture-report')
  }
  expect((await readdir(home, { recursive: true })).filter(name => name.endsWith('gugu-session-settings.json'))).toHaveLength(1)
  expect((await stat(original)).isFile()).toBe(true)
  await ended('surviving')
})

it('after host loss reconciles dead settings without touching live, unknown or replaced files', async () => {
  const dead = await start('crash-dead')
  const live = await start('crash-live')
  const replaced = await start('crash-replaced')
  await rename(replaced, replaced + '.retired')
  await writeFile(replaced, 'replacement')
  vi.resetModules()
  const { runDesktopOwnedShutdown: restarted } = await import('../../../../apps/desktop/electron/desktop-owned-shutdown')
  const probe = vi.spyOn(process, 'kill').mockImplementation(() => { throw Object.assign(new Error(), { code: 'EPERM' }) })
  try {
    await quit([], restarted)
    expect((await stat(dead)).isFile()).toBe(true)
    probe.mockImplementation(() => { throw Object.assign(new Error(), { code: 'ESRCH' }) })
    vi.mocked(liveTmuxSessionIds).mockRejectedValueOnce(new Error('fixture-offline'))
    await quit([], restarted)
    expect((await stat(dead)).isFile()).toBe(true)
    await quit(['crash-live'], restarted)
  } finally {
    probe.mockRestore()
  }
  expect((await stat(live)).isFile()).toBe(true)
  expect((await stat(replaced)).isFile()).toBe(true)
  await expect(stat(dead)).rejects.toMatchObject({ code: 'ENOENT' })
})

it('never removes a different inode at the same name when the current engine exits', async () => {
  const file = await start('replaced')
  await rename(file, file + '.original')
  await writeFile(file, 'not ours')
  await ended('replaced')
  expect((await stat(file)).isFile()).toBe(true)
})

it('does not adopt a new file after a delayed load-report failure', async () => {
  const previous = await start('failed-fresh')
  await ended('failed-fresh')
  vi.mocked(writeCapabilityLoadReport).mockImplementationOnce(async () => {
    await rename(previous, previous + '.original')
    await writeFile(previous, 'replacement')
    throw new Error('report failed after replacement')
  })
  await expect(start('failed-fresh')).rejects.toThrow('report failed after replacement')
  expect(await readFile(previous, 'utf8')).toBe('replacement')
})

it('does not sweep a fresh replacement created while the host was waiting for the tmux listing', async () => {
  const file = await start('late')
  vi.mocked(liveTmuxSessionIds).mockImplementationOnce(async () => {
    expect(await start('late')).toBe(file)
    return new Set()
  })
  await quit([])
  expect((await stat(file)).isFile()).toBe(true)
})
