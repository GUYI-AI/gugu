import { expect, it, vi } from 'vitest'
import { page } from 'vitest/browser'
import { PhoneMarketAgents } from '@/mobile/market/PhoneMarketAgents'
import type { Device } from '@gugu/core/shared/types/chat'
import type { AgentPayload, Installation } from '@shared/core/agents/agent-payload'
import { createReactHarness, renderWithAppProviders } from '../../../../../../../tests/support/testHarness'
import { until } from '../../../../../../../tests/support/awaitCondition'
import '@renderer/index.css'
import '@/styles/tokens.css'
import '@/mobile/phone-shell.css'
import '@/mobile/phone-look.css'

const copy = (version: string, latestVersion: string): Installation => ({
  id: '/usr/local/bin/agent', realpath: '/usr/local/bin/agent', pathEntry: '/usr/local/bin/agent',
  isActive: true, manageable: false, provenance: { kind: 'homebrew', confidence: 'confirmed' },
  status: 'available', version, latestVersion, updateAvailable: version !== latestVersion,
})
const agent = (id: string, name: string, installed: Installation): AgentPayload => ({
  id, name, description: '', publisher: 'OpenAI', status: 'available', reading: 'installed',
  command: installed.realpath, version: installed.version, latestVersion: installed.latestVersion,
  updateAvailable: installed.updateAvailable, installations: [installed], used: { kind: 'auto' }, usedId: installed.id,
  installOptions: [], capabilities: { hostDependency: { updates: { kind: 'none' }, uninstall: { kind: 'none' } } },
}) as unknown as AgentPayload

// The computer answers over the phone pipe; the list, its reading and the rows are the product's.
vi.mock('@/components/session-watch/sessionpage-rpc', async original => ({
  ...await original<object>(),
  phoneLibraryTransport: () => ({
    rpc: new Proxy({}, {
      get: (_, group) => group === 'agents'
        ? new Proxy({}, { get: (_, verb) => async () => verb === 'listManagement' ? [
          agent('codex', 'Codex', copy('0.162.0', '0.173.0')),
          agent('claude', 'Claude Code', copy('2.1.0', '2.1.0')),
        ] : verb === 'listIcons' ? {} : null })
        : new Proxy({}, { get: () => async () => null }),
    }),
    onEvent: () => () => {},
  }),
}))

const computer = {
  device_id: 'computer-1', label: 'Office', hostname: 'office', is_online: true, last_seen_at: new Date().toISOString(),
  capabilities: { runtimes: ['codex', 'claude'], host_kind: 'desktop' },
} as unknown as Device

it('marks an installed agent with a newer version instead of calling it installed', async () => {
  const harness = createReactHarness()
  try {
    await page.viewport(375, 700)
    await renderWithAppProviders(harness, <PhoneMarketAgents device={computer} targets={[computer]} installed />)
    const status = (id: string) => document.querySelector(`[data-testid="phone-market-agent-${id}"] .phone-market-status`)?.textContent
    await until('both installed agents are listed', () => !!status('codex') && !!status('claude'))
    expect([status('codex'), status('claude')]).toEqual(['New version available', 'Installed'])
  } finally {
    await harness.cleanup()
  }
})
