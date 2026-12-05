import { createGuguSupabaseClient } from './supabase'

/** Fresh data client for an operation that keeps its starting account token. */
export function createBearerSupabaseClient(accessToken: string, schema: 'public' | 'chat' | 'identity') {
  return createGuguSupabaseClient({ schema, headers: { Authorization: `Bearer ${accessToken}` } })
}
