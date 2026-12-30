import { useContext } from 'react'
import { AuthContext, type AuthContextValue } from './authContext'

export { AuthContext, type AuthContextValue }

export interface AuthUser {
  id: string
  accountKind?: string
  /** Session ownership is established, but the canonical identity row has not committed yet. */
  identityPending?: boolean
  gugu_number?: number | null
  email: string
  nickname: string
  avatarUrl?: string
  bio?: string | null
  // Legacy identity.users.onboarded_at value; retained in the profile model but no longer gates UI.
  onboardedAt?: string | null
}

/** Throws outside an AuthProvider: a "nobody is signed in" default reads as an answer, and a tree without one silently
 * behaved as signed out. */
export function useAuth(): AuthContextValue {
  const auth = useContext(AuthContext)
  if (!auth) throw new Error('useAuth: no AuthProvider above this component; every React root wraps its tree in one')
  return auth
}
