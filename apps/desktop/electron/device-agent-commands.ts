import type { DeviceAgentCommand } from '@gugu/core'
import { listPlugins } from './sessionpage/host-api/agents'

/**
 * Every agent people can pick, published by its plugin id when one of its declared executables is on PATH. The list is the
 * one the agent library and the phone market show (`listPlugins`), so an agent they list is never missing here.
 */
export function deviceAgentCommands(): DeviceAgentCommand[] {
  return listPlugins().map((plugin) => ({
    id: plugin.metadata.id,
    commands: plugin.capabilities.hostDependency.binaryNames,
  }))
}
