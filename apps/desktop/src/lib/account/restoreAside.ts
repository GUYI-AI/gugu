import { createGuguSupabaseClient } from '@gugu/core/cloud/supabase'
import { authBoundedFetch } from '../authBoundedFetch'

// Its own client and memory: what it holds never reaches sb-main, the account shown or the coordinator.
let aside: ReturnType<typeof createGuguSupabaseClient> | null = null

/** Takes up the sign-in kept for an account that is not shown, renewing it if it has to (sessionCoordinator.enterThrough). */
export function restoreAside(tokens: { access_token: string; refresh_token: string }) {
  aside ??= createGuguSupabaseClient({ wrapFetch: next => (input, init) => authBoundedFetch(input, init, next) })
  return aside.auth.setSession(tokens)
}
