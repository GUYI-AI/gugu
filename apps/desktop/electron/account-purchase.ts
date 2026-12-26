import type { RuntimeAuth } from '@gugu/core'
import { readCanPurchase } from '@gugu/core/cloud/canPurchase'
import { createGuguSupabaseClient } from '@gugu/core/cloud/supabase'
import { createLogger } from './lib/logger'

/** Fixed for an account (who opened it never changes), so asked once per process. */
const answered = new Map<string, boolean>()

/** Whether this account can buy for itself, for the sentences main writes. A read that fails leaves them as they were. */
export async function accountCanPurchase({ userId, accessToken }: RuntimeAuth): Promise<boolean> {
  const known = answered.get(userId)
  if (known !== undefined) return known
  try {
    const can = await readCanPurchase(createGuguSupabaseClient({ headers: { Authorization: `Bearer ${accessToken}` } }))
    answered.set(userId, can)
    return can
  } catch (error) {
    createLogger('billing/purchase').warn({ err: error }, 'can_purchase unreadable; wording as before')
    return true
  }
}
