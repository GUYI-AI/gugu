import { chmod, mkdtemp, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { detectDeviceCapabilities } from '@gugu/core/cloud/deviceRuntime'
import { listUserExposedPlugins, pluginRegistry } from '@gugu/session-plugins/agents'
import { deviceAgentCommands } from '../../../../apps/desktop/electron/device-agent-commands'

// The phone market shows an agent as present on a device when the device publishes the agent's plugin id
// (PhoneMarketAgents compares capabilities.runtimes with agent.id), so every agent people can pick must be
// published under its own id when its executable is installed.
const detect = async (installed: readonly string[]) => {
  const folder = await mkdtemp(join(tmpdir(), 'gugu-agent-runtimes-'))
  await Promise.all(installed.map(async (command) => {
    await writeFile(join(folder, command), '#!/bin/sh\n')
    await chmod(join(folder, command), 0o755)
  }))
  const detection = detectDeviceCapabilities({
    agents: deviceAgentCommands(),
    platform: () => 'linux',
    env: { PATH: folder },
    runner: { run: async () => ({ status: 1, stdout: '', stderr: '' }), checkOutput: async () => '', sleep: async () => {} },
    pathExists: async () => false,
  })
  await detection.done
  return detection.found()
}

const binariesOf = (id: string) => pluginRegistry.get(id)!.capabilities.hostDependency.binaryNames

describe('device agent runtimes', () => {
  it('publishes an installed agent under its plugin id', async () => {
    const { runtimes } = await detect([...binariesOf('opencode'), ...binariesOf('antigravity'), ...binariesOf('claude')])
    expect([...runtimes].sort()).toEqual(['antigravity', 'claude', 'opencode'])
  })

  it('publishes every agent people can pick, and no other, when all are installed', async () => {
    const { runtimes } = await detect(pluginRegistry.getAll().flatMap((plugin) => plugin.capabilities.hostDependency.binaryNames))
    expect([...runtimes].sort()).toEqual(listUserExposedPlugins().map((plugin) => plugin.metadata.id).sort())
  })
})
