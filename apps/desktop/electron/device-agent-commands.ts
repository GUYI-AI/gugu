import type { DeviceAgentCommand } from '@gugu/core'
import { pluginRegistry } from '@gugu/session-plugins/agents'

/** Every agent in the plugin table, published by its plugin id when one of its declared executables is on PATH. */
export function deviceAgentCommands(): DeviceAgentCommand[] {
  return pluginRegistry.getAll().map((plugin) => ({
    id: plugin.metadata.id,
    commands: plugin.capabilities.hostDependency.binaryNames,
  }))
}
