import { runtimeAuthFromSupabaseTokens, type RuntimeAuth } from '@gugu/core'
import { readHumanAuthSession } from '@gugu/core/local/identity/humanAuthSession'
import { readStoredServerSession } from './server/server-auth'

/** The sign-in this computer holds on disk: a server's own, or the one its window last pushed. Its token may be expired. */
export async function storedSignIn(serverMode: boolean): Promise<RuntimeAuth | null> {
  if (serverMode) {
    const tokens = readStoredServerSession()
    return tokens ? runtimeAuthFromSupabaseTokens(tokens) : null
  }
  const mirror = await readHumanAuthSession()
  return mirror ? runtimeAuthFromSupabaseTokens({ accessToken: mirror.access_token, refreshToken: mirror.refresh_token }) : null
}
