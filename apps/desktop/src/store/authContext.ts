import { createContext } from 'react'
import type { SessionCoordinatorStatus } from '../lib/sessionCoordinatorStatus'
import type { AuthUser } from './auth'

export interface AuthContextValue {
  user: AuthUser | null
  loading: boolean
  status: SessionCoordinatorStatus
  /** These fields of `userId` were saved (the coordinator puts them on who I am now, not on a copy taken before the save). */
  updateUser: (userId: string, fields: Partial<AuthUser>) => void
  logout: () => Promise<{ success: boolean }>
}

export const AuthContext = createContext<AuthContextValue | null>(null)
