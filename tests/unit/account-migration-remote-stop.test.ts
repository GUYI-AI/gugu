import { describe, expect, it, vi } from 'vitest'
import type { MigrationBlocker, MigrationBlockers } from '../../apps/desktop/src/features/team/accountMigration'
import { migrationRemainingBlockers, migrationStopTargets, stopMigrationAgents } from '../../apps/desktop/src/features/team/stopMigrationAgents'

const ticket = (id: string, extra: Partial<MigrationBlocker> = {}): MigrationBlocker => ({
  ticket_id: id, state: 'active', agent_id: 'agent-' + id, agent_name: 'Codex', device_id: 'remote', device_name: 'Lab Mac', ...extra,
})
const reading = (...tickets: MigrationBlocker[]): MigrationBlockers => ({ actor_id: 'human', generation: '2', tickets, devices: [] })

describe('migration stops on other computers', () => {
  it('deduplicates each live remote agent and never targets local, settled-wait or unknown agents', () => {
    const data = reading(ticket('a'), ticket('b', { agent_id: 'agent-a' }), ticket('c', { device_id: 'local' }),
      ticket('d', { state: 'settling' }), ticket('e', { agent_id: null }), ticket('f', { device_id: null }))
    expect(migrationStopTargets(data, 'local').map(t => t.agent_id)).toEqual(['agent-a'])
    expect(migrationStopTargets(data, null)).toEqual([])
    expect(migrationRemainingBlockers(data, 'local')).toHaveLength(5)
    expect(migrationRemainingBlockers(reading(ticket('local', { device_id: 'local' })), 'local')).toEqual([])
    expect(migrationRemainingBlockers(reading(ticket('local', { device_id: 'local', state: 'settling' })), 'local')).toHaveLength(1)
  })
  it('resolves the original session on its host; a failed host does not hide a successful stop', async () => {
    const targets = migrationStopTargets(reading(ticket('a'), ticket('b')), 'local')
    const resolve = vi.fn().mockRejectedValueOnce(Error('offline')).mockResolvedValueOnce({ sessionId: 'original-b' })
    const stop = vi.fn().mockResolvedValue(undefined)
    const results = await stopMigrationAgents(targets, { isCurrentOwner: () => true, resolve, stop })
    expect(results.map(r => r.stopped)).toEqual([false, true])
    expect(resolve.mock.calls).toEqual([['remote', 'agent-a'], ['remote', 'agent-b']])
    expect(stop).toHaveBeenCalledExactlyOnceWith('remote', 'original-b')
  })
  it('does not guess a replacement session when the original binding has disappeared', async () => {
    const stop = vi.fn()
    const results = await stopMigrationAgents(migrationStopTargets(reading(ticket('a')), 'local'), {
      isCurrentOwner: () => true, resolve: async () => null, stop,
    })
    expect(results[0].stopped).toBe(false)
    expect(stop).not.toHaveBeenCalled()
  })
  it('does not send a stop after identity changes during session resolution', async () => {
    let current = true
    const stop = vi.fn()
    await expect(stopMigrationAgents(migrationStopTargets(reading(ticket('a')), 'local'), {
      isCurrentOwner: () => current, resolve: async () => { current = false; return { sessionId: 'original' } }, stop,
    })).rejects.toThrow('owner changed')
    expect(stop).not.toHaveBeenCalled()
  })
  it('does not continue to another agent after identity changes during the first stop', async () => {
    let current = true
    const resolve = vi.fn().mockResolvedValue({ sessionId: 'original' })
    const stop = vi.fn(async () => { current = false })
    await expect(stopMigrationAgents(migrationStopTargets(reading(ticket('a'), ticket('b')), 'local'), {
      isCurrentOwner: () => current, resolve, stop,
    })).rejects.toThrow('owner changed')
    expect(resolve).toHaveBeenCalledOnce()
    expect(stop).toHaveBeenCalledOnce()
  })
})
