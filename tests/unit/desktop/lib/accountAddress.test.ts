// @vitest-environment jsdom
// The address a person knows an account by (@@@account-email): a sign-in email under `.invalid` is never one.
import { expect, it, vi } from 'vitest'

const test = vi.hoisted(() => ({ listPageSignIns: vi.fn() }))
vi.mock('@/platform', () => ({ platform: { listPageSignIns: test.listPageSignIns } }))
vi.mock('@/lib/log', () => ({ rendererLogger: () => ({ error: () => {} }) }))
vi.mock('@/lib/sessionCoordinator', () => ({ sessionCoordinator: {} }))

import { spaces } from '../../../../apps/desktop/src/features/accounts/spaces'
import { emailFromAccessToken } from '../../../../apps/desktop/electron/server/server-layout'

const INTERNAL = 'team-0123456789abcdef@team.example.invalid'
const token = (email: string) => `x.${Buffer.from(JSON.stringify({ email })).toString('base64url')}.x`
const row = (accountId: string, email: string, space: unknown) => ({ accountId, email, space, signedOut: false })

it('a switcher row carries the address its page said, else the sign-in email, else none', async () => {
  test.listPageSignIns.mockResolvedValue([
    row('mine', 'me@example.com', { kind: 'personal', name: null }),
    row('said', INTERNAL, { kind: 'organization', name: 'B', address: 'me@work.example.com' }),
    row('unsaid', INTERNAL, { kind: 'organization', name: 'C' }),
    row('unknown', INTERNAL, null),
  ])
  await spaces.refresh()
  expect(Object.fromEntries(spaces.getSnapshot().map(space => [space.accountId, space.email]))).toEqual({
    mine: 'me@example.com', said: 'me@work.example.com', unsaid: null, unknown: null,
  })
})

it('a server sign-in records no address for a sign-in email that reaches nobody', () => {
  expect(emailFromAccessToken(token('me@example.com'))).toBe('me@example.com')
  expect(emailFromAccessToken(token(INTERNAL))).toBeNull()
})

it('does not restore pictures from a slow listing after sign-out', async () => {
  const first = Promise.withResolvers<unknown[]>()
  test.listPageSignIns.mockReturnValueOnce(first.promise).mockResolvedValueOnce([])
  const earlier = spaces.refresh()
  await spaces.refresh()
  first.resolve([row('old', 'old@example.test', { kind: 'personal', name: null, avatarUrl: 'https://example.test/old.png' })])
  await earlier
  expect(spaces.getSnapshot()).toEqual([])
})
