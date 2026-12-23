// @vitest-environment jsdom
import { act, type PropsWithChildren } from 'react'
import { flushSync } from 'react-dom'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { LoginPage } from '@/pages/LoginPage'
import { queryClient } from '@/lib/replica'

const fixture = vi.hoisted(() => ({ available: true, pending: true }))
vi.mock('@/lib/auth', () => ({ authService: {} }))
vi.mock('@/lib/sessionCoordinator', () => ({ sessionCoordinator: {} }))
vi.mock('@gugu/core/cloud/config', async (original) => ({
  ...await original<typeof import('@gugu/core/cloud/config')>(),
  getSupabaseUrl: () => 'https://auth.fixture.invalid',
  getSupabaseAnonKey: () => 'public-fixture',
}))
vi.mock('@/lib/googleLogin', () => {
  const idle = { phase: 'idle', busy: false }
  return { googleLogin: { get available() { return fixture.available }, getSnapshot: () => idle, subscribe: () => () => undefined } }
})
vi.mock('../../../../apps/desktop/edition-team/ui/context', () => { const api = {}; return { useTeamApi: () => api } })
vi.mock('../../../../apps/desktop/edition-team/ui/invitation', () => {
  const idle = { version: 0, pending: false, invalid: false }
  return { teamInvitation: { getSnapshot: () => idle, subscribe: () => () => undefined, readLink: () => null } }
})
vi.mock('@/pages/login/AuthBrandMotion', () => ({ AuthBrandMotion: () => null }))
vi.mock('@/pages/login/signupConsentRuntime', () => ({ signupConsentAdapter: { enabled: false } }))
vi.mock('@/hooks/useMobileShell', () => ({ useMobileShell: () => false }))
vi.mock('@/hooks/usePrefersReducedMotion', () => ({ usePrefersReducedMotion: () => true }))
vi.mock('react-i18next', async (original) => ({
  ...await original<typeof import('react-i18next')>(),
  Trans: () => null,
  useTranslation: () => ({ t: (key: string) => key, i18n: { resolvedLanguage: 'en-US' } }),
}))
vi.mock('framer-motion', async (original) => ({
  ...await original<typeof import('framer-motion')>(),
  AnimatePresence: ({ children }: PropsWithChildren) => children,
}))

let host: HTMLDivElement
let root: Root
const fetchSettings = vi.fn<(input: string) => Promise<Response>>()
const google = () => host.querySelector('button.gugu-auth-google')
const email = () => host.querySelector('input[type=email]')

beforeEach(() => {
  (globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true
  fixture.available = true
  fixture.pending = true
  fetchSettings.mockReset().mockImplementation(async input => {
    expect(new URL(input).pathname).toBe('/auth/v1/settings')
    if (fixture.pending) return new Promise<Response>(() => {})
    return Response.json({ external: { google: false } })
  })
  vi.stubGlobal('fetch', fetchSettings)
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
  queryClient.clear()
  localStorage.clear()
  host = document.createElement('div')
  document.body.append(host)
  root = createRoot(host)
})
afterEach(() => {
  act(() => root.unmount())
  host.remove()
  queryClient.clear()
  localStorage.clear()
  vi.useRealTimers()
  vi.unstubAllGlobals()
})

it('renders email, Google and their divider on the first commit', async () => {
  await act(async () => {
    flushSync(() => root.render(<LoginPage />))
    expect([email() !== null, google() !== null, host.querySelector('.gugu-auth-divider') !== null])
      .toEqual([true, true, true])
  })
})

it('does not request public provider settings even after effects run', async () => {
  await act(async () => { root.render(<LoginPage />) })
  await act(async () => { await vi.advanceTimersByTimeAsync(20) })
  expect(fetchSettings.mock.calls.map(([url]) => new URL(url).pathname)).not.toContain('/auth/v1/settings')
})

it.each([true, false])('uses the same platform Google capability in the real team pane (%s)', async available => {
  fixture.available = available
  fixture.pending = false
  await act(async () => { root.render(<LoginPage />) })
  await act(async () => { await vi.advanceTimersByTimeAsync(20) })
  expect(email()).not.toBeNull()
  if (!available) expect(google()).toBeNull()
  await act(async () => { host.querySelector<HTMLButtonElement>('button.gugu-auth-account-link')!.click() })
  expect(host.querySelector('.gg-team-auth')).not.toBeNull()
  expect(email()).not.toBeNull()
  expect(google() !== null).toBe(available)
})
