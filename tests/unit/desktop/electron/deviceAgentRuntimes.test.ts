import { describe, expect, it } from 'vitest'
import { detectDeviceCapabilities } from '@gugu/core/cloud/deviceRuntime'
import { pluginRegistry } from '@gugu/session-plugins/agents'
import { deviceAgentCommands } from '../../../../apps/desktop/electron/device-agent-commands'

// The phone market shows an agent as present on a device when the device publishes the agent's plugin id
// (PhoneMarketAgents compares capabilities.runtimes with agent.id), so every agent in the plugin table must be
// published under its own id when its executable is installed.
const detect = (installed: ReadonlySet<string>) => detectDeviceCapabilities({
  agents: deviceAgentCommands(),
  platform: () => 'linux',
  env: {},
  commandExists: (command) => installed.has(command),
  commandSucceeds: () => false,
  pathExists: () => false,
})

const binariesOf = (id: string) => pluginRegistry.getAll().find((plugin) => plugin.metadata.id === id)!.capabilities.hostDependency.binaryNames

describe('device agent runtimes', () => {
  it('publishes an installed agent under its plugin id', async () => {
    const { runtimes } = await detect(new Set([...binariesOf('gemini'), ...binariesOf('opencode'), ...binariesOf('claude')]))
    expect(runtimes).toEqual(expect.arrayContaining(['gemini', 'opencode', 'claude']))
    expect(runtimes).not.toContain('claude-code')
    expect(runtimes).not.toContain('codex')
  })

  it('publishes every agent of the plugin table when all are installed', async () => {
    const all = pluginRegistry.getAll()
    const { runtimes } = await detect(new Set(all.flatMap((plugin) => plugin.capabilities.hostDependency.binaryNames)))
    expect([...runtimes].sort()).toEqual(all.map((plugin) => plugin.metadata.id).sort())
  })
})
