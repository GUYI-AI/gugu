import { vi } from 'vitest'

// A component rendered on its own has no React root to have given it an AuthProvider: in tests it renders signed out
// unless the test provides an AuthContext. The product has no such default (useAuth throws).
vi.mock('@/store/auth', async (original) => {
  const actual = await original<typeof import('@/store/auth')>()
  const { useContext } = await import('react')
  const signedOut = { user: null, loading: true, status: 'boot-restoring' as const, updateUser: () => {}, logout: async () => ({ success: false }) }
  return { ...actual, useAuth: () => useContext(actual.AuthContext) ?? signedOut }
})
