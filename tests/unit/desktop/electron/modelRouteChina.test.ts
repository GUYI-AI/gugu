/** The China edition's model route: whatever a session or an agent asks for, nothing leaves the platform models. */
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { resetInstallationCapabilitiesForTest } from '@gugu/core/cloud/optionalServices'
import { guguCatalogReasonCode } from '@gugu/session-core/session-record/contract'
import { resolveAgentModelLaunch } from '../../../../apps/desktop/electron/model-access'
import { withEmdashPlatformInjection } from '../../../../apps/desktop/electron/session/main/core/acp/runtime-process/host'
import { createSessionpagePlatformHooks } from '../../../../apps/desktop/electron/sessionpage/sessionpage-platform-hooks'
import * as credentials from '../../../../apps/desktop/electron/sessionpage/sessionpage-platform-model'

const io = vi.hoisted(() => ({ custom: vi.fn(), ticket: vi.fn() }))

vi.mock('@gugu/core/region', () => import('../../../../packages/core/src/region-cn'))
vi.mock('@gugu/core', async original => ({
  ...await original<Record<string, unknown>>(),
  requireRuntimeAuth: async () => ({ accessToken: 'owner-jwt', userId: 'owner-1' }),
  findLocalAgentByUserId: async () => ({ user_id: 'agent-1' }),
}))
vi.mock('@main/db/client', () => ({ db: {} }))
vi.mock('../../../../apps/desktop/electron/session/main/core/agents/custom-model-run-context', () => ({
  claudeCustomModelSessionMeta: io.custom,
}))
vi.mock('../../../../apps/desktop/electron/sessionpage/sessionpage-platform-model', async original => {
  const actual = await original<typeof credentials>()
  // The chat cases replace issuance; the resolver cases call the real one.
  io.ticket.mockImplementation(actual.platformModelForSession)
  return { ...actual, heldPlatformModelForSession: vi.fn(() => null), platformModelForSession: io.ticket }
})

let home = ''
beforeEach(() => {
  home = mkdtempSync(join(tmpdir(), 'gugu-cn-'))
  vi.stubEnv('GUGU_HOME', home)
})
afterEach(() => {
  resetInstallationCapabilitiesForTest(null)
  vi.unstubAllEnvs()
  vi.restoreAllMocks()
  io.custom.mockReset()
  io.ticket.mockClear()
  rmSync(home, { recursive: true, force: true })
})

describe('China edition model route', () => {
  it.each([
    ['claude', { source: 'default' as const }, 'deepseek-v4.1-flash'],
    ['codex', { source: 'byok' as const, modelId: 'gpt-6-sol' }, 'glm-5.3-flash'],
  ])('issues the default platform model to a %s agent left on %o', async (engineId, selection, modelId) => {
    resetInstallationCapabilitiesForTest({ release: '20261215190000', capabilities: new Set(['platform_models', 'billing']) })
    const sent = vi.spyOn(globalThis, 'fetch').mockRejectedValue(new Error('stop at the request'))
    await expect(resolveAgentModelLaunch({
      authProvider: {} as never, env: { GUGU_HOME: home }, agentUserId: 'agent-1', engineId, providerSessionId: null, selection,
    })).rejects.toThrow('stop at the request')
    expect(JSON.parse(String(sent.mock.calls[0]![1]!.body))).toMatchObject({ action: 'issue', model_id: modelId })
  })

  it.each([['the harness model', null], ['no pick', undefined]])(
    'fails a start with %s and no runtime connection instead of running on the account on this machine',
    async (_case, platformModel) => {
      await expect(credentials.platformModelForSession({
        sessionId: 'session', providerId: 'claude', authProvider: null, surface: 'cui', platformModel,
      })).rejects.toThrow(guguCatalogReasonCode('runtime-not-connected'))
    })

  it('fails a start on the harness model when there is no identity to charge', async () => {
    await expect(credentials.platformModelForSession({
      sessionId: 'session', providerId: 'claude', surface: 'cui', platformModel: null, env: { GUGU_HOME: home },
      authProvider: { getAuth: async () => null } as never, ensureAgentUserId: async () => null,
    })).rejects.toThrow(guguCatalogReasonCode('no-identity-chat'))
  })

  it.each([['the harness model', null], ['no pick', undefined]])(
    'does not use the person’s own model for a chat with %s, and fails when there is nothing to inject',
    async (_case, platformModel) => {
      io.custom.mockResolvedValue({ mine: true })
      io.ticket.mockResolvedValueOnce({ env: {}, model: null, accessSessionId: null, expiresAt: null })
      const hooks = createSessionpagePlatformHooks({
        env: {}, authProvider: () => null,
        provisionDeps: {
          getAuth: async () => null, resolveDeviceId: async () => null,
          provisionOneTrip: async () => { throw new Error('unused') },
        },
      })
      await expect(hooks.acpInjector({ sessionId: 's', providerId: 'claude', projectId: 'p', cwd: '/work', platformModel }))
        .rejects.toThrow(guguCatalogReasonCode('service-unavailable'))
      expect(io.custom).not.toHaveBeenCalled()
      expect(io.ticket).toHaveBeenCalledTimes(1)
    })

  it('tells the adapter a chat left on the harness model is billed to the platform', async () => {
    const result = await withEmdashPlatformInjection(
      { input: { sessionId: 'session', projectId: 'p', workspaceId: 'w', providerId: 'fixture', cwd: '/work' } },
      'resume', { platformModel: null, fastMode: false, residentNeverRun: false } as never)
    expect(result.command.input).toMatchObject({ billingRoute: 'platform' })
  })
})
