// @vitest-environment jsdom
import { act } from 'react'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { AgentHomeRow } from '@renderer/features/settings/subscriptions/AgentHomeRow'
import type { AgentHomeScan } from '@gugu/session-core/workspace-server/agent-config'
import { queryClient } from '@/lib/replica'
import { i18n } from '@/i18n'
import { clickElement, createReactHarness } from '../../../support/testHarness'

const { read, open } = vi.hoisted(() => ({
  read: vi.fn<() => Promise<AgentHomeScan | null>>(),
  open: vi.fn<(providerId: string, machine: string | null) => Promise<boolean>>(),
}))
vi.mock('@renderer/features/settings/subscriptions/ensure-agent-home', async () => {
  const { replica } = await import('@/lib/replica')
  return { agentHome: replica({ name: 'characterizeAgentHomeRow', scope: 'device', read }), openAgentHomeImport: open }
})

const home: AgentHomeScan = {
  providerId: 'codex',
  name: 'Codex',
  userRoot: '/example/home',
  sourceReadable: true,
  importedAt: '2026-11-30T12:00:00Z',
  needsImport: false,
  sourceUpdated: true,
  migration: false,
  groups: [],
  issues: [],
  mcpSecrets: [],
  projectMcpCount: 0,
}

let harness: ReturnType<typeof createReactHarness>
beforeEach(() => {
  queryClient.clear()
  vi.resetAllMocks()
  harness = createReactHarness()
})
afterEach(() => { harness.cleanup(); queryClient.clear() })
const action = () => harness.container.querySelector<HTMLButtonElement>('[data-testid="agent-home-reimport-codex"]')
const settled = (check: () => void) => vi.waitFor(async () => { await act(async () => {}); check() })

it('does not show an import action for an unreadable source', async () => {
  read.mockResolvedValue({ ...home, importedAt: null, needsImport: true, sourceReadable: false })
  await harness.render(<AgentHomeRow providerId="codex" machine="device-a" />)
  await settled(() => expect(harness.container.textContent).toContain(i18n.t('main:agentHome.sourceUnavailable')))
  expect(action()).toBeNull()
})

it('shows preparation status and keeps reimport disabled while migration is preparing', async () => {
  read.mockResolvedValue({ ...home, migrationPreparation: { phase: 'copying', startedAt: Date.now(), attempt: 1 } })
  await harness.render(<AgentHomeRow providerId="codex" machine="device-b" />)
  await settled(() => expect(harness.container.querySelector('[role="status"]')).not.toBeNull())
  expect(action()?.disabled).toBe(true)
  await clickElement(action()!)
  expect(open).not.toHaveBeenCalled()
})

it('refreshes the same home only after a successful reimport', async () => {
  read.mockResolvedValue(home)
  const pending = Promise.withResolvers<boolean>()
  open.mockReturnValueOnce(pending.promise)
  await harness.render(<AgentHomeRow providerId="codex" machine="device-c" />)
  await settled(() => expect(action()?.disabled).toBe(false))
  const initialReads = read.mock.calls.length
  await clickElement(action()!)
  expect(open).toHaveBeenCalledExactlyOnceWith('codex', 'device-c')
  expect(action()?.disabled).toBe(true)
  expect(read).toHaveBeenCalledTimes(initialReads)
  await act(async () => pending.resolve(true))
  await settled(() => expect(read).toHaveBeenCalledTimes(initialReads + 1))
  expect(action()?.disabled).toBe(false)
})
