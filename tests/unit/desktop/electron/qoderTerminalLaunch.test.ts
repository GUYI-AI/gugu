import { mkdtemp, readFile, readdir, rm, stat, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { createEmdashPtySessionpageHook, createSessionpagePtyHook } from '../../../../apps/desktop/electron/sessionpage-pty-start'
import { applyPlatformToPtyLaunch, createSessionpagePlatformHooks } from '../../../../apps/desktop/electron/sessionpage/sessionpage-platform-hooks'
import { heldPlatformModelForSession, releasePlatformModelForSession, resetPlatformRelayPersistenceForTest, sweepStalePlatformSettingsFiles } from '../../../../apps/desktop/electron/sessionpage/sessionpage-platform-model'
import { writeCapabilityLoadReport } from '../../../../apps/desktop/electron/capability-report-store'

const sessionId = 'qoder-test'
const ticket = 'synthetic-only'
vi.mock('@gugu/core', async (original) => ({
  ...(await original<Record<string, unknown>>()),
  listAgents: async () => [{ gugu_user_id: 'agent', cache: { emdash_session_id: sessionId } }],
}))
vi.mock('../../../../apps/desktop/electron/model-access', () => ({
  resolveAgentModelLaunch: async () => ({
    env: { OPENAI_API_KEY: ticket, OPENAI_BASE_URL: 'https://relay.invalid/v1' },
    access: {
      accessSessionId: 'test-lease', relayUrl: 'https://relay.invalid', token: ticket, model: 'test-model',
      expiresAt: new Date(Date.now() + 900_000).toISOString(), switchableModels: [], membershipLocked: [], contextWindow: 65_536,
    },
  }),
  revokePlatformModelAccess: async () => undefined,
}))
vi.mock('../../../../apps/desktop/electron/sessionpage/emdash-agent-provisioning', () => ({
  SESSION_CACHE_KEY: 'emdash_session_id', awaitSessionpageCloudIdentity: async () => undefined,
  provisionSessionpageAgentForSession: async () => null,
}))
vi.mock('../../../../apps/desktop/electron/session/main/core/sessions/getSessions', () => ({ getSessions: async () => [] }))
vi.mock('../../../../apps/desktop/electron/capability-report-store', () => ({
  writeCapabilityLoadReport: vi.fn(), noteHostInjectedModel: vi.fn(),
}))

let home: string
beforeEach(async () => {
  home = await mkdtemp(join(tmpdir(), 'qoder-pty-'))
  for (const key of ['TMPDIR', 'TEMP', 'TMP', 'GUGU_HOME']) vi.stubEnv(key, home)
})
afterEach(async () => {
  await releasePlatformModelForSession(sessionId)
  resetPlatformRelayPersistenceForTest()
  vi.unstubAllEnvs()
  vi.restoreAllMocks()
  await rm(home, { recursive: true, force: true })
})
function fixture() {
  const env = { GUGU_HOME: home }
  const hooks = createSessionpagePlatformHooks({
    authProvider: () => ({ getAuth: async () => ({ userId: 'owner' }) }) as never, provisionDeps: {} as never, env,
  })
  const info = {
    sessionId, providerId: 'qoder', projectId: 'project', workspaceId: 'workspace', cwd: home,
    start: 'fresh' as const, baseArgs: ['--resume'], baseCommand: 'qodercli',
  }
  const desktop = createEmdashPtySessionpageHook({ sessionpagePtyHook: createSessionpagePtyHook({
    sessionpagePlatformHooks: hooks, autonomyDebugLogger: {} as never,
    sessionTuiHostContext: { runtime: () => ({ env }) } as never,
  }) })
  return { hooks, info, desktop: () => desktop(info) }
}
function settingsPath(args: string[] | undefined) {
  expect(args?.filter(arg => arg === '--settings').length).toBe(1)
  return args![args!.indexOf('--settings') + 1]!
}
async function checkRelayDocument(file: string, launch: unknown) {
  const document = JSON.parse(await readFile(file, 'utf8'))
  expect(Object.keys(document)).toEqual(['modelConfigs'])
  const { apiKey, ...entry } = document.modelConfigs.customModels[0]
  const relay = heldPlatformModelForSession(sessionId)!.platformProvider!
  expect(/^http:\/\/127\.0\.0\.1:\d+\/gugu-platform-relay\/[a-f0-9-]+\/v1$/.test(relay.baseUrl)).toBe(true)
  expect(Boolean(apiKey) && apiKey !== ticket && apiKey === relay.apiKey).toBe(true)
  expect(JSON.stringify(document).includes(ticket)).toBe(false)
  expect(JSON.stringify(launch).includes(apiKey)).toBe(false)
  expect(entry).toEqual({
    key: 'gugu/test-model', displayName: 'test-model', provider: 'gugu', model: 'test-model',
    baseURL: relay.baseUrl, format: 'openai', maxInputTokens: 65_536,
  })
}
it('Qoder desktop: keeps the selector but not the relay credential through both host merges', async () => {
  const launch = await fixture().desktop()
  expect(launch?.env?.QODER_MODEL).toBe('gugu/test-model')
  expect(JSON.stringify([launch?.args, launch?.env]).includes(ticket)).toBe(false)
  expect(launch?.env?.OPENAI_API_KEY === undefined).toBe(true)
})
it('Qoder desktop: removes the actual private settings document on normal release', async () => {
  const { desktop, hooks } = fixture()
  const launch = await desktop()
  const file = settingsPath(launch?.args)
  if (process.platform !== 'win32') expect((await stat(file)).mode & 0o777).toBe(0o600)
  await checkRelayDocument(file, launch)
  await hooks.release(sessionId)
  await expect(stat(file)).rejects.toMatchObject({ code: 'ENOENT' })
})
it('Qoder desktop: a provider failure after the write cleans the file before the hook rejects', async () => {
  let file: string | undefined
  vi.mocked(writeCapabilityLoadReport).mockImplementationOnce(async () => {
    const json = (await readdir(home, { recursive: true })).filter(path => path.endsWith('.json'))
    expect(json.length).toBe(1)
    file = join(home, json[0]!)
    throw new Error('fixture report failure')
  })
  await expect(fixture().desktop()).rejects.toThrow('fixture report failure')
  await expect(stat(file!)).rejects.toMatchObject({ code: 'ENOENT' })
  expect(heldPlatformModelForSession(sessionId) === null).toBe(true)
})
it('Qoder desktop: startup sweep preserves a live file and removes the same artifact after owner exit', async () => {
  const file = settingsPath((await fixture().desktop())?.args)
  expect(tmpdir()).toBe(home)
  await sweepStalePlatformSettingsFiles()
  expect((await stat(file)).isFile()).toBe(true)
  vi.spyOn(process, 'kill').mockImplementation(() => { throw Object.assign(new Error('owner exited'), { code: 'ESRCH' }) })
  await sweepStalePlatformSettingsFiles()
  await expect(stat(file)).rejects.toMatchObject({ code: 'ENOENT' })
})
it('Qoder headless: its startup sweep leaves other desktop documents alone', async () => {
  const file = settingsPath((await fixture().desktop())?.args)
  const other = join(home, 'gugu-platform-settings-12345678-desktop.json')
  await writeFile(other, '{}')
  vi.spyOn(process, 'kill').mockImplementation(() => { throw Object.assign(new Error('owner exited'), { code: 'ESRCH' }) })
  await sweepStalePlatformSettingsFiles('terminal')
  await expect(stat(file)).rejects.toMatchObject({ code: 'ENOENT' })
  expect((await stat(other)).isFile()).toBe(true)
})
it('Qoder headless: carries the same owned document, selector and unmodified user args', async () => {
  const { info, hooks } = fixture()
  const { platform } = await hooks.ptyPlatform(info)
  const launch = applyPlatformToPtyLaunch(info, platform)
  const file = settingsPath(launch?.args)
  expect(launch?.args[0]).toBe('--resume')
  expect(launch?.env.QODER_MODEL).toBe('gugu/test-model')
  expect(JSON.stringify(launch).includes(ticket)).toBe(false)
  await checkRelayDocument(file, launch)
  await hooks.release(sessionId)
  await expect(stat(file)).rejects.toMatchObject({ code: 'ENOENT' })
})
