import { expect, it, vi } from 'vitest'
import type { GuguMcpContext } from '../../../../apps/desktop/electron/acp-engine-utils'
import type { LocalPasswordVault } from '../../../../apps/desktop/electron/password-vault/service'
import { BetaPasswordLogin } from '../../../../apps/desktop/electron/password-vault/beta-login'

const fixture = vi.hoisted(() => ({ review: vi.fn(), showRequest: vi.fn() }))
vi.mock('../../../../apps/desktop/electron/sessionpage/host-api/password-vault-log', () => ({ log: {} }))
vi.mock('../../../../apps/desktop/electron/sessionpage/host-api/password-vault', () => ({
  browserWebContentsRegistry: {
    browsersOfSession: () => [{ browserId: 'browser', webContents: { getURL: () => 'https://login.example.com/form' } }],
    registeredPartitions: new Set(['test']),
    isRegisteredForSession: () => true,
  },
}))
vi.mock('../../../../apps/desktop/electron/mcp/password-native-identity', () => ({
  passwordNativeMcpIdentity: () => ({ ownerId: 'owner', sessionId: 'session', subjectId: 'agent' }),
}))
vi.mock('../../../../apps/desktop/electron/password-vault/credential/vault-agent-page-fill', () => ({
  AgentPageFill: class { review = fixture.review },
}))
vi.mock('../../../../apps/desktop/electron/password-vault/credential/credential-execution', () => ({
  createCredentialExecution: () => ({
    request: async () => ({ requestId: 'request', useId: 'use', requestExpiresAt: Date.now() + 60_000 }),
  }),
}))
vi.mock('../../../../apps/desktop/electron/password-vault/beta-messages', () => ({ openPasswordRequest: fixture.showRequest }))

it.each([
  { subjects: ['agent'], hidden: true, remember: 'auto' },
  { subjects: ['agent'], hidden: false, remember: 'keep' },
  { subjects: [], hidden: true, remember: 'keep' },
])('keeps the approval card choices for $subjects, hidden=$hidden', async ({ subjects, hidden, remember }) => {
  fixture.showRequest.mockClear()
  fixture.review.mockResolvedValue({ documentId: 'doc', frameId: 'frame', labels: ['Password'], passwordInputs: [hidden] })
  const signal = new AbortController().signal
  const changed = vi.fn()
  type LoginHost = ConstructorParameters<typeof BetaPasswordLogin>[0]
  const login = new BetaPasswordLogin({
    ownerId: 'owner', deviceId: 'desktop', signal, changed,
    access: { createPermission: vi.fn() } as unknown as LoginHost['access'],
    assertCurrent() {}, denied: () => false, subjects: () => subjects,
    describe: () => ({ agentName: 'Agent', sessionTitle: 'Session' }),
    deliver: vi.fn(), remember: vi.fn(),
  })
  login.bindVault({
    prepareInstallationIdentity: async () => ({
      value: { status: 'persisted', installationId: 'install' }, assertCurrent() {},
    }),
    state: () => ({ epoch: 'epoch' }),
  } as unknown as LocalPasswordVault)

  expect(await login.request({} as GuguMcpContext, signal, undefined, {
    url: 'https://login.example.com/form', fill: [{ field: 'password', into: '#password' }],
  })).toEqual({ requestId: 'request', status: 'pending' })
  const view = fixture.showRequest.mock.calls[0]![0]
  expect(view).toMatchObject({
    remember, fills: [{ input: 'Password', source: 'missing', secret: true }],
  })
  if (hidden) {
    expect(view).not.toHaveProperty('exposed')
    expect(view.fills[0]).not.toHaveProperty('plain')
  } else {
    expect(view.exposed).toEqual(['密码'])
    expect(view.fills[0].plain).toBe(true)
  }
  expect(changed).toHaveBeenCalledTimes(1)
})
