// @vitest-environment jsdom
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { useConnectionStatus } from '@renderer/features/settings/subscriptions/connection-status'
import { createReactHarness } from '../../../support/testHarness'

const reads = vi.hoisted(() => ({
  listed: vi.fn(), details: vi.fn(), plan: vi.fn(), auth: vi.fn(), targets: vi.fn(),
}))
vi.mock('@renderer/features/settings/subscriptions/listed-connections', () => ({
  useListedConnections: reads.listed, useConnectionDetails: reads.details,
}))
vi.mock('@renderer/features/settings/subscriptions/subscription-queries', () => ({ useSubscriptionPlan: reads.plan }))
vi.mock('@renderer/lib/stores/use-agent-auth-status', () => ({ useAgentAuthStatus: reads.auth }))
vi.mock('@renderer/features/settings/agents-page/agent-account', () => ({ resolveAccountTargets: reads.targets }))
vi.mock('@renderer/localization/use-session-messages', () => ({
  useSessionMessages: () => ({ translate: (key: string, values?: { message: string }) => values?.message ?? key }),
}))

const agent: Parameters<typeof useConnectionStatus>[1] = {
  id: 'codex',
  status: 'available',
  capabilities: {
    acp: { kind: 'none' }, auth: { kind: 'none' }, hostDependency: { updates: { kind: 'none' } },
    models: { kind: 'none' }, effort: { kind: 'none' }, prompt: { kind: 'none' }, sessions: { kind: 'none' },
    autoApprove: { kind: 'none' }, hooks: { kind: 'none' }, mcp: { kind: 'none' }, plugins: { kind: 'none' },
  },
}
const selected = { id: 'chosen', name: 'Selected provider account', current: true, kind: 'account' }

beforeEach(() => {
  vi.resetAllMocks()
  reads.listed.mockReturnValue({ connections: { state: 'unknown' }, form: null })
  reads.details.mockReturnValue({ state: 'unknown' })
  reads.plan.mockReturnValue({ state: 'unknown' })
  reads.auth.mockReturnValue({ auth: null })
  reads.targets.mockReturnValue([])
})

async function readStatus() {
  const harness = createReactHarness()
  let latest: ReturnType<typeof useConnectionStatus> | undefined
  function Probe() {
    latest = useConnectionStatus('machine', agent)
    return null
  }
  try {
    await harness.render(<Probe />)
    if (!latest) throw new Error('Status was not read')
    return latest
  } finally { harness.cleanup() }
}

describe('subscription connection status', () => {
  it('uses the selected managed account rather than the provider-wide account and plan', async () => {
    reads.listed.mockReturnValue({
      connections: { state: 'value', value: [{ ...selected, current: false, id: 'other' }, selected] },
      form: { vendorKey: true },
    })
    reads.details.mockReturnValue({ state: 'value', value: { plan: { payer: 'custom-endpoint' } } })
    reads.plan.mockReturnValue({ state: 'value', value: { payer: 'subscription', plan: 'Unused' } })
    reads.auth.mockReturnValue({ auth: { status: { kind: 'authenticated', account: 'CLI owner' } } })
    const result = await readStatus()
    expect(reads.details).toHaveBeenCalledWith('machine', 'codex', 'chosen')
    expect(reads.plan).toHaveBeenCalledWith('machine', 'codex', false)
    expect(result).toMatchObject({ identity: selected.name, badge: 'API', ready: true, currentConnection: selected })
  })

  it('keeps identity unread while a sign-in capable provider still has no auth reading', async () => {
    reads.targets.mockReturnValue(['cli'])
    reads.plan.mockReturnValue({ state: 'value', value: { payer: 'api-key' } })
    expect(await readStatus()).toMatchObject({ identity: null, badge: 'API', ready: true })

    reads.auth.mockReturnValue({ auth: { status: { kind: 'unauthenticated', reason: 'expired' } } })
    expect(await readStatus()).toMatchObject({ identity: 'subscriptions.connections.expired', badge: 'API' })
  })

  it('shows the plan read failure when the signed-in provider has no account name', async () => {
    reads.auth.mockReturnValue({ auth: { status: { kind: 'authenticated' } } })
    reads.plan.mockReturnValue({ state: 'error', error: new Error('Provider plan is unavailable') })
    expect(await readStatus()).toMatchObject({ identity: 'Provider plan is unavailable', badge: undefined })
  })
})
