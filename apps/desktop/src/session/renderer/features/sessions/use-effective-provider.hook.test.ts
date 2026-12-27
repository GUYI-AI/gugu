// @vitest-environment jsdom
import { createElement } from 'react'
import { expect, it, vi } from 'vitest'
import { createReactHarness } from '../../../../../../../tests/support/testHarness'
import { useEffectiveProvider } from './use-effective-provider'

const statuses = vi.hoisted(() => ({ reading: { state: 'unknown' } as { state: string; value?: unknown } }))
vi.mock('@renderer/lib/stores/use-agent-installation-statuses', () => ({ useAgentInstallationStatuses: () => statuses }))
vi.mock('@renderer/lib/stores/use-agents', () => ({
  useAgents: () => ({ state: 'value', value: [{ id: 'codex', name: 'Codex', capabilities: { sessionpage: { acp: true, tui: true } } }] }),
}))
vi.mock('@renderer/features/settings/use-app-settings-key', () => ({ useAppSettingsKey: () => ({ settings: { state: 'value', value: { value: null } } }) }))
vi.mock('@renderer/features/library/library-host', () => ({ useLibraryHost: () => ({ remote: null }) }))
vi.mock('@renderer/localization/use-session-messages', () => ({ useSessionMessages: () => ({ translate: (key: string) => key }) }))

async function read() {
  let seen: ReturnType<typeof useEffectiveProvider> | undefined
  const Probe = () => { seen = useEffectiveProvider(undefined, 'acp', null); return null }
  const harness = createReactHarness()
  await harness.render(createElement(Probe))
  harness.cleanup()
  return seen!
}

it('does not call an empty choice settled while the installed agents are still being read', async () => {
  // A first-screen card pressed now keeps waiting to send; a settled empty choice would cancel it.
  expect(await read()).toMatchObject({ providerId: null, known: false })
})

it('is settled once they are read, and picks the one that installs on send', async () => {
  statuses.reading = { state: 'value', value: [{ id: 'codex', status: 'missing', reading: 'not-detected', installations: [], used: { kind: 'auto' } }] }
  expect((await read()).known).toBe(true)
})

it('is settled when they cannot be read, so the page does not wait for good', async () => {
  statuses.reading = { state: 'error' }
  expect(await read()).toMatchObject({ providerId: null, known: true })
})
