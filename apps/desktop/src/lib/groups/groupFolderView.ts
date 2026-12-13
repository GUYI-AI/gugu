import { deviceMachines, orderMachineList, type DeviceMachine } from '@gugu/core/shared/deviceMachines'
import type { Device, GroupAgentItem } from '@gugu/core/shared/types/chat'
import { hasProfile, type ContactUser } from '@gugu/core/shared/types/contacts'
import { basenameFromAnyPath } from '@shared/path-name'
import type { GroupMount } from './groupMounts'

export function groupFolderMachines(devices: readonly Device[], localId: string | null) {
  const machines = deviceMachines(devices)
  const byEndpoint = new Map<string, DeviceMachine>()
  for (const machine of machines) {
    for (const endpoint of machine.configurations) byEndpoint.set(endpoint.device_id, machine)
  }
  const localMachine = localId ? byEndpoint.get(localId) : undefined
  return {
    keyOf: (id: string) => byEndpoint.get(id)?.key ?? id,
    endpoint: (id: string) => byEndpoint.get(id),
    isLocal: (id: string) => id === localId || (localMachine !== undefined && byEndpoint.get(id) === localMachine),
  }
}

type Machines = ReturnType<typeof groupFolderMachines>
type FolderGroup = { key: string; label: string; local: boolean; online: boolean; offline: boolean; folders: GroupMount[] }

export function folderName(path: string): string {
  return basenameFromAnyPath(path) || path
}

export function folderPath(path: string, home: string | undefined): string {
  if (!home) return path
  const windows = /^[a-z]:[/\\]|^\\\\/i.test(home)
  const comparable = (value: string) => windows ? value.replaceAll('\\', '/').toLowerCase() : value
  const base = home.replace(windows ? /[/\\]+$/ : /\/+$/, '')
  const suffix = comparable(path).slice(base.length)
  return comparable(path).startsWith(comparable(base)) && (!suffix || suffix.startsWith('/'))
    ? '~' + path.slice(base.length)
    : path
}

export function groupFolders(mounts: readonly GroupMount[], machines: Machines, locale: string, localLabel: string): FolderGroup[] {
  const groups = new Map<string, FolderGroup>()
  for (const mount of mounts) {
    const key = machines.keyOf(mount.deviceId)
    let group = groups.get(key)
    if (!group) {
      const machine = machines.endpoint(mount.deviceId)
      const local = machines.isLocal(mount.deviceId)
      group = { key, local, label: local ? localLabel : machine?.device.label ?? mount.deviceId, online: local || machine?.device.is_online === true, offline: !local && machine?.device.is_online === false, folders: [] }
      groups.set(key, group)
    }
    group.folders.push(mount)
  }
  for (const group of groups.values()) {
    group.folders.sort((a, b) => folderName(a.path).localeCompare(folderName(b.path), locale) || a.path.localeCompare(b.path, locale))
  }
  return orderMachineList([...groups.values()], group => ({ local: group.local, label: group.label, id: group.key }), locale)
}

export function countGroupFolderAgents(contacts: readonly ContactUser[], members: readonly Pick<GroupAgentItem, 'id'>[],
  ownerId: string | null, machines: Machines) {
  const memberIds = new Set(members.map(member => member.id))
  const counts = new Map<string, Map<string, number>>()
  for (const agent of contacts) {
    if (!ownerId || agent.owner_user_id !== ownerId || agent.type !== 'agent' || !memberIds.has(agent.id) || !hasProfile(agent) || !agent.device_id || !agent.project_path) continue
    const key = machines.keyOf(agent.device_id)
    let byPath = counts.get(key)
    if (!byPath) counts.set(key, byPath = new Map())
    byPath.set(agent.project_path, (byPath.get(agent.project_path) ?? 0) + 1)
  }
  return (machine: string, path: string) => counts.get(machine)?.get(path) ?? 0
}
