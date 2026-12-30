import { useMemo, useSyncExternalStore, type ReactNode } from 'react'
import { logout } from '../lib/authLogout'
import { sessionCoordinator } from '../lib/sessionCoordinator'
import { AuthContext } from '../store/auth'

/** Who is signed in, for one React root. The shell and the session page are separate roots and context does not cross
 * between them, so each wraps its tree in this. */
export function AuthProvider({ children }: { children: ReactNode }) {
  const { user, status } = useSyncExternalStore(sessionCoordinator.subscribe, sessionCoordinator.getSnapshot, sessionCoordinator.getSnapshot)
  const value = useMemo(() => ({ user, loading: status === 'boot-restoring', status, updateUser: sessionCoordinator.updateUser, logout }), [user, status])
  return <AuthContext.Provider value={value}>{children}</AuthContext.Provider>
}
