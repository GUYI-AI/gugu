import { useEffect, useMemo, useSyncExternalStore } from 'react'
import type { DisplayIdentity } from './displayIdentity'
import { useChatSummariesSelect } from './chatSummariesBridge'
import { readIdentityDirectoryBridge } from './identityDirectoryBridge'
import { readSelfIdentityBridge } from './selfIdentityBridge'

/** One working directory of my agents in a chat: a device's path, and which of my agents work there. */
export type AgentDirectory = { readonly deviceId: string; readonly path: string; readonly agentIds: readonly string[] }

type AgentIdentity = Pick<DisplayIdentity, 'type' | 'owner_user_id' | 'device_id' | 'local_path' | 'removed_at' | 'session_archived_at'>

/**
 * A chat's directories are the working directories of my non-archived agents among its members (device_id + local_path,
 * a path only its owner reads), one per device and path. A DM with one of my agents yields that agent's.
 * An agent not read yet, or without a directory, adds none.
 */
export function myAgentDirectories(
  memberIds: readonly string[],
  identities: Readonly<Record<string, AgentIdentity | undefined>>,
  me: string | null | undefined,
): AgentDirectory[] {
  if (!me) return []
  const byKey = new Map<string, { deviceId: string; path: string; agentIds: string[] }>()
  for (const id of memberIds) {
    const agent = identities[id]
    if (agent?.type !== 'agent' || agent.owner_user_id !== me || agent.removed_at || agent.session_archived_at) continue
    if (!agent.device_id || !agent.local_path) continue
    const key = `${agent.device_id}\u0000${agent.local_path}`
    const found = byKey.get(key)
    if (found) found.agentIds.push(id)
    else byKey.set(key, { deviceId: agent.device_id, path: agent.local_path, agentIds: [id] })
  }
  // Grouped by device (in the order each device first appears), member order within one.
  const devices = [...new Set([...byKey.values()].map((dir) => dir.deviceId))]
  return [...byKey.values()].sort((a, b) => devices.indexOf(a.deviceId) - devices.indexOf(b.deviceId))
}

const NO_MEMBERS: readonly string[] = []
const noBridge = () => () => {}

/** The task page: this chat's directories (myAgentDirectories over its members, read through the shell's bridges). */
export function useChatAgentDirectories(chatId: string): AgentDirectory[] {
  const members = useChatSummariesSelect((summaries) => summaries.get(chatId)?.memberUserIds ?? NO_MEMBERS)
  const directory = readIdentityDirectoryBridge()
  const identities = useSyncExternalStore(directory?.subscribe ?? noBridge, () => directory?.getSnapshot() ?? null, () => null)
  const self = readSelfIdentityBridge()
  const me = useSyncExternalStore(self?.subscribe ?? noBridge, () => self?.getSnapshot()?.userId ?? null, () => null)
  // A member not read yet adds nothing until it is: ask for the missing ones.
  useEffect(() => {
    const missing = members.filter((id) => !identities?.[id])
    if (missing.length > 0) directory?.ensure(missing)
  }, [members, identities, directory])
  return useMemo(() => myAgentDirectories(members, identities ?? {}, me), [members, identities, me])
}
