import { expect, it, vi } from 'vitest'

const invoke = vi.hoisted(() => vi.fn())
const rpc = vi.hoisted(() => vi.fn())
vi.mock('@/lib/supabase', () => ({ dataClient: { functions: { invoke }, rpc } }))
import { accountMigration, AccountMigrationError } from '../../apps/desktop/src/features/team/accountMigration'

it('preserves the server settlement code for the actionable migration message', async () => {
  invoke.mockResolvedValueOnce({ data: null, error: { context: new Response(JSON.stringify({
    ok: false, error: { code: 'migration_model_inflight', message: 'Settlement is pending' },
  })) } })
  await expect(accountMigration.quote({ direction: 'leave' })).rejects.toMatchObject({
    name: 'Error', message: 'Settlement is pending', code: 'migration_model_inflight',
  })
  expect(invoke).toHaveBeenCalledExactlyOnceWith('account-migration', { body: { action: 'quote', direction: 'leave' } })
  expect(new AccountMigrationError('unavailable').code).toBeUndefined()
})

it('requests blockers without an owner parameter and rejects another identity or malformed targets', async () => {
  const reading = { actor_id: 'actor', generation: '2', tickets: [], devices: [] }
  rpc.mockResolvedValueOnce({ data: reading, error: null })
  expect(await accountMigration.blockers('actor')).toEqual(reading)
  expect(rpc).toHaveBeenCalledExactlyOnceWith('account_migration_blockers', {})
  rpc.mockResolvedValueOnce({ data: { ...reading, actor_id: 'other' }, error: null })
  await expect(accountMigration.blockers('actor')).rejects.toThrow('invalidResponse')
  rpc.mockResolvedValueOnce({ data: { ...reading, tickets: [{ ticket_id: 'x', state: 'active' }] }, error: null })
  await expect(accountMigration.blockers('actor')).rejects.toThrow('invalidResponse')
})
