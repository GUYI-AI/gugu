import { openShellSettings } from '@renderer/lib/open-shell-settings'
import { getAgentConfigRuntimeClient } from '@renderer/lib/agent-config/runtime-client'
import { errorText } from './subscription-queries'
import { settingsDeviceStore } from '@renderer/features/remote-hosts/device-scope-store'
import { ofMachine, replica } from '@/lib/replica'

export function openAgentHomeImportPage(machine: string | null) {
  settingsDeviceStore.select(machine ?? 'local')
  openShellSettings('data-import')
}

/**
 * A machine's configuration homes. `unimportedOnly`: just the ones nothing was ever imported from, without reading what
 * the imported ones hold.
 */
export async function scanMachineAgentHomes(machine: string | null, unimportedOnly = false) {
  // Every provider this app registers, regardless of installation or availability in the new-task picker: an imported
  // home is not lost when its CLI is removed. The ids come from this computer's table (`agentIcons`, read once over
  // IPC): the same registry, ❌ another machine's table, which carries every icon (~150 KB) for its keys and was read
  // over the link as each machine connected. A machine skips ids it does not register.
  const { agentIcons } = await import('@renderer/lib/stores/agent-replicas')
  const providers = await agentIcons.fetch(null)
  const client = await getAgentConfigRuntimeClient(machine)
  const result = await client.scanAgentHomes({ providerIds: Object.keys(providers), ...(unimportedOnly ? { unimportedOnly } : {}) })
  if (!result.success) throw new Error(errorText(result.error))
  return result.data.filter(home => home.sourceReadable)
}

/** Persistent inventory, including imported homes whose CLI may no longer be installed. */
export const agentConfigImportHomes = replica({
  name: 'agentConfigImportHomes', ...ofMachine,
  read: (_device: string, machine: string | null = null) => scanMachineAgentHomes(machine),
})

export async function readAgentHomeDiff(providerId: string, machine: string | null) {
  const client = await getAgentConfigRuntimeClient(machine)
  const result = await client.diffAgentHome({ providerId })
  if (!result.success) throw new Error(errorText(result.error))
  return result.data
}

async function readAgentHome(providerId: string, machine: string | null) {
  const client = await getAgentConfigRuntimeClient(machine)
  const result = await client.scanAgentHomes({ providerIds: [providerId] })
  if (!result.success) throw new Error(errorText(result.error))
  return result.data[0] ?? null
}

/** A provider's configuration home on a machine (null = this one): read by the data-import page. */
export const agentHome = replica({
  name: 'agentHome',
  ...ofMachine,
  read: (_device: string, machine: string | null, providerId: string) => readAgentHome(providerId, machine),
  // While the home is being prepared for a move, it is read every second until it says it is done.
  refreshEvery: (home) => (home?.migrationPreparation ? 1000 : false),
})
