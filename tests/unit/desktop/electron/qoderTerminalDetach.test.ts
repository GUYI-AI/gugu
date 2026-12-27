import { mkdtemp, readFile, rm, stat, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { createLogger } from '../../../../apps/desktop/electron/lib/logger'
import { settleResidualPlatformModelAccess } from '../../../../apps/desktop/electron/model-access'
import { createSessionpagePlatformHooks } from '../../../../apps/desktop/electron/sessionpage/sessionpage-platform-hooks'
import {
  configurePlatformRelayPersistence,
  releasePlatformModelsAtExit,
  resetPlatformRelayPersistenceForTest,
  restorePlatformRelaySessions,
  sweepStalePlatformSettingsFiles,
} from '../../../../apps/desktop/electron/sessionpage/sessionpage-platform-model'

vi.mock('@gugu/core/cloud/config', () => ({
  getSupabaseAnonKey: () => 'placeholder',
  getSupabaseUrl: () => 'https://db.invalid',
}))
vi.mock('@gugu/core', async original => ({
  ...await original<Record<string, unknown>>(),
  listAgents: async () => [{ gugu_user_id: 'agent', cache: { emdash_session_id: sessionId } }],
}))
vi.mock('../../../../apps/desktop/electron/sessionpage/emdash-agent-provisioning', () => ({
  SESSION_CACHE_KEY: 'emdash_session_id', awaitSessionpageCloudIdentity: async () => undefined,
}))
vi.mock('../../../../apps/desktop/electron/session/main/core/sessions/getSessions', () => ({ getSessions: async () => [] }))

const sessionId = 'qoder-detach'
const live = new Set([sessionId])
const auth = { getAuth: async () => ({ accessToken: 'synthetic', userId: 'owner' }) }
let home: string
let ledger: string
const actions: string[] = []
function boot() {
  configurePlatformRelayPersistence({ dataDir: home, log: createLogger('test') })
  return restorePlatformRelaySessions({ authProvider: auth, liveSessions: async () => live })
}
beforeEach(async () => {
  home = await mkdtemp(join(tmpdir(), 'qoder-detach-'))
  ledger = join(home, 'platform-access', 'original.json')
  for (const key of ['TMPDIR', 'TEMP', 'TMP', 'GUGU_HOME']) vi.stubEnv(key, home)
  actions.length = 0
  vi.spyOn(globalThis, 'fetch').mockImplementation(async (_url, init) => {
    const { action, session_id } = JSON.parse(String(init?.body))
    actions.push(session_id ? `${action}:${session_id}` : action)
    const expires_at = new Date(Date.now() + 900_000).toISOString()
    if (action === 'renew') return Response.json({ expires_at })
    if (action === 'revoke') return Response.json({ charged_credits: 0 })
    if (action !== 'issue') throw new Error('Unexpected request')
    return Response.json({
      session_id: actions.length === 1 ? 'original' : 'replacement', relay_url: 'https://relay.invalid',
      token: 'synthetic-only', model: 'fixture', protocol: 'openai-chat-completions', expires_at,
      context_window: 65_536, reasoning_efforts: [], model_id: 'fixture', switchable_models: [], callable_routes: {},
    })
  })
  await boot()
})
afterEach(async () => {
  await releasePlatformModelsAtExit(new Set())
  resetPlatformRelayPersistenceForTest()
  vi.unstubAllEnvs()
  vi.restoreAllMocks()
  await rm(home, { recursive: true, force: true })
})

function start(start: 'fresh' | 'reattach') {
  const hooks = createSessionpagePlatformHooks({ authProvider: () => auth, provisionDeps: {} as never, env: { GUGU_HOME: home } })
  return hooks.ptyPlatform({
    sessionId, providerId: 'qoder', projectId: 'project', workspaceId: 'workspace', cwd: home,
    start, baseArgs: [], baseCommand: 'qodercli', platformModel: { modelId: 'fixture' },
  })
}

it('keeps a live Qoder terminal lease detached at host exit', async () => {
  const { platform } = await start('fresh')
  expect(platform.settingsDocumentPath).toBeTruthy()
  await releasePlatformModelsAtExit(live)
  expect(actions).toEqual(['issue'])
  expect(JSON.parse(await readFile(ledger, 'utf8'))).toMatchObject({ sessionId, detached: true })
})

it('settles a stopped Qoder terminal and removes its settings at host exit', async () => {
  const { platform } = await start('fresh')
  await releasePlatformModelsAtExit(new Set())
  expect(actions).toEqual(['issue', 'revoke:original'])
  await expect(stat(platform.settingsDocumentPath!)).rejects.toMatchObject({ code: 'ENOENT' })
  await expect(stat(ledger)).rejects.toMatchObject({ code: 'ENOENT' })
})

it('reattaches to the same Qoder lease after restart without issuing replacement settings', async () => {
  const { platform } = await start('fresh')
  await releasePlatformModelsAtExit(live)
  resetPlatformRelayPersistenceForTest()
  // Simulate the previous writer exiting (same pid, different start time).
  const record = JSON.parse(await readFile(ledger, 'utf8'))
  await writeFile(ledger, JSON.stringify({ ...record, processStartedAt: new Date(0).toISOString() }))
  expect(await boot()).toEqual({ restored: [sessionId], dropped: [] })
  vi.spyOn(process, 'kill').mockImplementation(() => { throw Object.assign(new Error('exited'), { code: 'ESRCH' }) })
  await sweepStalePlatformSettingsFiles()
  vi.mocked(process.kill).mockRestore()
  expect((await stat(platform.settingsDocumentPath!)).isFile()).toBe(true)
  expect(JSON.parse(await readFile(ledger, 'utf8')).detached).toBeUndefined()
  expect(await settleResidualPlatformModelAccess(auth)).toMatchObject({ skipped: 1, settled: [], failed: [] })
  const attached = await start('reattach')
  expect(actions).toEqual(['issue'])
  expect(attached).toMatchObject({
    reusedHeld: true,
    platform: { accessSessionId: 'original', settingsDocumentPath: platform.settingsDocumentPath, clientArgs: [] },
  })
  await releasePlatformModelsAtExit(new Set())
  expect(actions).toEqual(['issue', 'revoke:original'])
  await expect(stat(platform.settingsDocumentPath!)).rejects.toMatchObject({ code: 'ENOENT' })
  await expect(stat(ledger)).rejects.toMatchObject({ code: 'ENOENT' })
})
