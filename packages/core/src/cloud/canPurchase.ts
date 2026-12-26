import type { SupabaseClient } from '@supabase/supabase-js'
import { billingSchema } from './billingSchema'

/**
 * Whether the account `client` is signed in as can buy memberships and credits for itself (billing.can_purchase). False
 * only when the service says so: an account its organization opened. No answer (a backend without the read, a failure)
 * throws: the caller leaves purchases as they were and keeps nothing.
 */
export async function readCanPurchase(client: Pick<SupabaseClient, 'schema'>): Promise<boolean> {
  const { data, error } = await (await billingSchema(client)).rpc('can_purchase', {})
  if (error) throw new Error(error.message)
  return data !== false
}
