import type { RuntimeAuth } from '@gugu/core'
import { readCanPurchase } from '@gugu/core/cloud/canPurchase'
import { createLogger } from './lib/logger'

/** Fixed for an account (who opened it never changes), so asked once per process. */
const answered = new Map<string, boolean>()

/** Whether this account can buy for itself, for the sentences main writes. A read that fails leaves them as they were. */
export async function accountCanPurchase({ userId, accessToken }: RuntimeAuth): Promise<boolean> {
  const known = answered.get(userId)
  if (known !== undefined) return known
  try {
    // Loaded on first use: model-access, which asks, is far lighter than the client.
    const { createGuguSupabaseClient } = await import('@gugu/core/cloud/supabase')
    const can = await readCanPurchase(createGuguSupabaseClient({ headers: { Authorization: `Bearer ${accessToken}` } }))
    answered.set(userId, can)
    return can
  } catch (error) {
    createLogger('billing/purchase').warn({ err: error }, 'can_purchase unreadable; wording as before')
    return true
  }
}
