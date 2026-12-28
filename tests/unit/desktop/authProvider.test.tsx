// @vitest-environment jsdom
import { act, createElement, type ReactNode } from 'react'
import { createRoot } from 'react-dom/client'
import { expect, it, vi } from 'vitest'

const snapshot = vi.hoisted(() => ({ current: { status: 'authenticated', user: { id: 'me', email: 'me@example.test', nickname: 'Me' } } }))
vi.mock('@/lib/sessionCoordinator', () => ({ sessionCoordinator: { getSnapshot: () => snapshot.current, subscribe: () => () => {}, updateUser: () => {} } }))
vi.mock('@/lib/authLogout', () => ({ logout: vi.fn() }))

import { AuthProvider } from '@/components/AuthProvider'
import { AuthContext, useAuth, type AuthContextValue } from '@/store/auth'

function Who() {
  const { user, status } = useAuth()
  return createElement('p', null, `${user?.id} ${status}`)
}

async function textOf(node: ReactNode): Promise<string> {
  const host = document.createElement('div')
  const errors: unknown[] = []
  const root = createRoot(host, { onUncaughtError: (error) => errors.push(error) })
  await act(async () => root.render(node))
  const text = host.textContent ?? ''
  await act(async () => root.unmount())
  if (errors.length) throw errors[0]
  return text
}

it('gives the tree under it who is signed in', async () => {
  expect(await textOf(<AuthProvider><Who /></AuthProvider>)).toBe('me authenticated')
})

it('fails loudly in a tree without it, instead of reading as signed out', async () => {
  // Without the default the shared test setup adds: as the product has it.
  ;(AuthContext as unknown as { _currentValue: AuthContextValue | null })._currentValue = null
  await expect(textOf(<Who />)).rejects.toThrow('no AuthProvider above this component')
})
