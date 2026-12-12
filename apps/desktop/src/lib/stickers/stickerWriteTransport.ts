import { createGuguSupabaseClient } from '@gugu/core/cloud/supabase'
import { authBoundedFetch } from '../authBoundedFetch'
import { getRendererAccessToken } from '../sessionPublication'

/** Gallery writes never inherit the standard data client's automatic 401 replay. No separate auth instance. */
export const stickerWriteDb = createGuguSupabaseClient({
  schema: 'identity',
  accessToken: async () => getRendererAccessToken(),
  wrapFetch: next => (input, init) => authBoundedFetch(input, init, next, 'once'),
})
