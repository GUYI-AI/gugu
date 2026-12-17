import { describe, expect, it } from 'vitest'
import { detectDeviceCapabilities } from '@gugu/core/cloud/deviceRuntime'

describe('device runtime names', () => {
  // The phone market marks an agent as present when a device publishes the agent's plugin id
  // (PhoneMarketAgents compares capabilities.runtimes with agent.id), so the Claude CLI is published as 'claude'.
  it('publishes the Claude CLI under its plugin id', async () => {
    const capabilities = await detectDeviceCapabilities({
      platform: () => 'linux',
      env: {},
      commandExists: (command) => command === 'claude' || command === 'codex',
      commandSucceeds: () => false,
      pathExists: () => false,
    })
    expect(capabilities.runtimes).toEqual(['claude', 'codex'])
  })
})
