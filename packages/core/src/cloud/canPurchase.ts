import type { SupabaseClient } from '@supabase/supabase-js'
import { billingSchema } from './billingSchema'

/** PostgREST's answer for a function the database does not have: an older or self-hosted backend. */
const NO_SUCH_FUNCTION = 'PGRST202'

/**
 * Whether the account `client` is signed in as can buy memberships and credits for itself (billing.can_purchase). False
 * only when the service says so: an account its organization opened. A backend without the read leaves purchases as they
 * were; any other failure throws.
 */
export async function readCanPurchase(client: Pick<SupabaseClient, 'schema'>): Promise<boolean> {
  const { data, error } = await (await billingSchema(client)).rpc('can_purchase', {})
  if (!error) return data !== false
  if (error.code === NO_SUCH_FUNCTION) return true
  throw new Error(error.message)
}
