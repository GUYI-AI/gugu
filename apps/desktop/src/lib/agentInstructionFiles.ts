import { useMemo } from 'react'
import type { ContactWithProfile } from '@gugu/core/shared/types/contacts'
import { replica, retryOf, useReplica } from './replica'
import { isUnreachable, machineHost, useAgentMachine, type SaveResult } from './agentInstructions'
import type { Doc } from '../components/agentsettings/instructionsNav'
import { rendererLogger } from './log'

const log = rendererLogger('agent-instruction-files')

/** One instruction file the agent's engine reads by itself, on the machine it runs on. */
export type InstructionFile = { id: string; name: string; folder: string; path: string; text: string; peers: number }

export type InstructionFiles =
  /** none: the agent has no machine, or its machine does not have it. */
  | { state: 'loading' | 'offline' | 'none' }
  | { state: 'unknown'; engine: string }
  | { state: 'failed'; retry: () => void }
  | { state: 'ready'; project: InstructionFile[]; sub: InstructionFile[]; global: InstructionFile[]; find: (id: string) => InstructionFile | null; doc: (id: string) => Doc | null }

type Read = Omit<InstructionFile, 'id' | 'peers'> & { rev: string }
type Answer = { state: 'ready'; project: Read[]; global: Read[] } | { state: 'unknown'; engine: string } | { state: 'none' }

/** What the machine answers (`agents.instructionFiles`): read each time the page shows it, never kept across restarts. */
const instructionFiles = replica({
  name: 'agentInstructionFiles',
  scope: 'account',
  networkMode: 'always',
  read: async (_owner, deviceId: string, here: boolean, agentId: string): Promise<Answer> =>
    machineHost(deviceId, here).agents.instructionFiles(agentId),
})

/**
 * The files the agent's engine also reads, on the machine it runs on: in the folder its session works in (decision 6;
 * the machine's roster names it, and its engine) and in the engine's home. Offline machine: said, not read. Subfolder
 * files are not listed: no engine declares them, and nothing here guesses them.
 */
export function useInstructionFiles(agent: ContactWithProfile): InstructionFiles {
  const machine = useAgentMachine(agent)
  const reading = useReplica(instructionFiles, machine?.online ? [machine.deviceId, machine.here, agent.id] : null)
  return useMemo((): InstructionFiles => {
    if (!agent.device_id) return { state: 'none' }
    if (!machine) return { state: 'loading' }
    if (!machine.online) return { state: 'offline' }
    if (reading.state === 'unknown') return { state: 'loading' }
    if (reading.state === 'error' && isUnreachable(reading.error)) return { state: 'offline' }
    if (reading.state === 'error') return { state: 'failed', retry: retryOf(reading) ?? (() => {}) }
    const answer = reading.value
    if (answer.state !== 'ready') return answer
    const label = (scope: string) => (file: Read): InstructionFile => ({ ...file, id: `${scope}:${file.path}`, peers: 0 })
    const project = answer.project.map(label('project'))
    const global = answer.global.map(label('global'))
    const all = [...project, ...global]
    const args = [machine.deviceId, machine.here, agent.id] as const
    // A project's file is edited where it is; the engine's home ones are only read (decision 4).
    const doc = (id: string) => project.some((file) => file.id === id) ? fileDoc(args, id.slice('project:'.length)) : null
    return { state: 'ready', project, sub: [], global, find: (id) => all.find((file) => file.id === id) ?? null, doc }
  }, [agent.device_id, agent.id, machine, reading])
}

/** One project file as an editable document: read from the listing, written back where it is with the hash it was read at. */
function fileDoc(args: readonly [deviceId: string, here: boolean, agentId: string], path: string): Doc {
  const [deviceId, here, agentId] = args
  const ready = () => { const value = instructionFiles.peekValue(...args); return value?.state === 'ready' ? value : null }
  const now = () => ready()?.project.find((file) => file.path === path)
  return {
    read: () => ({ text: now()?.text ?? '', rev: now()?.rev ?? '' }),
    reload: async () => { await instructionFiles.reread(...args) },
    save: async (text, from): Promise<SaveResult> => {
      try {
        const result = await machineHost(deviceId, here).agents.writeInstructionFile(agentId, path, text, from)
        if (!result.ok) return { ok: false, why: 'conflict' }
        const value = ready()
        if (value) instructionFiles.set([...args], { ...value, project: value.project.map((file) => file.path === path ? { ...file, text, rev: result.rev } : file) })
        return { ok: true, rev: result.rev }
      } catch (error) {
        log.warn({ deviceId, path, error: String(error) }, 'instruction file: save failed')
        return { ok: false, why: 'failed' }
      }
    },
  }
}
