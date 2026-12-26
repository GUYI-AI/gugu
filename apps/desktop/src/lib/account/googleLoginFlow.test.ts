import { expect, it, vi } from 'vitest'
import { MAIN_PKCE_STORAGE_KEY } from '../../../shared/auth-storage-keys'
import { GoogleLoginFlow } from './googleLoginFlow'

function flow(exchangeError: unknown = null) {
  const kept = new Map<string, string>()
  const opened: string[] = []
  const login = new GoogleLoginFlow({
    storage: { getItem: async key => kept.get(key) ?? null, setItem: async (key, value) => { kept.set(key, value) }, removeItem: async key => { kept.delete(key) } },
    redirectTo: 'gugu://auth/callback',
    signIn: async redirectTo => { kept.set(MAIN_PKCE_STORAGE_KEY, 'verifier'); opened.push(redirectTo); return { data: { url: 'https://auth.example/authorize' }, error: null } },
    exchange: async () => ({ data: { session: null }, error: exchangeError }),
    openBrowser: async () => {}, begin: () => 1, accept: vi.fn(async () => {}),
  })
  return { login, opened }
}

it.each([
  ['the callback', 'error=access_denied&error_code=user_banned', null],
  ['the code exchange', 'code=abc', { code: 'user_banned', message: 'User is banned' }],
])('says a suspended account is suspended when %s refuses it', async (_where, query, exchangeError) => {
  const { login, opened } = flow(exchangeError)
  await login.start()
  await login.callback(`${opened[0]}${opened[0]!.includes('?') ? '&' : '?'}${query}`)
  expect(login.getSnapshot()).toMatchObject({ phase: 'failed', failure: 'suspended' })
})
