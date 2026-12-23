import type { MigrationBlocker, MigrationBlockers } from './accountMigration'

export type MigrationStopTarget = MigrationBlocker & { agent_id: string; device_id: string }
export type MigrationStopResult = { target: MigrationStopTarget; stopped: boolean }

/** The migration prepare step stops local live work; remote work and unfinished
 * settlement must clear before that step can begin. Unknown hosts fail closed. */
export function migrationRemainingBlockers(reading: MigrationBlockers, localDeviceId: string | null): MigrationBlocker[] {
  return reading.tickets.filter(ticket => ticket.state === 'settling' || !localDeviceId || ticket.device_id !== localDeviceId)
}

/** Only live tickets mapped by the server to this human's other computers.
 * An unidentifiable local host cannot classify any device as remote. */
export function migrationStopTargets(reading: MigrationBlockers, localDeviceId: string | null): MigrationStopTarget[] {
  if (!localDeviceId) return []
  const targets = new Map<string, MigrationStopTarget>()
  for (const ticket of reading.tickets) {
    if (ticket.state !== 'active' || !ticket.agent_id || !ticket.device_id || ticket.device_id === localDeviceId) continue
    targets.set(`${ticket.device_id}/${ticket.agent_id}`, ticket as MigrationStopTarget)
  }
  return [...targets.values()]
}

/** Reuse the person's stop path. A reply is a stop receipt, never proof of billing
 * settlement. The caller rereads blockers and obtains a new quote afterwards. */
export async function stopMigrationAgents(targets: readonly MigrationStopTarget[], deps: {
  isCurrentOwner(): boolean
  resolve(device: string, agent: string): Promise<{ sessionId: string } | null>
  stop(device: string, session: string): Promise<void>
}): Promise<MigrationStopResult[]> {
  const results: MigrationStopResult[] = []
  for (const target of targets) {
    if (!deps.isCurrentOwner()) throw new Error('Account identity migration owner changed')
    try {
      const session = await deps.resolve(target.device_id, target.agent_id)
      if (!deps.isCurrentOwner()) throw new Error('Account identity migration owner changed')
      if (!session) throw new Error('Original agent is no longer bound on that computer')
      await deps.stop(target.device_id, session.sessionId)
      if (!deps.isCurrentOwner()) throw new Error('Account identity migration owner changed')
      results.push({ target, stopped: true })
    } catch {
      if (!deps.isCurrentOwner()) throw new Error('Account identity migration owner changed')
      results.push({ target, stopped: false })
    }
  }
  return results
}
