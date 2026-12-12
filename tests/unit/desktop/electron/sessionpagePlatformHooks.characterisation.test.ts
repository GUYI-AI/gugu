import { beforeEach, expect, it, vi } from 'vitest'
import { HostLocaleStore, installHostLocaleStore } from '../../../../apps/desktop/electron/host-locale-store'
import { createSessionpagePlatformHooks } from '../../../../apps/desktop/electron/sessionpage/sessionpage-platform-hooks'
import * as credentials from '../../../../apps/desktop/electron/sessionpage/sessionpage-platform-model'
import type { SessionpagePlatformModel } from '../../../../apps/desktop/electron/sessionpage/sessionpage-platform-model'

vi.mock('../../../../apps/desktop/electron/sessionpage/sessionpage-platform-model', async (original) => ({
  ...await original<typeof credentials>(),
  expiredPlatformModelSessions: vi.fn(),
  heldPlatformModelForSession: vi.fn(),
  platformModelForSession: vi.fn(),
  platformModelIsExpired: vi.fn(),
  platformCredentialGenerationForSession: vi.fn(),
  platformRelaySessionsRestored: vi.fn(),
  releasePlatformModelForSession: vi.fn(),
  releasePlatformModelsForSurface: vi.fn(),
}))

beforeEach(() => { vi.resetAllMocks() })

function generation(accessSessionId: string, expiresAt: string | null = '2030-01-01T00:00:00.000Z'): SessionpagePlatformModel {
  return {
    accessSessionId, expiresAt,
    env: {}, model: 'test-model', spawnEnv: {}, clientArgs: [], adapterArgs: [],
    settingsDocumentPath: null, platformProvider: null, contextWindow: null, reasoningEfforts: null,
    modelCapability: null, switchableModels: [],
  }
}

function info(sessionId: string) {
  return { sessionId, providerId: 'pi', projectId: 'project', cwd: '/work', platformModel: { modelId: 'test-model' } }
}

function fixture() {
  const held = new Map<string, SessionpagePlatformModel>()
  const surfaces = new Map<string, 'cui' | 'tui'>()
  vi.mocked(credentials.heldPlatformModelForSession).mockImplementation((id) => held.get(id) ?? null)
  vi.mocked(credentials.platformCredentialGenerationForSession).mockImplementation((id) => held.get(id)?.accessSessionId ?? null)
  vi.mocked(credentials.platformRelaySessionsRestored).mockResolvedValue(undefined)
  vi.mocked(credentials.platformModelForSession).mockImplementation(async ({ sessionId, surface }) => {
    const launch = generation(`issued-${sessionId}`)
    held.set(sessionId, launch)
    if (surface !== undefined) surfaces.set(sessionId, surface)
    return launch
  })
  vi.mocked(credentials.releasePlatformModelForSession).mockImplementation(async (id) => { held.delete(id) })
  vi.mocked(credentials.releasePlatformModelsForSurface).mockImplementation(async (surface) => {
    for (const [id, current] of surfaces) {
      if (current === surface) held.delete(id)
    }
  })
  const onEnded = vi.fn()
  const onResume = vi.fn()
  const hooks = createSessionpagePlatformHooks({
    env: {},
    authProvider: () => null,
    provisionDeps: {
      getAuth: async () => null,
      resolveDeviceId: async () => null,
      provisionOneTrip: async () => { throw new Error('Identity provisioning is outside this fixture') },
    },
    onPlatformSessionEnded: onEnded,
    onHostResume: onResume,
  })
  return { hooks, held, onEnded, onResume }
}

it('keeps a newer generation on stale teardown and closes the matching generation', async () => {
  const { hooks, held, onEnded } = fixture()
  await hooks.acpPlatformModel(info('session'))
  held.set('session', generation('replacement'))
  await hooks.release('session', 'issued-session')
  expect(credentials.releasePlatformModelForSession).not.toHaveBeenCalled()
  expect(onEnded).not.toHaveBeenCalled()
  expect(hooks.targetForSession('session')).toMatchObject({ sessionId: 'session', surface: 'acp', credentialGeneration: 'replacement' })

  await hooks.release('session', 'replacement')
  expect(onEnded).toHaveBeenCalledExactlyOnceWith('session')
  expect(credentials.releasePlatformModelForSession).toHaveBeenCalledExactlyOnceWith('session', 'replacement')
  expect(hooks.targetForSession('session')).toBeNull()
})

it('bulk-closes tracked ACP sessions while keeping terminal targets', async () => {
  const { hooks, onEnded } = fixture()
  await hooks.acpPlatformModel(info('assistant'))
  await hooks.ptyPlatform({
    ...info('terminal'), workspaceId: 'workspace', start: 'fresh', baseCommand: 'pi', baseArgs: [],
  })
  await hooks.release(null)
  expect(onEnded).toHaveBeenCalledExactlyOnceWith('assistant')
  expect(credentials.releasePlatformModelsForSurface).toHaveBeenCalledExactlyOnceWith('cui')
  expect(hooks.targetForSession('assistant')).toBeNull()
  expect(hooks.targetForSession('terminal')).toMatchObject({ surface: 'tui', credentialGeneration: 'issued-terminal' })
})

it('resumes turn waiters without sweeping expired launches; current generation stays available for the next request', async () => {
  const { hooks, held, onResume } = fixture()
  await hooks.acpPlatformModel(info('expired'))
  await hooks.acpPlatformModel(info('no-expiry'))
  const expiresAt = '2021-03-04T00:00:00.000Z'
  held.set('expired', generation('latest', expiresAt))
  held.set('no-expiry', generation('another', null))
  vi.mocked(credentials.expiredPlatformModelSessions).mockReturnValue(['unknown', 'no-expiry', 'expired'])
  await hooks.onHostResume()
  expect(onResume).toHaveBeenCalledTimes(1)
  expect(credentials.expiredPlatformModelSessions).not.toHaveBeenCalled()
  expect(hooks.targetForSession('expired')).toMatchObject({
    sessionId: 'expired', projectId: 'project', providerId: 'pi', surface: 'acp', credentialGeneration: 'latest', expiresAt,
  })
})

it.each(['qwen', 'pi'])('waits for a controlled stop of a pre-relay %s terminal, then resumes on a new lease', async (providerId) => {
  installHostLocaleStore(new HostLocaleStore(() => ['en-US']))
  const { hooks } = fixture()
  const session = {
    ...info('legacy'), providerId, baseCommand: providerId, baseArgs: [], workspaceId: 'workspace',
    isResuming: true, resumeProviderSessionId: 'native-session',
  }
  // A pre-relay host left the CLI in tmux without a persisted route. The new host settled its old lease.
  const attach = () => hooks.ptyPlatform({ ...session, start: 'reattach' })
  await expect(attach()).rejects.toMatchObject({ awaitsPerson: true })
  await expect(attach()).rejects.toMatchObject({ awaitsPerson: true })
  expect(credentials.platformModelForSession).not.toHaveBeenCalled()
  // The person's Stop removed tmux. Only now can a spawn consume a new route.
  const resumed = await hooks.ptyPlatform({ ...session, start: 'fresh' })
  expect(resumed.reusedHeld).toBe(false)
  await expect(attach()).resolves.toEqual({ platform: resumed.platform, reusedHeld: true })
  expect(credentials.platformModelForSession).toHaveBeenCalledTimes(1)
})
