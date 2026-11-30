import { expect, it, vi } from 'vitest'

const invoke = vi.hoisted(() => vi.fn())
vi.mock('@/lib/supabase', () => ({ dataClient: { functions: { invoke } } }))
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
