/**
 * What my agent's 详情 shows and changes that only the shell has (the contacts list, the identity cells, its toasts).
 * The session page is a React root of its own without those contexts, so it asks here: whoever draws an agent's details
 * names the agent (`want`), the shell reads it and publishes what it is now (components/AgentDetailsHost). The pages
 * that need the shell (指令、所在的群) go through lib/session/shellSlots.
 * One object on the window, made by whichever root comes first.
 */
import { useEffect, useSyncExternalStore } from 'react'

/** Every action says its own failure; only `rename` also rejects, for the box the name is typed in. */
export interface AgentDetails {
  name: string
  bio: string
  avatar: string | null
  paused: boolean
  /** undefined: not read yet (the switch is off and cannot be pressed). */
  autoReply: boolean | undefined
  /** How many of my groups it is in; undefined while they are read. */
  groups: number | 'failed' | undefined
  setPaused: () => void
  /** false: not saved. */
  saveBio: (bio: string) => Promise<boolean>
  changePicture: (file: File) => Promise<void>
  rename: (name: string) => Promise<void>
  setAutoReply: (on: boolean) => void
  /** true once it is archived. */
  archive: () => Promise<boolean>
}

function create() {
  const counts = new Map<string, number>()
  const models = new Map<string, AgentDetails>()
  const listeners = new Set<() => void>()
  let wanted: readonly string[] = []
  const changed = () => { for (const listener of listeners) listener() }
  const count = (agentId: string, by: 1 | -1) => {
    const next = (counts.get(agentId) ?? 0) + by
    if (next) counts.set(agentId, next)
    else counts.delete(agentId)
    if (next === 0 || (next === 1 && by === 1)) { wanted = [...counts.keys()]; changed() }
  }
  return {
    want: (agentId: string) => { count(agentId, 1); return () => count(agentId, -1) },
    wanted: () => wanted,
    publish: (agentId: string, details: AgentDetails | undefined) => {
      if (models.get(agentId) === details) return
      if (details) models.set(agentId, details)
      else models.delete(agentId)
      changed()
    },
    read: (agentId: string) => models.get(agentId),
    subscribe: (listener: () => void) => { listeners.add(listener); return () => { listeners.delete(listener) } },
  }
}

const KEY = '__GUGU_AGENT_DETAILS__' as const

export function agentDetailsBridge(): ReturnType<typeof create> {
  const target = window as Window & { [KEY]?: ReturnType<typeof create> }
  return target[KEY] ??= create()
}

/** My agent as its details draw it; undefined for no agent of mine, or until the shell has read it. */
export function useAgentDetails(agentId: string | null | undefined): AgentDetails | undefined {
  const bridge = agentDetailsBridge()
  useEffect(() => (agentId ? bridge.want(agentId) : undefined), [bridge, agentId])
  return useSyncExternalStore(bridge.subscribe, () => (agentId ? bridge.read(agentId) : undefined))
}
