// @@@billing-transport-gate - the one place a client selects the billing PostgREST profile.
// The billing schema exists only on installations that offer the `billing` capability. Screens already hide billing
// elsewhere, but a hidden screen is not a transport rule: every billing request goes through here, and the request is
// never sent when this installation does not offer billing. Any other selection of the billing profile, in any client
// language, fails the official-data gates (tests/unit/core/optionalServiceGates.test.ts).
// The error's message is for logs; screens show their own words for it (credits.v2.not-offered).
import type { SupabaseClient } from '@supabase/supabase-js'
import { capabilityOffered } from './optionalServices'

export class BillingNotOfferedError extends Error {
  readonly code = 'billing_unavailable'
  constructor() {
    super('This installation does not offer billing')
    this.name = 'BillingNotOfferedError'
  }
}

/** The billing profile of `client`, after this installation has said it offers billing (an unreadable answer throws). */
export async function billingSchema(client: Pick<SupabaseClient, 'schema'>): Promise<ReturnType<SupabaseClient['schema']>> {
  if (!await capabilityOffered('billing')) throw new BillingNotOfferedError()
  return client.schema('billing')
}
