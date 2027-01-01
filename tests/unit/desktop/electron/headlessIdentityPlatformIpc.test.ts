import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { wireHeadlessSessionpageIdentity } from '../../../../apps/desktop/electron/sessionpage/headless-identity'
import type { HostIpc, HostIpcMain } from '../../../../apps/desktop/electron/session/main/lib/host-ipc'
import type { SessionpagePlatformHooks } from '../../../../apps/desktop/electron/sessionpage/sessionpage-platform-hooks'
import {
  SESSIONPAGE_PLATFORM_CATALOG_CHANNEL,
  SESSIONPAGE_PLATFORM_RETRY_CHANNEL,
} from '../../../../apps/desktop/src/session/shared/core/agents/platform-model'

const mocks = vi.hoisted(() => ({
  catalog: vi.fn<SessionpagePlatformHooks['catalog']>(),
  sweep: vi.fn(async () => undefined),
  clearBackoff: vi.fn<(sessionId: string) => void>(),
  unsubscribe: () => {},
  retry: vi.fn(async () => {}),
  startSync: vi.fn(() => ({ stop: () => {} })),
}))

// The registration itself and platform IPC contracts are real. Cloud, provider, and inbox work stay inside the fixture.
vi.mock('../../../../apps/desktop/electron/session/main/core/sessions/archiveSession', () => ({ retryDetachedArchives: mocks.retry, rejectOfflineRestore: vi.fn(), adoptCloudArchival: async () => {} }))
vi.mock('../../../../apps/desktop/electron/sessionpage/sessionpage-agent-archival', () => ({ startSessionpageAgentArchivalSync: mocks.startSync }))
vi.mock('../../../../apps/desktop/electron/session/main/core/sessions/native-conversation-inbox', () => ({
  startNativeConversationInboxHost: () => ({ dispose: () => {} }),
}))
vi.mock('../../../../apps/desktop/electron/sessionpage/emdash-agent-provisioning', () => ({
  onSessionpageAgentProvisioned: () => mocks.unsubscribe,
}))
vi.mock('../../../../apps/desktop/electron/sessionpage/sessionpage-birth-group-join', () => ({
  onSessionpageBirthGroupJoin: () => mocks.unsubscribe,
}))
vi.mock('../../../../apps/desktop/electron/sessionpage/sessionpage-identity-host', () => ({
  createSessionpageIdentityHost: () => ({ nativePublication: {}, provisionDeps: {}, publishPendingNames: async () => {}, adoptCloudNames: async () => {} }),
}))
vi.mock('@gugu/core/cloud/deviceRuntime', () => ({ createLocalDeviceIdResolver: () => async () => null }))
vi.mock('../../../../apps/desktop/electron/supabase', () => ({}))
vi.mock('../../../../apps/desktop/electron/session/main/core/dependencies/dependency-managers', () => ({
  installedOfferedAgents: () => null,
  offeredAgentsInventoried: new Promise(() => {}),
}))
vi.mock('../../../../apps/desktop/electron/model-access', () => ({}))
vi.mock('../../../../apps/desktop/electron/session/main/embedded-boot', () => ({ setSessionNamer: () => {}, setSessionNameOwner: async () => {}, adoptLegacySessionNames: async () => {} }))
vi.mock('../../../../apps/desktop/electron/sessionpage/sessionpage-platform-hooks', () => ({
  createSessionpagePlatformHooks: () => ({ catalog: mocks.catalog }),
}))
vi.mock('../../../../apps/desktop/electron/sessionpage/sessionpage-platform-catalog', async () => ({
  SESSIONPAGE_PLATFORM_CATALOG_CHANNEL: (await import('../../../../apps/desktop/src/session/shared/core/agents/platform-model')).SESSIONPAGE_PLATFORM_CATALOG_CHANNEL,
}))
vi.mock('../../../../apps/desktop/electron/sessionpage/sessionpage-platform-model', () => ({
  clearPlatformIssueBackoff: mocks.clearBackoff,
  sweepStalePlatformSettingsFiles: mocks.sweep,
}))

type Handler = Parameters<HostIpcMain['handle']>[1]
const handlers = new Map<string, Handler>()
const host: HostIpc = {
  ipcMain: {
    handle: (channel, handler) => { handlers.set(channel, handler) },
    removeHandler: (channel) => { handlers.delete(channel) },
    on: () => {},
    removeListener: () => {},
  },
  broadcast: () => {},
  createMessageChannel: () => { throw new Error('The platform handlers do not open a message channel') },
}
const invoke = (channel: string, input: unknown) => {
  const handler = handlers.get(channel)
  if (!handler) throw new Error(`Missing IPC handler for ${channel}`)
  return handler({ sender: { id: 1, postMessage: () => {} } }, input)
}

describe('headless platform model IPC', () => {
  let wiring: ReturnType<typeof wireHeadlessSessionpageIdentity>
  const catalog = { models: [], agentDefault: null, catalogError: null }

  beforeEach(() => {
    vi.clearAllMocks()
    mocks.catalog.mockResolvedValue(catalog)
    // The web host's entry declares it the desktop (session-host-entry.ts).
    vi.stubEnv('GUGU_DEVICE_KIND', 'desktop')
    wiring = wireHeadlessSessionpageIdentity(host)
  })

  afterEach(() => {
    wiring.dispose()
    handlers.clear()
    vi.unstubAllEnvs()
  })

  it('wires the durable detach retry on headless sign-in', async () => {
    await invoke('sessionpageIdentity.setAuth', { userId: 'owner', accessToken: 'fixture' })
    expect(mocks.startSync).toHaveBeenCalledWith(expect.objectContaining({ retryDetachedArchives: mocks.retry }))
  })

  it('only sweeps the terminal settings scope at startup', () => {
    expect(mocks.sweep).toHaveBeenCalledExactlyOnceWith('terminal')
  })

  it('trims valid retry IDs and refuses blank or non-string IDs before clearing backoff', () => {
    expect(() => invoke(SESSIONPAGE_PLATFORM_RETRY_CHANNEL, '  ')).toThrow('session id is required')
    expect(() => invoke(SESSIONPAGE_PLATFORM_RETRY_CHANNEL, 42)).toThrow('session id is required')
    expect(mocks.clearBackoff).not.toHaveBeenCalled()
    expect(invoke(SESSIONPAGE_PLATFORM_RETRY_CHANNEL, '  session-fixture  ')).toBeUndefined()
    expect(mocks.clearBackoff).toHaveBeenCalledExactlyOnceWith('session-fixture')
  })

  it('passes only the normalized catalog inputs to the platform model hooks', async () => {
    await expect(invoke(SESSIONPAGE_PLATFORM_CATALOG_CHANNEL, {
      providerId: 'fixture-provider', surface: 'acp', sessionId: 'session-fixture', extra: 'ignored',
    })).resolves.toBe(catalog)
    await expect(invoke(SESSIONPAGE_PLATFORM_CATALOG_CHANNEL, {
      providerId: 'fixture-provider', surface: 'tui', sessionId: false,
    })).resolves.toBe(catalog)
    expect(mocks.catalog.mock.calls).toEqual([
      [{ providerId: 'fixture-provider', surface: 'acp', sessionId: 'session-fixture' }],
      [{ providerId: 'fixture-provider', surface: 'tui', sessionId: null }],
    ])
  })

  it('reports the original request errors before querying the catalog', async () => {
    await expect(invoke(SESSIONPAGE_PLATFORM_CATALOG_CHANNEL, null)).rejects.toThrow('providerId must be a string')
    await expect(invoke(SESSIONPAGE_PLATFORM_CATALOG_CHANNEL, {
      providerId: 'fixture-provider', surface: 'unknown',
    })).rejects.toThrow('surface must be acp or tui')
    expect(mocks.catalog).not.toHaveBeenCalled()
  })
})
