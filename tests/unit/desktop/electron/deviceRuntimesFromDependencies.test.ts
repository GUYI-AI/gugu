// GUYI-AI/gugu-dev#2902: the agents a computer publishes (`capabilities.runtimes`) are what its dependency manager found, not a
// look of the device's own. The phone market marks an agent of the library 已有 when a computer's row lists its id
// (PhoneMarketAgents.tsx), so the list must be the library's own ids, as installed as the library shows them.
import { afterEach, describe, expect, it, vi } from 'vitest'

vi.mock(
  '../../../../apps/desktop/electron/session/main/core/settings/provider-settings-service',
  () => ({ providerOverrideSettings: { getItemWithMeta: async () => ({ value: {}, defaults: {}, overrides: {} }) } }),
)
const versions = vi.hoisted(() => ({ cleaned: [] as string[] }))
vi.mock('../../../../apps/desktop/electron/session/main/core/dependencies/managed-agent-versions', async (original) => ({
  ...await original<object>(),
  launchMayRemoveUnregistered: async () => false,
  cleanupOldManagedAgentVersions: async (target: { binary: string }) => { versions.cleaned.push(target.binary) },
}))

const dependencies = await import('../../../../apps/desktop/electron/session/main/core/dependencies/dependency-managers')
const { buildManagementAgentPayloads } = await import('../../../../apps/desktop/electron/session/main/core/agents/agent-payload-builder')
const { isInstalledAgent } = await import('../../../../apps/desktop/src/session/renderer/features/settings/agents-page/agent-order')

const manager = dependencies.localDependencyManager
type State = NonNullable<ReturnType<typeof manager.get>>

afterEach(() => {
  vi.restoreAllMocks()
})

describe('the agents a computer publishes come from its dependency manager', () => {
  it('lists none until the first look has finished, then the library agents it found installed, by their ids', async () => {
    const library = (await buildManagementAgentPayloads('windows', undefined)).map(({ id }) => id)
    expect(library.length).toBeGreaterThan(2)
    const installed = new Set([library[0], library[2]])
    const states = new Map<string, State>()
    let finish!: () => void
    vi.spyOn(manager, 'get').mockImplementation((id) => states.get(id))
    vi.spyOn(manager, 'probeAll').mockImplementation(() => new Promise<void>((resolve) => {
      finish = () => {
        for (const id of library) {
          states.set(id, { id, category: 'agent', status: installed.has(id) ? 'available' : 'missing', version: null, path: null, checkedAt: 0 } as State)
        }
        resolve()
      }
    }))

    const probed = dependencies.ensureAgentDependenciesProbed(manager)
    // Clearing old versions starts programs too: it lets the first look go ahead.
    const cleanup = dependencies.cleanupOldManagedAgentVersionsAtLaunch()
    await new Promise((resolve) => setTimeout(resolve, 20))
    expect(dependencies.installedOfferedAgents()).toBeNull()
    expect(versions.cleaned).toEqual([])

    finish()
    await probed
    await dependencies.offeredAgentsInventoried
    const runtimes = dependencies.installedOfferedAgents()
    await cleanup
    expect(versions.cleaned).toContain('claude')

    // The phone market's mark for each library agent, against this computer's row, is the library's own reading here.
    const shown = await buildManagementAgentPayloads('windows', manager)
    expect(shown.map((agent) => [agent.id, runtimes?.includes(agent.id)]))
      .toEqual(shown.map((agent) => [agent.id, isInstalledAgent(agent)]))
    expect(runtimes).toEqual(library.filter((id) => installed.has(id)))
  })
})
