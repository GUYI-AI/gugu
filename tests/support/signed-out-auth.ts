import { AuthContext, type AuthContextValue } from '@/store/authContext'

// A component rendered on its own has no React root to have given it an AuthProvider: in tests it reads signed out unless
// the test provides an AuthContext. The product has no such default (useAuth throws). Not vi.mock: in browser tests any
// mock makes requests be intercepted, which turns the browser's cache off. React keeps what a tree without a provider
// reads in `_currentValue`. Only the context module is imported here: a browser test can no longer mock a module that
// is already loaded, and tests do mock '@/store/auth'.
const signedOut: AuthContextValue = { user: null, loading: true, status: 'boot-restoring', updateUser: () => {}, logout: async () => ({ success: false }) }
Object.assign(AuthContext, { _currentValue: signedOut })
