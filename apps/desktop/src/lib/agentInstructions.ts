import { useMemo } from 'react'
import { useDevicesStore } from '../store/devicesContext'
import type { ContactWithProfile } from '@gugu/core/shared/types/contacts'
import { rpcOn } from '@renderer/lib/ipc'
import { machineRpc } from '../components/session-watch/sessionpage-rpc'
import { platform } from '../platform'
import { isKnownPhone } from '../hooks/useKnownPhoneAgent'
import { replica } from './replica'
import { dataClient } from './supabase'
import { SessionpageRpcError } from './sessionpageRpc'
import { rendererLogger } from './log'

const log = rendererLogger('agent-instructions')

/**
 * @@@agent-instructions — what an agent's owner writes for it in its settings. They live in a file on the machine the agent
 * runs on (`@gugu/core/local/agent/agentInstructions`), read and written here through that machine's RPC: on it, its
 * own; elsewhere (another computer, the phone), the device line. An offline machine cannot be read or written. A write
 * names the hash it was edited from: one made elsewhere in between refuses it, and the person chooses which text stays.
 */
export type AgentMachine = { deviceId: string; here: boolean; online: boolean }

/** The machine the agent runs on, as this device's directory knows it; null: it has none (or it is not listed yet). */
export function useAgentMachine(agent: ContactWithProfile): AgentMachine | null {
  const { devices } = useDevicesStore()
  const device = devices.find((one) => one.device_id === agent.device_id)
  const deviceId = device?.device_id ?? null, here = device?.is_current_device === true, online = here || device?.is_online !== false
  return useMemo(() => deviceId ? { deviceId, here, online } : null, [deviceId, here, online])
}

export function machineHost(deviceId: string, here: boolean) {
  // A phone has no main process to ask: its own agents are asked over the same line as any machine's.
  if (platform.kind !== 'electron') return machineRpc(deviceId)
  // Nor does a phone answer a computer's link: its task host takes the question.
  return isKnownPhone(deviceId) ? machineRpc(deviceId, false, true) : rpcOn(here ? null : deviceId)
}

/** The machine's line is down: said as offline, not as a failure. */
export const isUnreachable = (error: unknown) => error instanceof SessionpageRpcError && error.code === 'unreachable'

export type AgentInstructions = { text: string; hash: string; inEffect: boolean }

export const agentInstructions = replica({
  name: 'agentInstructions.local',
  scope: 'account',
  networkMode: 'always',
  read: (_owner, deviceId: string, here: boolean, agentId: string): Promise<AgentInstructions> =>
    machineHost(deviceId, here).agents.readInstructions(agentId),
  // While the page is open: saved and not yet given to a session (its machine knows when), or saved from another device
  // meanwhile. Nothing pushes either here.
  refreshEvery: 5_000,
})

export type SaveResult = { ok: true; rev: string } | { ok: false; why: 'conflict' | 'failed' }

export async function saveAgentInstructions(machine: AgentMachine, agentId: string, text: string, from: string): Promise<SaveResult> {
  try {
    const result = await machineHost(machine.deviceId, machine.here).agents.writeInstructions(agentId, text, from)
    if (!result.ok) return { ok: false, why: 'conflict' }
    agentInstructions.set([machine.deviceId, machine.here, agentId], { text, hash: result.hash, inEffect: false })
    return { ok: true, rev: result.hash }
  } catch (error) {
    log.warn({ agentId, deviceId: machine.deviceId, error: String(error) }, 'agent instructions: save failed')
    return { ok: false, why: 'failed' }
  }
}

/** The expert the agent carries, with the body its sessions are given (only its owner reads it); null: none. */
export type CarriedExpert = { name: string; text: string }

export const carriedExpert = replica({
  name: 'carriedExpert',
  scope: 'account',
  networkRead: async ({ signal }, _owner, agentId: string): Promise<CarriedExpert | null> => {
    const identity = dataClient.schema('identity')
    const carried = await identity.rpc('agent_expert_as', { p_as_user_id: agentId }).abortSignal(signal)
    if (carried.error) throw carried.error
    const row = (carried.data as { expert_id: string; team_id: string | null }[])[0]
    if (!row) return null
    const ids = [row.expert_id, row.team_id].filter((id): id is string => !!id)
    const experts = await identity.rpc('experts_as', { p_as_user_id: agentId, p_ids: ids, p_kind: null }).abortSignal(signal)
    if (experts.error) throw experts.error
    const rows = experts.data as { id: string; name: string; body: string; team_lead_id: string | null }[]
    const expert = rows.find((one) => one.id === row.expert_id)
    if (!expert) throw new Error(`expert ${row.expert_id} is not readable`)
    // As its sessions are told (gugu-im-server expertBlock): a team's lead also reads the team's body.
    const team = row.team_id ? rows.find((one) => one.id === row.team_id) : undefined
    const text = team && team.team_lead_id === expert.id ? `${expert.body.trim()}\n\n${team.body.trim()}` : expert.body.trim()
    return { name: expert.name, text }
  },
})
